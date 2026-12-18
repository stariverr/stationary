import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as v from "valibot";
import { app } from "@/app";
import {
    AssetSearchDocument,
    File as DbFile,
    FileStatus,
    InlineImage,
    InlineImagePreview,
    InlineImagePreviewSize,
    JobQueue,
    Library,
    Media,
    Post,
    PostCover,
    PostCoverPreview,
    PostFormat,
    PostRef,
    SyncStatus,
    User,
} from "@/db/schema";
import { indexPipeline } from "@/features/ai/index-pipeline";
import { HybridSearchService } from "@/features/ai/search";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { PostItemSchema } from "@/features/ingest/schema";
import { copyPostsTx } from "@/features/library/copy-posts";
import { createPost } from "@/features/post/create-post";
import { fillMissingExcerpts } from "@/features/post/post-body";
import { PostService } from "@/features/post/post-service";
import { db } from "@/global/db";
import type { ReconcileContext } from "@/infra/queue/types";
import { deleteSessions, sessionToken } from "./session";

/**
 * The read side of rich-text bodies (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图", "4.1", "4.4"): the
 * detail, `/context` and `/conversation` carry the body's format and its inline images in every download state, the
 * original loads on demand under the post's access, and search and card excerpts see plain text only. Run with
 * RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("Post bodies on the read side", () => {
    const userIds: string[] = [];
    const libraryIds: string[] = [];
    const fileIds: string[] = [];
    let ownerToken = "";
    let strangerToken = "";
    let libraryId = "";
    let questionId = "";
    let answerId = "";
    let replyId = "";

    const MARKDOWN_SYMBOLS = ["**", "![", "inline:", "](", "~~"];
    const zhimg = (eid: string) => `https://pic1.zhimg.com/${eid}.jpg`;

    const QUESTION = "问题的**补充说明**\n\n![问题里的图](inline:q-img)";
    const ANSWER = [
        "第一段讲**蝴蝶效应**，见[维基](https://example.com)。",
        "",
        "![一只蝴蝶](inline:a-one)",
        "",
        "公式 $x^2$ 和 ~~删掉的话~~。",
        "",
        "![第二张](inline:a-two)",
    ].join("\n");

    const send = async (fields: Record<string, unknown>) => {
        const postData = v.parse(PostItemSchema, { platform: "ZHIHU", author: { name: "a" }, media: [], ...fields });
        const { postId } = await IngestPipeline.processPostIngest({ postData, targetLibraryId: libraryId });
        return postId;
    };

    const request = (path: string, token = ownerToken) =>
        app.request(`/api/internal${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const getData = async <T>(path: string, token = ownerToken) => {
        const response = await request(path, token);
        expect(response.status).toBe(200);
        return ((await response.json()) as { data: T }).data;
    };

    type Body = {
        description: string;
        format: string;
        inline_images: Record<string, { status: string; width: number | null; height: number | null; preview: unknown }>;
    };
    type Summary = Record<string, unknown> & { id: string; kind: string; excerpt: string | null };
    type ContextNode = { post: (Summary & Body) | null };
    type Context = { question: ContextNode | null; root: ContextNode | null; thread: (Summary & Body)[] };
    type Conversation = { list: { posts: (Summary & Body & { parent_id: string | null })[] }[] };

    const newFile = async () => {
        const [file] = await db
            .insert(DbFile)
            .values({ path: `tests/cover-${crypto.randomUUID()}.jpg`, bucket: "test", mime_type: "image/jpeg", status: FileStatus.ACTIVE })
            .returning({ id: DbFile.id });
        fileIds.push(file!.id);
        return file!;
    };

    /** Marks an image downloaded and rendered, as the download and preview pipelines will. */
    const complete = async (postId: string, eid: string) => {
        const files = await db
            .insert(DbFile)
            .values(
                ["original", "preview"].map((name) => ({
                    path: `tests/${name}-${crypto.randomUUID()}.jpg`,
                    bucket: "test",
                    mime_type: "image/jpeg",
                    status: FileStatus.ACTIVE,
                })),
            )
            .returning({ id: DbFile.id, path: DbFile.path });
        fileIds.push(...files.map((file) => file.id));
        const [original, preview] = files as [{ id: string; path: string }, { id: string; path: string }];
        const [image] = await db
            .update(InlineImage)
            .set({ status: SyncStatus.COMPLETED, file_id: original.id, width: 2000, height: 1000 })
            .where(and(eq(InlineImage.post_id, postId), eq(InlineImage.eid, eid)))
            .returning({ id: InlineImage.id });
        await db.insert(InlineImagePreview).values({
            inline_image_id: image!.id,
            size: InlineImagePreviewSize.READING,
            source_file_id: original.id,
            recipe_version: 1,
            file_id: preview.id,
            width: 1440,
            height: 720,
        });
        return { original: original.path, preview: preview.path };
    };

    beforeAll(async () => {
        const users = await db
            .insert(User)
            .values([
                { auth_id: crypto.randomUUID(), name: "owner" },
                { auth_id: crypto.randomUUID(), name: "stranger" },
            ])
            .returning();
        userIds.push(...users.map((user) => user.id));
        ownerToken = await sessionToken(users[0]!.id);
        strangerToken = await sessionToken(users[1]!.id);
        const [library] = await db.insert(Library).values({ name: "bodies", description: "", owner_id: users[0]!.id }).returning();
        libraryId = library!.id;
        libraryIds.push(libraryId);

        questionId = await send({
            external_id: "question:1000",
            kind: "QUESTION",
            format: "MARKDOWN",
            title: "为什么会有蝴蝶效应？",
            description: QUESTION,
            inline_images: [{ external_id: "q-img", url: zhimg("q-img") }],
            is_context: true,
        });
        answerId = await send({
            external_id: "answer:2000",
            kind: "ANSWER",
            format: "MARKDOWN",
            title: "为什么会有蝴蝶效应？",
            description: ANSWER,
            // `a-two` has no address yet: it has no row, and readers show a placeholder.
            inline_images: [{ external_id: "a-one", url: zhimg("a-one") }],
            refs: [{ kind: "ANSWER_OF", platform: "ZHIHU", external_id: "question:1000" }],
            media: [{ external_id: "m1", type: "IMAGE", originals: [{ source_key: "image", kind: "IMAGE", url: zhimg("m1") }] }],
            cover: { external_id: "c1", url: zhimg("c1") },
        });
        replyId = await send({
            external_id: "pin:3000",
            format: "MARKDOWN",
            title: "",
            description: "回复里的**重点**",
            refs: [
                { kind: "REPLY", platform: "ZHIHU", external_id: "answer:2000" },
                { kind: "REPLY_ROOT", platform: "ZHIHU", external_id: "answer:2000" },
            ],
        });
    });

    afterAll(async () => {
        const images = await db.select({ id: InlineImage.id }).from(InlineImage).where(inArray(InlineImage.library_id, libraryIds));
        if (images.length > 0) {
            await db.delete(InlineImagePreview).where(
                inArray(
                    InlineImagePreview.inline_image_id,
                    images.map((image) => image.id),
                ),
            );
        }
        await db.delete(InlineImage).where(inArray(InlineImage.library_id, libraryIds));
        const covers = await db.select({ id: PostCover.id }).from(PostCover).where(inArray(PostCover.library_id, libraryIds));
        if (covers.length > 0) {
            await db.delete(PostCoverPreview).where(
                inArray(
                    PostCoverPreview.post_cover_id,
                    covers.map((cover) => cover.id),
                ),
            );
        }
        await db.delete(PostCover).where(inArray(PostCover.library_id, libraryIds));
        await db.delete(AssetSearchDocument).where(inArray(AssetSearchDocument.library_id, libraryIds));
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(PostRef).where(inArray(PostRef.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        if (fileIds.length > 0) await db.delete(DbFile).where(inArray(DbFile.id, fileIds));
        await deleteSessions(userIds);
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(inArray(User.id, userIds));
    });

    /** Every field of a response is present: a missing value is null, never left out. */
    const expectNoUndefined = (value: unknown, path = "data") => {
        if (value === undefined) throw new Error(`${path} is undefined`);
        if (value && typeof value === "object") {
            for (const [key, field] of Object.entries(value)) expectNoUndefined(field, `${path}.${key}`);
        }
    };

    const SUMMARY_KEYS = [
        "id",
        "library_id",
        "type",
        "kind",
        "title",
        "excerpt",
        "source",
        "tags",
        "author_name",
        "author_avatar_url",
        "create_time",
        "published_time",
        "sync_status",
        "error_kind",
        "rating",
        "media",
        "cover",
        "quote_cover",
        "reply_to",
    ].sort();
    const BODY_KEYS = ["description", "format", "inline_images"];

    test("the detail is the summary with the body and the detail's own fields, every field present", async () => {
        const detail = await getData<Summary & Body>(`/post/detail/${answerId}`);
        expectNoUndefined(detail);
        expect(Object.keys(detail).sort()).toEqual(
            [...SUMMARY_KEYS, ...BODY_KEYS, "eid", "url", "author_external_id", "media_count"].sort(),
        );
        expect(detail.kind).toBe("ANSWER");
        expect(detail.format).toBe("MARKDOWN");
        expect(detail.description).toBe(ANSWER);
    });

    test("summary and detail carry the same cover, without its original, which loads on its own", async () => {
        const detail = await getData<Summary>(`/post/detail/${answerId}`);
        const page = await getData<{ list: Summary[] }>(`/post/list?library_id=${libraryId}`);
        const summary = page.list.find((post) => post.id === answerId)!;
        const pending = { status: "PENDING", width: null, height: null, previews: { small: null, medium: null, large: null } };
        expect(detail.cover).toEqual(pending);
        expect(summary.cover).toEqual(detail.cover);
        // Every summary field is in the detail with the same value: the detail is a strict superset.
        for (const [key, value] of Object.entries(summary)) expect(detail[key]).toEqual(value);

        expect(await getData<{ url: string | null }>(`/post/${answerId}/cover/original-url`)).toEqual({ url: null });
        await db
            .update(PostCover)
            .set({ status: SyncStatus.COMPLETED, file_id: (await newFile()).id })
            .where(eq(PostCover.post_id, answerId));
        expect((await getData<{ url: string | null }>(`/post/${answerId}/cover/original-url`)).url).toContain("tests/");
        expect((await request(`/post/${questionId}/cover/original-url`)).status).toBe(404);
        expect((await request(`/post/${answerId}/cover/original-url`, strangerToken)).status).toBe(404);
    });

    test("an image not downloaded yet reads as its state, without a size or preview, and no error", async () => {
        const detail = await getData<Body>(`/post/detail/${answerId}`);
        expect(detail.inline_images).toEqual({ "a-one": { status: "PENDING", width: null, height: null, preview: null } });
    });

    test("a downloaded and rendered image reads with its original's size and its reading preview", async () => {
        const paths = await complete(answerId, "a-one");
        const detail = await getData<Body>(`/post/detail/${answerId}`);
        expect(detail.inline_images["a-one"]).toEqual({
            status: "COMPLETED",
            width: 2000,
            height: 1000,
            preview: { url: expect.stringContaining(paths.preview), width: 1440, height: 720 },
        });

        const original = await getData<{ url: string | null }>(`/post/${answerId}/inline-image/a-one/original-url`);
        expect(original.url).toContain(paths.original);
    });

    test("the original of an image not downloaded yet is null, and an unknown image is not found", async () => {
        expect(await getData<{ url: string | null }>(`/post/${questionId}/inline-image/q-img/original-url`)).toEqual({ url: null });
        expect((await request(`/post/${answerId}/inline-image/a-two/original-url`)).status).toBe(404);
    });

    test("a user who cannot read the post gets neither its images' previews nor their originals", async () => {
        for (const path of [
            `/post/detail/${answerId}`,
            `/post/${answerId}/context`,
            `/post/${answerId}/conversation`,
            `/post/${answerId}/inline-image/a-one/original-url`,
        ]) {
            const response = await request(path, strangerToken);
            expect(response.status).toBe(404);
            const text = await response.text();
            expect(text).not.toContain("a-one");
            expect(text).not.toContain("tests/");
        }
    });

    test("the question in an answer's context carries its body and its images", async () => {
        const context = await getData<Context>(`/post/${answerId}/context`);
        expectNoUndefined(context);
        const question = context.question!.post!;
        expect(Object.keys(question).sort()).toEqual([...SUMMARY_KEYS, ...BODY_KEYS].sort());
        expect(question.kind).toBe("QUESTION");
        expect(question.format).toBe("MARKDOWN");
        expect(question.inline_images).toEqual({ "q-img": { status: "PENDING", width: null, height: null, preview: null } });
    });

    test("the posts of a conversation carry their body", async () => {
        const conversation = await getData<Conversation>(`/post/${answerId}/conversation`);
        expectNoUndefined(conversation);
        const [reply] = conversation.list.flatMap((branch) => branch.posts);
        expect(reply!.id).toBe(replyId);
        expect(Object.keys(reply!).sort()).toEqual([...SUMMARY_KEYS, ...BODY_KEYS, "is_context", "parent_id"].sort());
        expect(reply!.format).toBe("MARKDOWN");
        expect(reply!.inline_images).toEqual({});
        expect(reply!.excerpt).toBe("回复里的重点");
    });

    test("board summaries carry the kind and a plain-text excerpt", async () => {
        const page = await getData<{ list: Summary[] }>(`/post/list?library_id=${libraryId}`);
        expectNoUndefined(page);
        const answer = page.list.find((post) => post.id === answerId)!;
        expect(Object.keys(answer).sort()).toEqual(SUMMARY_KEYS);
        expect(answer.kind).toBe("ANSWER");
        expect(answer.excerpt).toBe("第一段讲蝴蝶效应，见维基。\n一只蝴蝶\n公式 $x^2$ 和 删掉的话。\n第二张");
        for (const symbol of MARKDOWN_SYMBOLS) expect(answer.excerpt).not.toContain(symbol);
    });

    test("lists read the stored excerpt, never the description", async () => {
        // A description changed behind the writer's back shows nowhere in the list: the list never reads it.
        const [before] = await db.select({ description: Post.description }).from(Post).where(eq(Post.id, answerId));
        await db.update(Post).set({ description: "**changed behind the writer**" }).where(eq(Post.id, answerId));
        try {
            const page = await getData<{ list: Summary[] }>(`/post/list?library_id=${libraryId}`);
            expect(page.list.find((post) => post.id === answerId)!.excerpt).toBe(
                "第一段讲蝴蝶效应，见维基。\n一只蝴蝶\n公式 $x^2$ 和 删掉的话。\n第二张",
            );
        } finally {
            await db.update(Post).set({ description: before!.description }).where(eq(Post.id, answerId));
        }
    });

    test("an edit, a new post and a copy each leave the excerpt that goes with the description", async () => {
        await PostService.updateInfo(replyId, { description: "改过的**正文**" });
        const excerptOf = async (id: string) => (await db.select({ excerpt: Post.excerpt }).from(Post).where(eq(Post.id, id)))[0]!.excerpt;
        expect(await excerptOf(replyId)).toBe("改过的正文");

        const { postId } = await createPost(
            { library_id: libraryId, title: "t", description: "  **plain** text  ", tag_ids: [] },
            { ownerId: userIds[0]! },
        );
        // A post made in Stationary is plain text: its `**` are characters.
        expect(await excerptOf(postId)).toBe("**plain** text");
        // A body without text is written as computed (`''`), never as the "not computed yet" null.
        const { postId: empty } = await createPost(
            { library_id: libraryId, title: "t", description: "", tag_ids: [] },
            { ownerId: userIds[0]! },
        );
        expect(await excerptOf(empty)).toBe("");
        await PostService.updateInfo(replyId, { description: "   " });
        expect(await excerptOf(replyId)).toBe("");

        const [other] = await db.insert(Library).values({ name: "copy", description: "", owner_id: userIds[0]! }).returning();
        libraryIds.push(other!.id);
        const rows = await db.select().from(Post).where(eq(Post.id, answerId));
        const copies = await db.transaction((tx) => copyPostsTx(tx, rows, other!.id, new Map()));
        const copy = copies.posts.get(answerId)!;
        expect(await excerptOf(copy)).toBe(await excerptOf(answerId));
    });

    test("the daily cleanup fills the excerpt of posts written before it existed, and only those", async () => {
        const [old] = await db
            .insert(Post)
            .values({
                library_id: libraryId,
                eid: `old-${crypto.randomUUID()}`,
                title: "old",
                media_count: 0,
                // A row as an older server wrote it: a body without an excerpt.
                description: "旧的**正文**",
                format: PostFormat.MARKDOWN,
            })
            .returning({ id: Post.id });
        // An older post whose body has no text: once computed its excerpt is `''`, which is not "missing".
        const [blank] = await db
            .insert(Post)
            .values({
                library_id: libraryId,
                eid: `blank-${crypto.randomUUID()}`,
                title: "blank",
                media_count: 0,
                description: "![](inline:gone)",
                format: PostFormat.MARKDOWN,
            })
            .returning({ id: Post.id });
        const [fresh] = await db
            .insert(Post)
            .values({ library_id: libraryId, eid: `fresh-${crypto.randomUUID()}`, title: "fresh", media_count: 0, excerpt: "kept" })
            .returning({ id: Post.id });
        const excerptOf = async (id: string) => (await db.select({ excerpt: Post.excerpt }).from(Post).where(eq(Post.id, id)))[0]!.excerpt;
        expect(await excerptOf(old!.id)).toBeNull();
        const page = await getData<{ list: Summary[] }>(`/post/list?library_id=${libraryId}`);
        // Until it is filled, the card falls back to the title.
        expect(page.list.find((post) => post.id === old!.id)!.excerpt).toBeNull();

        const { filled } = await fillMissingExcerpts();
        expect(filled).toBeGreaterThanOrEqual(1);
        expect(await excerptOf(old!.id)).toBe("旧的正文");
        expect(await excerptOf(fresh!.id)).toBe("kept");
        expect(await excerptOf(blank!.id)).toBe("");
        // Nothing is left to fill: a post without text is done, not picked up again on every run.
        expect((await fillMissingExcerpts()).filled).toBe(0);
        const missing = await db
            .select({ id: Post.id })
            .from(Post)
            .where(and(inArray(Post.id, [old!.id, blank!.id]), isNull(Post.excerpt)));
        expect(missing).toEqual([]);
        // The API still says null for "no text", as for any missing value.
        const after = await getData<{ list: Summary[] }>(`/post/list?library_id=${libraryId}`);
        expect(after.list.find((post) => post.id === blank!.id)!.excerpt).toBeNull();
    });

    test("global search finds a Markdown post by its text and indexes no Markdown syntax", async () => {
        const [media] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, answerId));
        const fence = async () => {};
        await indexPipeline.reconcile({ subjectId: media!.id, fence } as unknown as ReconcileContext);

        const [document] = await db
            .select({ content: AssetSearchDocument.content })
            .from(AssetSearchDocument)
            .where(eq(AssetSearchDocument.entity_id, media!.id));
        expect(document!.content).toContain("第一段讲蝴蝶效应，见维基。");
        expect(document!.content).toContain("一只蝴蝶");
        for (const symbol of MARKDOWN_SYMBOLS) expect(document!.content).not.toContain(symbol);

        // The caption is text a reader sees, and the bold word is found though `**` sat inside it in the source.
        for (const keyword of ["蝴蝶效应", "一只蝴蝶"]) {
            const results = await HybridSearchService.search({ library_id: libraryId, keyword, page: 1, count: 10 });
            expect(results.list.map((item) => item.id)).toContain(media!.id);
            for (const item of results.list) for (const symbol of MARKDOWN_SYMBOLS) expect(item.title).not.toContain(symbol);
        }
    });
});
