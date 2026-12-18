import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import * as v from "valibot";
import { app } from "@/app";
import { DeleteStatus, JobQueue, Library, Media, MediaType, Post, PostKind, PostRef, PostRefKind, PostSource, User } from "@/db/schema";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema } from "@/features/ingest/schema";
import { batchDeletePost, trashPost } from "@/features/post/lifecycle";
import { loadPostSummaries } from "@/features/post/summary";
import { db, pool } from "@/global/db";
import { deleteSessions, sessionToken } from "./session";

/**
 * Context posts and references (docs/content_model.zh-Hans.md "2.2"–"4.4"): partial imports, `is_context`, the board
 * and the anchor walk that deletes orphaned context. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable
 * instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("post references", () => {
    const libraryIds: string[] = [];
    let userId = "";
    let token = "";
    let libraryId = "";

    type Ref = { kind: PostRefKind; to: string; platform?: PostSource; url?: string };
    type Sent = {
        author?: string;
        platform?: PostSource;
        kind?: PostKind;
        title?: string;
        description?: string;
        published_time?: string;
        media?: string[];
        tags?: string[];
        refs?: Ref[];
        is_context?: boolean;
        partial?: boolean;
        /** Another library than the test's own. */
        library?: string;
    };

    /** Imports a post as a client would. Every post of a test gets its own prefix, so tests do not see each other. */
    const send = async (eid: string, sent: Sent = {}) => {
        const platform = sent.platform ?? PostSource.X;
        const postData = v.parse(PostItemSchema, {
            title: sent.title ?? `post ${eid}`,
            description: sent.description,
            kind: sent.kind,
            published_time: sent.published_time,
            external_id: eid,
            author: { external_id: sent.author ?? "alice", name: sent.author ?? "alice" },
            platform,
            tags: sent.tags,
            is_context: sent.is_context,
            partial: sent.partial,
            refs: sent.refs?.map((ref) => ({ kind: ref.kind, platform: ref.platform ?? platform, external_id: ref.to, url: ref.url })),
            media: (sent.media ?? []).map((mediaEid) => ({
                external_id: mediaEid,
                type: MediaType.IMAGE,
                originals: [{ source_key: "image", kind: "IMAGE", url: `https://cdn.example/${mediaEid}.jpg` }],
            })),
        });
        const { postId } = await IngestPipeline.processPostIngest({ postData, targetLibraryId: sent.library ?? libraryId });
        return postId;
    };

    const post = async (id: string) => (await db.select().from(Post).where(eq(Post.id, id)))[0]!;
    const isLive = async (id: string) => (await post(id)).delete_status === DeleteStatus.ACTIVE;
    const refsOf = async (id: string) =>
        (await db.select().from(PostRef).where(eq(PostRef.post_id, id))).map((ref) => `${ref.kind}:${ref.target_eid}`).sort();
    const liveMediaEids = async (postId: string) =>
        (
            await db
                .select({ eid: Media.eid })
                .from(Media)
                .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)))
        )
            .map((media) => media.eid)
            .sort();

    const deleteForGood = async (id: string) => {
        await trashPost(id);
        await batchDeletePost([id]);
    };

    const listedIds = async (path: string) => {
        const response = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
        expect(response.status).toBe(200);
        const body = (await response.json()) as { data: { list: { id: string }[] } };
        return body.data.list.map((item) => item.id);
    };

    type Summary = { id: string; type: string; quote_cover: object | null };
    /** The posts of a context carry their full text, which the board's summaries leave out. */
    type ContextPost = Summary & { description: string };
    type ContextNode = { source: string; eid: string; url: string | null; post: ContextPost | null };
    type Context = {
        quotes: ContextNode[];
        question: ContextNode | null;
        root: ContextNode | null;
        parents: ContextNode[];
        thread: ContextPost[];
    };
    type ConversationPost = ContextPost & { title: string; parent_id: string | null; is_context: boolean };
    type Conversation = {
        list: { gap: { url: string | null } | null; posts: ConversationPost[] }[];
        total: number;
        page: number;
        page_size: number;
    };

    const getData = async <T>(path: string) => {
        const response = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
        expect(response.status).toBe(200);
        return ((await response.json()) as { data: T }).data;
    };
    const contextOf = (id: string) => getData<Context>(`/api/internal/post/${id}/context`);
    const conversationOf = (id: string, query = "") => getData<Conversation>(`/api/internal/post/${id}/conversation${query}`);
    /**
     * The branches of a conversation, one string each: the gap and its link, then every post as its eid, with `<` and
     * the eid of the post it replies to when that is in the branch. Posts are imported with the title `post <eid>`.
     */
    const branchesOf = (conversation: Conversation) =>
        conversation.list.map((branch) => {
            const eid = new Map(branch.posts.map((post) => [post.id, post.title.replace(/^post /, "")]));
            const posts = branch.posts.map((post) =>
                post.parent_id ? `${eid.get(post.id)}<${eid.get(post.parent_id)}` : eid.get(post.id),
            );
            return [...(branch.gap ? [`gap ${branch.gap.url}`] : []), ...posts].join(", ");
        });
    /** A node as `post id` when it is in the library, `eid` with its url otherwise. */
    const shape = (node: ContextNode | null) => (node ? (node.post?.id ?? `${node.eid} ${node.url}`) : null);

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "post-ref" }).returning();
        userId = user.id;
        token = await sessionToken(userId);
        const [library] = await db.insert(Library).values({ name: "refs", description: "", owner_id: userId }).returning();
        libraryId = library.id;
        libraryIds.push(libraryId);
    });

    afterAll(async () => {
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(PostRef).where(inArray(PostRef.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await deleteSessions([userId]);
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(eq(User.id, userId));
    });

    describe("partial imports", () => {
        test("fill empty fields only, keep tags and media, and add new media after them", async () => {
            const id = await send("p1", { title: "full title", description: "", media: ["p1-a", "p1-b"], tags: ["kept"] });

            await send("p1", { title: "short", description: "filled", media: ["p1-c"], tags: ["other"], partial: true });

            const saved = await post(id);
            expect(saved.title).toBe("full title");
            expect(saved.description).toBe("filled");
            expect(saved.tags).toEqual(["kept"]);
            expect(saved.media_count).toBe(3);
            expect(await liveMediaEids(id)).toEqual(["p1-a", "p1-b", "p1-c"]);
        });

        test("leave a post in the recycle bin, where a full import restores it", async () => {
            const id = await send("p2", { media: ["p2-a"] });
            await trashPost(id);

            await send("p2", { partial: true });
            expect((await post(id)).recycle_time).not.toBeNull();

            await send("p2", { media: ["p2-a"] });
            expect((await post(id)).recycle_time).toBeNull();
        });

        test("only add references, while a full import replaces them and leaving refs out keeps them", async () => {
            const id = await send("p3", { refs: [{ kind: PostRefKind.QUOTE, to: "p3-q1" }] });

            await send("p3", { refs: [{ kind: PostRefKind.QUOTE, to: "p3-q2" }], partial: true });
            expect(await refsOf(id)).toEqual(["QUOTE:p3-q1", "QUOTE:p3-q2"]);

            await send("p3");
            expect(await refsOf(id)).toEqual(["QUOTE:p3-q1", "QUOTE:p3-q2"]);

            await send("p3", { refs: [{ kind: PostRefKind.QUOTE, to: "p3-q2" }] });
            expect(await refsOf(id)).toEqual(["QUOTE:p3-q2"]);

            await send("p3", { refs: [] });
            expect(await refsOf(id)).toEqual([]);
        });
    });

    test("a sync that creates a post another sync is creating updates it instead", async () => {
        const root = (author: string) =>
            v.parse(PostItemSchema, {
                title: "root",
                external_id: "x-root",
                author: { external_id: author, name: author },
                platform: PostSource.X,
                media: [],
                is_context: true,
            });
        // The first sync inserts the post and holds its transaction open; the second starts meanwhile, cannot see the
        // row yet, and inserts too, which waits on the unique index and fails once the first commits.
        let inserted!: () => void;
        let release!: () => void;
        const insertedSignal = new Promise<void>((resolve) => (inserted = resolve));
        const held = new Promise<void>((resolve) => (release = resolve));
        const first = db.transaction(async (tx) => {
            await saveIngestMetadata(root("bob"), libraryId, tx);
            inserted();
            await held;
        });
        await insertedSignal;
        const second = IngestPipeline.processPostIngest({ postData: root("bob-renamed"), targetLibraryId: libraryId });
        await Bun.sleep(200);
        release();
        await first;
        const { postId } = await second;

        const saved = await db
            .select({ id: Post.id, author_name: Post.author_name })
            .from(Post)
            .where(and(eq(Post.library_id, libraryId), eq(Post.eid, "x-root"), eq(Post.delete_status, DeleteStatus.ACTIVE)));
        expect(saved).toEqual([{ id: postId, author_name: "bob-renamed" }]);
    });

    test("is_context turns false on a full import of the post and never back to true", async () => {
        const id = await send("c1", { is_context: true });
        expect((await post(id)).is_context).toBe(true);

        await send("c1", { partial: true, is_context: false });
        expect((await post(id)).is_context).toBe(true);

        await send("c1", { is_context: false });
        expect((await post(id)).is_context).toBe(false);

        await send("c1", { is_context: true });
        expect((await post(id)).is_context).toBe(false);
    });

    test("context posts and their media stay off the board and All Pins", async () => {
        const quoted = await send("b-quoted", { is_context: true, media: ["b-quoted-m"] });
        const saver = await send("b-saver", { refs: [{ kind: PostRefKind.QUOTE, to: "b-quoted" }], media: ["b-saver-m"] });

        const board = await listedIds(`/api/internal/post/list?library_id=${libraryId}`);
        expect(board).toContain(saver);
        expect(board).not.toContain(quoted);

        const [quotedMedia] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, quoted));
        const [saverMedia] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, saver));
        const pins = await listedIds(`/api/internal/media/list?library_id=${libraryId}`);
        expect(pins).toContain(saverMedia!.id);
        expect(pins).not.toContain(quotedMedia!.id);
    });

    describe("deleting a post for good", () => {
        test("takes the rest of its thread, and keeps context another post still anchors", async () => {
            const t1 = await send("t1");
            const t2 = await send("t2", {
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "t1" },
                    { kind: PostRefKind.REPLY_ROOT, to: "t1" },
                ],
            });
            const t3 = await send("t3", {
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "t2" },
                    { kind: PostRefKind.REPLY_ROOT, to: "t1" },
                ],
            });
            const quoted = await send("t-quoted", { author: "bob", is_context: true, media: ["t-quoted-m"] });
            await send("t2", { is_context: true, partial: true, refs: [{ kind: PostRefKind.QUOTE, to: "t-quoted" }] });
            await send("t-other", { refs: [{ kind: PostRefKind.QUOTE, to: "t-quoted" }] });

            await deleteForGood(t1);

            expect(await isLive(t2)).toBe(false);
            expect(await isLive(t3)).toBe(false);
            expect(await refsOf(t2)).toEqual([]);
            expect(await isLive(quoted)).toBe(true);
            expect(await liveMediaEids(quoted)).toEqual(["t-quoted-m"]);
        });

        test("orphans a branch whose context shares a root with a branch that stays", async () => {
            // e1 → c1 → a and e2 → c2 → a, where c1, c2 and a are context and a is the shared root.
            const a = await send("v-a", { author: "root", is_context: true });
            const c1 = await send("v-c1", { author: "carol", is_context: true, refs: [{ kind: PostRefKind.REPLY, to: "v-a" }] });
            const c2 = await send("v-c2", { author: "dave", is_context: true, refs: [{ kind: PostRefKind.REPLY, to: "v-a" }] });
            await send("v-e1", {
                author: "erin",
                refs: [
                    { kind: PostRefKind.REPLY, to: "v-c1" },
                    { kind: PostRefKind.REPLY_ROOT, to: "v-a" },
                ],
            });
            const e2 = await send("v-e2", {
                author: "frank",
                refs: [
                    { kind: PostRefKind.REPLY, to: "v-c2" },
                    { kind: PostRefKind.REPLY_ROOT, to: "v-a" },
                ],
            });

            await deleteForGood(e2);

            expect(await isLive(c2)).toBe(false);
            expect(await isLive(c1)).toBe(true);
            expect(await isLive(a)).toBe(true);
        });

        test("orphans the author's reply under someone else's comment, though it names the author's root", async () => {
            // root (saved) ← comment by bob ← reply by alice, the root's author: the reply hangs below bob's comment.
            await send("r-root");
            const comment = await send("r-comment", {
                author: "bob",
                refs: [
                    { kind: PostRefKind.REPLY, to: "r-root" },
                    { kind: PostRefKind.REPLY_ROOT, to: "r-root" },
                ],
            });
            const reply = await send("r-reply", {
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "r-comment" },
                    { kind: PostRefKind.REPLY_ROOT, to: "r-root" },
                ],
            });
            // Saved so that the reply has an anchor: a later post replying to it.
            const later = await send("r-later", { author: "bob", refs: [{ kind: PostRefKind.REPLY, to: "r-reply" }] });
            await deleteForGood(comment);
            expect(await isLive(reply)).toBe(true);

            await deleteForGood(later);
            expect(await isLive(reply)).toBe(false);
        });

        test("keeps answers chosen under a saved question, and the question saved with an answer", async () => {
            const question = await send("q-question");
            const answer = await send("q-answer", {
                author: "bob",
                is_context: true,
                refs: [{ kind: PostRefKind.ANSWER_OF, to: "q-question" }],
            });
            const otherQuestion = await send("q-other", { is_context: true });
            const savedAnswer = await send("q-saved", { author: "bob", refs: [{ kind: PostRefKind.ANSWER_OF, to: "q-other" }] });

            expect(await isLive(answer)).toBe(true);

            await deleteForGood(savedAnswer);
            expect(await isLive(otherQuestion)).toBe(false);

            await deleteForGood(question);
            expect(await isLive(answer)).toBe(false);
        });
    });

    describe("the context of a post", () => {
        test("shows the quoted post one level out, without the other posts quoting it", async () => {
            const hot = await send("h-hot", { author: "bob", is_context: true, media: ["h-hot-m"] });
            const savers = [];
            for (const eid of ["h-s1", "h-s2", "h-s3"]) {
                savers.push(await send(eid, { refs: [{ kind: PostRefKind.QUOTE, to: "h-hot" }] }));
            }
            await send("h-hot", { author: "bob", is_context: true, partial: true, refs: [{ kind: PostRefKind.QUOTE, to: "h-deeper" }] });

            const context = await contextOf(savers[0]!);
            expect(context.quotes.map(shape)).toEqual([hot]);
            expect(context.thread).toEqual([]);
            expect(context.parents).toEqual([]);
            expect([context.root, context.question]).toEqual([null, null]);

            const hotContext = await contextOf(hot);
            expect(hotContext.quotes.map(shape)).toEqual(["h-deeper null"]);
            expect(hotContext.thread).toEqual([]);
        });

        test("lends the quoted post's cover to a board card without media of its own", async () => {
            await send("cv-quoted", { author: "bob", is_context: true, media: ["cv-quoted-m"] });
            const quoting = await send("cv-quoting", { refs: [{ kind: PostRefKind.QUOTE, to: "cv-quoted" }] });
            const withMedia = await send("cv-own", { media: ["cv-own-m"], refs: [{ kind: PostRefKind.QUOTE, to: "cv-quoted" }] });
            const plain = await send("cv-plain", { refs: [{ kind: PostRefKind.QUOTE, to: "cv-missing" }] });

            const board = await getData<{ list: Summary[] }>(`/api/internal/post/list?library_id=${libraryId}&count=100`);
            const card = (id: string) => board.list.find((item) => item.id === id)!;
            expect(card(quoting)).toMatchObject({ type: "TEXT", quote_cover: { small: null, medium: null, large: null } });
            expect(card(withMedia)).toMatchObject({ type: "MULTI_MEDIA", quote_cover: null });
            expect(card(plain)).toMatchObject({ type: "TEXT", quote_cover: null });
            expect(card(quoting)).not.toHaveProperty("description");
        });

        test("shows a gap above the saved parent, closed once the middle post is imported", async () => {
            // root ← middle (not saved) ← parent ← reply
            const root = await send("g-root", { author: "bob", is_context: true });
            const parent = await send("g-parent", {
                author: "carol",
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "g-middle", url: "https://x.com/i/status/g-middle" },
                    { kind: PostRefKind.REPLY_ROOT, to: "g-root" },
                ],
            });
            const reply = await send("g-reply", {
                refs: [
                    { kind: PostRefKind.REPLY, to: "g-parent" },
                    { kind: PostRefKind.REPLY_ROOT, to: "g-root" },
                ],
            });

            const before = await contextOf(reply);
            expect(shape(before.root)).toBe(root);
            expect(before.parents.map(shape)).toEqual([parent, "g-middle https://x.com/i/status/g-middle"]);

            const middle = await send("g-middle", {
                author: "dave",
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "g-root" },
                    { kind: PostRefKind.REPLY_ROOT, to: "g-root" },
                ],
            });

            const after = await contextOf(reply);
            expect(after.parents.map(shape)).toEqual([parent, middle, root]);
            expect(shape(after.root)).toBe(root);
        });

        test("stops the parent chain at a saved post that names only its root", async () => {
            // A quoted tweet that is itself a reply arrives with REPLY_ROOT alone: the chain ends there, short of the root.
            const root = await send("rr-root", { author: "bob", is_context: true });
            const quoted = await send("rr-quoted", {
                author: "carol",
                is_context: true,
                refs: [{ kind: PostRefKind.REPLY_ROOT, to: "rr-root" }],
            });
            const reply = await send("rr-reply", {
                refs: [
                    { kind: PostRefKind.REPLY, to: "rr-quoted" },
                    { kind: PostRefKind.REPLY_ROOT, to: "rr-root" },
                ],
            });

            const context = await contextOf(reply);
            expect(shape(context.root)).toBe(root);
            expect(context.parents.map(shape)).toEqual([quoted]);

            const own = await contextOf(quoted);
            expect(shape(own.root)).toBe(root);
            expect(own.parents).toEqual([]);
        });

        test("continues the thread with the author's own replies only", async () => {
            // t1 ← t2 ← t3 by alice; bob's comment on t1 and alice's answer to it are not the thread.
            const t1 = await send("th-1");
            const t2 = await send("th-2", {
                is_context: true,
                description: "the second part",
                refs: [{ kind: PostRefKind.REPLY, to: "th-1" }],
            });
            const t3 = await send("th-3", { is_context: true, refs: [{ kind: PostRefKind.REPLY, to: "th-2" }] });
            await send("th-bob", { author: "bob", refs: [{ kind: PostRefKind.REPLY, to: "th-1" }] });
            await send("th-answer", { refs: [{ kind: PostRefKind.REPLY, to: "th-bob" }] });

            const thread = (await contextOf(t1)).thread;
            expect(thread.map((post) => post.id)).toEqual([t2, t3]);
            // The reading layout shows each post of the thread in full.
            expect(thread[0]!.description).toBe("the second part");
            expect((await contextOf(t3)).parents.map(shape)).toEqual([t2, t1]);
        });
    });

    describe("the other saved replies in a conversation", () => {
        type Page = { list: { id: string }[]; total: number; page: number; page_size: number };
        const repliesPage = (id: string, query = "") => getData<Page>(`/api/internal/post/${id}/conversation-replies${query}`);
        const repliesOf = async (id: string) => (await repliesPage(id)).list.map((item) => item.id);
        const reply = (eid: string, parent: string, sent: Sent = {}) =>
            send(eid, {
                ...sent,
                refs: [
                    { kind: PostRefKind.REPLY, to: parent },
                    { kind: PostRefKind.REPLY_ROOT, to: "cr-a" },
                ],
            });

        // A ← D ← E ← E2 (alice's thread) and A ← H ← I: two saved branches of one conversation.
        let a = "";
        let d = "";
        let e = "";
        let e2 = "";
        let i = "";
        let otherLibrary = "";
        beforeAll(async () => {
            a = await send("cr-a", { author: "bob", is_context: true });
            d = await reply("cr-d", "cr-a", { author: "carol" });
            e = await reply("cr-e", "cr-d");
            await reply("cr-h", "cr-a", { author: "dave", is_context: true });
            i = await reply("cr-i", "cr-h");
            e2 = await reply("cr-e2", "cr-e");
            await trashPost(await reply("cr-t", "cr-a", { author: "erin" }));
            const [library] = await db.insert(Library).values({ name: "refs 2", description: "", owner_id: userId }).returning();
            otherLibrary = library.id;
            libraryIds.push(otherLibrary);
            await reply("cr-x", "cr-a", { library: otherLibrary });
        });

        test("lists the saved replies of the other branch, not the post's parents or thread", async () => {
            expect((await contextOf(e)).parents.map(shape)).toEqual([d, a]);
            expect(await repliesOf(e)).toEqual([i]);
            expect(await repliesOf(i)).toEqual([d, e, e2]);
            expect(await repliesOf(e2)).toEqual([i]);
        });

        test("lists every saved reply under the root, oldest first and a page at a time", async () => {
            expect(await repliesOf(a)).toEqual([d, e, i, e2]);
            const first = await repliesPage(a, "?page=1&page_size=3");
            expect(first).toMatchObject({ total: 4, page: 1, page_size: 3 });
            expect(first.list.map((item) => item.id)).toEqual([d, e, i]);
            const second = await repliesPage(a, "?page=2&page_size=3");
            expect(second).toMatchObject({ total: 4, page: 2 });
            expect(second.list.map((item) => item.id)).toEqual([e2]);
        });

        test("leaves out context posts, posts in the trash and other libraries", async () => {
            const [other] = await db
                .select({ id: Post.id })
                .from(Post)
                .where(and(eq(Post.library_id, otherLibrary), eq(Post.eid, "cr-x")));
            expect(await repliesOf(other!.id)).toEqual([]);
            // The context post cr-h and the trashed cr-t never show; the root's list above already holds only saved posts.
            expect((await repliesPage(a)).total).toBe(4);
        });

        test("follows no quotes: a post quoted by many brings none of its quoters along", async () => {
            const hot = await send("crq-hot", { author: "bob" });
            const quoters = [];
            for (const eid of ["crq-1", "crq-2"]) quoters.push(await send(eid, { refs: [{ kind: PostRefKind.QUOTE, to: "crq-hot" }] }));
            expect(await repliesOf(hot)).toEqual([]);
            expect(await repliesOf(quoters[0]!)).toEqual([]);
        });

        test("rejects a page size beyond the bound", async () => {
            const response = await app.request(`/api/internal/post/${a}/conversation-replies?page_size=101`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            expect(response.status).toBe(400);
        });
    });

    describe("the whole conversation below a root", () => {
        const reply = (eid: string, parent: string | null, sent: Sent = {}) =>
            send(eid, {
                ...sent,
                refs: [
                    ...(parent ? [{ kind: PostRefKind.REPLY, to: parent, url: `https://x.com/i/status/${parent}` }] : []),
                    { kind: PostRefKind.REPLY_ROOT, to: "co-a" },
                    ...(sent.refs ?? []),
                ],
            });

        /*
         * co-a ← co-d ← co-e ← co-e2 (alice's thread), and co-f under co-d too;
         * co-a ← (co-gone, not saved) ← co-h ← co-i, and co-j under co-gone too;
         * co-k names only the root, so nothing says where it hangs.
         */
        let a = "";
        let e = "";
        let i = "";
        const full = [
            "co-d, co-e<co-d, co-e2<co-e, co-f<co-d",
            "gap https://x.com/i/status/co-gone, co-h, co-i<co-h, co-j",
            "gap null, co-k",
        ];
        beforeAll(async () => {
            a = await send("co-a", { author: "bob", is_context: true, description: "the root" });
            await reply("co-d", "co-a", { author: "carol" });
            e = await reply("co-e", "co-d");
            await reply("co-f", "co-d", { author: "frank", is_context: true, description: "frank replies" });
            await reply("co-h", "co-gone", { author: "dave", is_context: true });
            i = await reply("co-i", "co-h");
            await reply("co-j", "co-gone", { author: "erin" });
            await reply("co-e2", "co-e");
            await reply("co-k", null, { author: "kim", is_context: true });
            await trashPost(await reply("co-t", "co-a", { author: "tom" }));
            await send("co-q", { refs: [{ kind: PostRefKind.QUOTE, to: "co-a" }] });
            const [library] = await db.insert(Library).values({ name: "refs 3", description: "", owner_id: userId }).returning();
            libraryIds.push(library.id);
            await reply("co-x", "co-a", { library: library.id });
        });

        test("gathers every branch below the root, context posts and gaps included", async () => {
            const conversation = await conversationOf(a);
            // co-t is in the trash, co-q only quotes the root, co-x is in another library.
            expect(branchesOf(conversation)).toEqual(full);
            expect(conversation).toMatchObject({ total: 3, page: 1, page_size: 10 });
            const posts = conversation.list.flatMap((branch) => branch.posts);
            expect(posts.find((post) => post.title === "post co-f")).toMatchObject({ is_context: true, description: "frank replies" });
            expect(posts.find((post) => post.title === "post co-e")).toMatchObject({ is_context: false });
        });

        test("is empty for a reply, which shows its own path instead", async () => {
            for (const id of [e, i]) expect(await conversationOf(id)).toMatchObject({ list: [], total: 0 });
        });

        test("pages by branch", async () => {
            const pages = await Promise.all([1, 2, 3, 4].map((page) => conversationOf(a, `?page=${page}&page_size=1`)));
            expect(pages.map(branchesOf)).toEqual([[full[0]], [full[1]], [full[2]], []]);
            expect(pages[0]).toMatchObject({ total: 3, page: 1, page_size: 1 });
        });

        test("rejects a page size beyond the bound", async () => {
            const response = await app.request(`/api/internal/post/${a}/conversation?page_size=51`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            expect(response.status).toBe(400);
        });

        test("closes a gap once the missing reply is imported", async () => {
            await reply("co-gone", "co-a", { author: "gina", is_context: true });
            // Branches keep the order of their first posts, and the missing reply arrived last.
            expect(branchesOf(await conversationOf(a))).toEqual([full[0], full[2], "co-gone, co-h<co-gone, co-i<co-h, co-j<co-gone"]);
        });
    });

    describe("the reply line of a board card", () => {
        const replyTo = async (id: string) => (await loadPostSummaries(userId, [id]))[0]!.reply_to;
        const replyOf = (eid: string, parent: string, root?: string, author?: string) =>
            send(eid, {
                author,
                refs: [{ kind: PostRefKind.REPLY, to: parent }, ...(root ? [{ kind: PostRefKind.REPLY_ROOT, to: root }] : [])],
            });

        test("names the saved parent's author and the saved root's title", async () => {
            await send("rl-root", { author: "bob", title: "what the talk is about", is_context: true });
            await send("rl-parent", {
                author: "carol",
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "rl-root" },
                    { kind: PostRefKind.REPLY_ROOT, to: "rl-root" },
                ],
            });
            const reply = await replyOf("rl-reply", "rl-parent", "rl-root");

            expect(await replyTo(reply)).toEqual({ author_name: "carol", root_title: "what the talk is about" });
            const board = await getData<{ list: (Summary & { reply_to: unknown })[] }>(
                `/api/internal/post/list?library_id=${libraryId}&count=100`,
            );
            expect(board.list.find((item) => item.id === reply)?.reply_to).toEqual({
                author_name: "carol",

                root_title: "what the talk is about",
            });
        });

        test("leaves out the parent or the root that is not saved", async () => {
            await send("rl2-root", { author: "bob", title: "saved root", is_context: true });
            await send("rl2-parent", { author: "carol", is_context: true, refs: [{ kind: PostRefKind.REPLY, to: "rl2-missing-root" }] });

            const parentMissing = await replyOf("rl2-a", "rl2-missing-parent", "rl2-root");
            const rootMissing = await replyOf("rl2-b", "rl2-parent", "rl2-missing-root");
            const bothMissing = await replyOf("rl2-c", "rl2-missing-parent", "rl2-missing-root");
            const noRoot = await replyOf("rl2-d", "rl2-parent");

            expect(await replyTo(parentMissing)).toEqual({ author_name: null, root_title: "saved root" });
            expect(await replyTo(rootMissing)).toEqual({ author_name: "carol", root_title: null });
            expect(await replyTo(bothMissing)).toEqual({ author_name: null, root_title: null });
            expect(await replyTo(noRoot)).toEqual({ author_name: "carol", root_title: null });
        });

        test("leaves out the root when it is the parent itself", async () => {
            await send("rl3-root", { author: "bob", title: "root and parent", is_context: true });
            const reply = await replyOf("rl3-reply", "rl3-root", "rl3-root");

            expect(await replyTo(reply)).toEqual({ author_name: "bob", root_title: null });
        });

        test("counts a parent in the trash as not saved", async () => {
            const parent = await send("rl4-parent", { author: "carol" });
            const reply = await replyOf("rl4-reply", "rl4-parent");
            await trashPost(parent);

            expect(await replyTo(reply)).toEqual({ author_name: null, root_title: null });
        });

        test("is null without a REPLY, and kept for a reply to the author's own post", async () => {
            const first = await send("rl5-1", { title: "first of a thread" });
            const own = await replyOf("rl5-2", "rl5-1", "rl5-1");
            const quoted = await send("rl5-quoted", { author: "carol", refs: [{ kind: PostRefKind.REPLY_ROOT, to: "rl5-1" }] });

            expect(await replyTo(first)).toBeNull();
            expect(await replyTo(quoted)).toBeNull();
            expect(await replyTo(own)).toEqual({ author_name: "alice", root_title: null });
        });

        test("loads a whole page with the same number of queries as one post", async () => {
            await send("rl6-root", { author: "bob", title: "busy talk", is_context: true });
            const replies = [];
            for (let i = 0; i < 6; i++) {
                await send(`rl6-parent-${i}`, { author: `user${i}`, is_context: true });
                replies.push(await replyOf(`rl6-reply-${i}`, `rl6-parent-${i}`, "rl6-root"));
            }

            const queriesFor = async (ids: string[]) => {
                const spy = spyOn(pool, "query");
                try {
                    const summaries = await loadPostSummaries(userId, ids);
                    expect(summaries.map((summary) => summary.reply_to?.author_name)).toEqual(ids.map((_, i) => `user${i}`));
                    return spy.mock.calls.length;
                } finally {
                    spy.mockRestore();
                }
            };
            const one = await queriesFor(replies.slice(0, 1));
            expect(one).toBeGreaterThan(0);
            expect(await queriesFor(replies)).toBe(one);
        });
    });

    describe("answers to a question", () => {
        type AnswerSummary = Summary & { kind: string; excerpt: string | null };
        type Page = { list: AnswerSummary[]; total: number; page: number; page_size: number };
        const answersPage = (id: string, query = "") => getData<Page>(`/api/internal/post/${id}/answers${query}`);
        const answerIds = async (id: string, query = "") => (await answersPage(id, query)).list.map((item) => item.id);

        const zhihuAnswer = (eid: string, target: string, sent: Sent = {}) =>
            send(eid, {
                platform: PostSource.ZHIHU,
                kind: PostKind.ANSWER,
                ...sent,
                refs: [{ kind: PostRefKind.ANSWER_OF, platform: PostSource.ZHIHU, to: target }, ...(sent.refs ?? [])],
            });

        let question = "";
        let aOld = "";
        let aContext = "";
        let aFallbackTime = "";
        let aNew = "";
        let otherLibrary = "";
        let strangerId = "";
        let strangerToken = "";

        beforeAll(async () => {
            question = await send("qa-q", {
                platform: PostSource.ZHIHU,
                kind: PostKind.QUESTION,
                title: "Why is the sky blue?",
            });
            // Imported out of publish-time order to verify sorting by published_time, falling back to create_time.
            aNew = await zhihuAnswer("qa-a-new", "qa-q", {
                author: "carol",
                description: "Newest answer body.",
                published_time: "2026-03-01T10:00:00Z",
            });
            aOld = await zhihuAnswer("qa-a-old", "qa-q", {
                author: "bob",
                description: "Oldest answer body.",
                published_time: "2026-01-01T10:00:00Z",
            });
            aContext = await zhihuAnswer("qa-a-ctx", "qa-q", {
                author: "dave",
                is_context: true,
                description: "Context answer saved with the question.",
                published_time: "2026-02-01T10:00:00Z",
            });
            aFallbackTime = await zhihuAnswer("qa-a-no-pub", "qa-q", {
                author: "erin",
                description: "Answer without publish time.",
            });
            await db
                .update(Post)
                .set({ create_time: Temporal.Instant.from("2026-02-15T10:00:00Z") })
                .where(eq(Post.id, aFallbackTime));

            // One level of incoming ANSWER_OF only: an answer pointing to an answer is not listed, nor quotes/replies.
            await zhihuAnswer("qa-nested", "qa-a-old", { author: "frank" });
            await send("qa-quote", {
                platform: PostSource.ZHIHU,
                refs: [{ kind: PostRefKind.QUOTE, platform: PostSource.ZHIHU, to: "qa-q" }],
            });
            await send("qa-reply", {
                platform: PostSource.ZHIHU,
                refs: [{ kind: PostRefKind.REPLY, platform: PostSource.ZHIHU, to: "qa-q" }],
            });

            // Trashed and permanently deleted answers are excluded.
            await trashPost(await zhihuAnswer("qa-trashed", "qa-q", { author: "gina" }));
            const deletedId = await zhihuAnswer("qa-deleted", "qa-q", { author: "hank" });
            await deleteForGood(deletedId);

            // An answer in another library pointing to the same (source, eid) is excluded.
            const [library] = await db.insert(Library).values({ name: "refs qa other", description: "", owner_id: userId }).returning();
            otherLibrary = library.id;
            libraryIds.push(otherLibrary);
            await zhihuAnswer("qa-other-lib", "qa-q", { library: otherLibrary });

            const [stranger] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "qa-stranger" }).returning();
            strangerId = stranger.id;
            strangerToken = await sessionToken(strangerId);
        });

        afterAll(async () => {
            await deleteSessions([strangerId]);
            await db.delete(User).where(eq(User.id, strangerId));
        });

        test("lists one level of incoming ANSWER_OF edges in the same library, ordered by publish time, paginated without full bodies", async () => {
            const full = await answersPage(question);
            expect(full).toMatchObject({ total: 4, page: 1, page_size: 20 });
            expect(full.list.map((item) => item.id)).toEqual([aOld, aContext, aFallbackTime, aNew]);
            expect(full.list[0]).toMatchObject({ kind: PostKind.ANSWER, excerpt: "Oldest answer body." });
            expect(full.list[0]).not.toHaveProperty("description");

            const page1 = await answersPage(question, "?page=1&page_size=2");
            expect(page1).toMatchObject({ total: 4, page: 1, page_size: 2 });
            expect(page1.list.map((item) => item.id)).toEqual([aOld, aContext]);

            const page2 = await answersPage(question, "?page=2&page_size=2");
            expect(page2).toMatchObject({ total: 4, page: 2, page_size: 2 });
            expect(page2.list.map((item) => item.id)).toEqual([aFallbackTime, aNew]);

            expect(await answerIds(aNew)).toEqual([]);
        });

        test("rejects a page size beyond the bound", async () => {
            const response = await app.request(`/api/internal/post/${question}/answers?page_size=101`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            expect(response.status).toBe(400);
        });

        test("returns the same error as post detail when the caller cannot read the question", async () => {
            const [detailRes, answersRes] = await Promise.all([
                app.request(`/api/internal/post/detail/${question}`, { headers: { Authorization: `Bearer ${strangerToken}` } }),
                app.request(`/api/internal/post/${question}/answers`, { headers: { Authorization: `Bearer ${strangerToken}` } }),
            ]);
            expect(answersRes.status).toBe(detailRes.status);
            expect(await answersRes.json()).toEqual(await detailRes.json());
        });
    });
});
