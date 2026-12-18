import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, inArray } from "drizzle-orm";
import * as v from "valibot";

import {
    File as DbFile,
    FileStatus,
    Library,
    Post,
    PostFormat,
    InlineImage,
    InlineImagePreview,
    InlineImagePreviewSize,
    JobQueue,
    PostKind,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema } from "@/features/ingest/schema";
import { PostService } from "@/features/post/post-service";
import { db } from "@/global/db";

/** Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance. */
const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;

let libraryId = crypto.randomUUID();
const fileIds: string[] = [];

afterEach(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    const images = await db.select({ id: InlineImage.id }).from(InlineImage).where(eq(InlineImage.library_id, libraryId));
    if (images.length > 0) {
        await db.delete(InlineImagePreview).where(
            inArray(
                InlineImagePreview.inline_image_id,
                images.map((image) => image.id),
            ),
        );
    }
    await db.delete(InlineImage).where(eq(InlineImage.library_id, libraryId));
    await db.delete(Post).where(eq(Post.library_id, libraryId));
    await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    if (fileIds.length > 0) await db.delete(DbFile).where(inArray(DbFile.id, fileIds.splice(0)));
    libraryId = crypto.randomUUID();
});

async function createLibrary() {
    await db.insert(Library).values({ id: libraryId, name: "test", description: "", owner_id: crypto.randomUUID() }).onConflictDoNothing();
}

const url = (eid: string, version = 1) => `https://pic1.zhimg.com/${eid}_${version}.jpg`;

function answer(fields: Record<string, unknown> = {}) {
    return v.parse(PostItemSchema, {
        title: "question",
        external_id: "answer:2000",
        platform: "ZHIHU",
        kind: "ANSWER",
        format: "MARKDOWN",
        author: { name: "a" },
        media: [],
        ...fields,
    });
}

const sync = (fields: Record<string, unknown> = {}) => db.transaction((tx) => saveIngestMetadata(answer(fields), libraryId, tx));

async function bodyImages(postId: string) {
    return db.select().from(InlineImage).where(eq(InlineImage.post_id, postId)).orderBy(asc(InlineImage.eid));
}

async function readPost(postId: string) {
    const [post] = await db.select().from(Post).where(eq(Post.id, postId));
    return post!;
}

async function activeFile() {
    const [file] = await db
        .insert(DbFile)
        .values({ path: `tests/${crypto.randomUUID()}.jpg`, bucket: "test", mime_type: "image/jpeg", status: FileStatus.ACTIVE })
        .returning({ id: DbFile.id });
    fileIds.push(file!.id);
    return file!.id;
}

async function fileStatus(id: string) {
    const [file] = await db.select({ status: DbFile.status }).from(DbFile).where(eq(DbFile.id, id));
    return file?.status;
}

/** Marks an image downloaded, with a preview, as the download and preview pipelines will. */
async function complete(imageId: string) {
    const fileId = await activeFile();
    const previewFileId = await activeFile();
    await db
        .update(InlineImage)
        .set({ status: SyncStatus.COMPLETED, file_id: fileId, width: 800, height: 600 })
        .where(eq(InlineImage.id, imageId));
    await db.insert(InlineImagePreview).values({
        inline_image_id: imageId,
        size: InlineImagePreviewSize.READING,
        source_file_id: fileId,
        recipe_version: 1,
        file_id: previewFileId,
        width: 800,
        height: 600,
    });
    return { fileId, previewFileId };
}

describe("inline images follow the description", () => {
    databaseTest("an old client's post stays a plain-text POST with no inline images", async () => {
        await createLibrary();
        const { postId } = await db.transaction((tx) =>
            saveIngestMetadata(
                v.parse(PostItemSchema, {
                    title: "t",
                    description: "**not** ![bold](inline:a)",
                    external_id: "1",
                    platform: "X",
                    author: {},
                    media: [],
                }),
                libraryId,
                tx,
            ),
        );
        const post = await readPost(postId);
        expect(post.kind).toBe(PostKind.POST);
        expect(post.format).toBe(PostFormat.TEXT);
        expect(await bodyImages(postId)).toEqual([]);
    });

    databaseTest("only images the description references get rows, each once", async () => {
        await createLibrary();
        const { postId } = await sync({
            description: "![a](inline:a)\n\n![a again](inline:a)\n\n```\n![c](inline:c)\n```\n\n![missing](inline:missing)",
            inline_images: [
                { external_id: "a", url: url("a") },
                { external_id: "b", url: url("b") },
                { external_id: "c", url: url("c") },
            ],
        });
        const post = await readPost(postId);
        expect(post.kind).toBe(PostKind.ANSWER);
        expect(post.format).toBe(PostFormat.MARKDOWN);
        const images = await bodyImages(postId);
        expect(images.map((image) => [image.eid, image.status, image.source_urls])).toEqual([["a", SyncStatus.PENDING, [url("a")]]]);
        expect(images[0]!.library_id).toBe(libraryId);
    });

    databaseTest("a new description adds the images it references and drops the rest with their files", async () => {
        await createLibrary();
        const { postId } = await sync({
            description: "![a](inline:a) ![b](inline:b)",
            inline_images: [
                { external_id: "a", url: url("a") },
                { external_id: "b", url: url("b") },
            ],
        });
        const dropped = (await bodyImages(postId)).find((image) => image.eid === "b")!;
        const { fileId, previewFileId } = await complete(dropped.id);

        await sync({ description: "![a](inline:a) ![c](inline:c)", inline_images: [{ external_id: "c", url: url("c") }] });

        expect((await bodyImages(postId)).map((image) => image.eid)).toEqual(["a", "c"]);
        expect(await db.select().from(InlineImagePreview).where(eq(InlineImagePreview.inline_image_id, dropped.id))).toEqual([]);
        expect(await fileStatus(fileId)).toBe(FileStatus.DELETED);
        expect(await fileStatus(previewFileId)).toBe(FileStatus.DELETED);
    });

    databaseTest("new addresses restart an image not yet downloaded and never download a downloaded one again", async () => {
        await createLibrary();
        const description = "![a](inline:a) ![b](inline:b)";
        const { postId } = await sync({
            description,
            inline_images: [
                { external_id: "a", url: url("a") },
                { external_id: "b", url: url("b") },
            ],
        });
        const [a, b] = await bodyImages(postId);
        await db
            .update(InlineImage)
            .set({
                status: SyncStatus.FAILED,
                last_error: "403",
                error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                error_source_urls: [url("a")],
            })
            .where(eq(InlineImage.id, a!.id));
        const { fileId } = await complete(b!.id);

        // Left out, the addresses stay as they are.
        await sync({ description });
        expect((await bodyImages(postId)).map((image) => image.source_urls)).toEqual([[url("a")], [url("b")]]);

        await sync({
            description,
            inline_images: [
                { external_id: "a", url: url("a", 2) },
                { external_id: "b", url: url("b", 2) },
            ],
        });
        const [refreshedA, refreshedB] = await bodyImages(postId);
        expect(refreshedA).toMatchObject({
            id: a!.id,
            status: SyncStatus.PENDING,
            source_urls: [url("a", 2)],
            last_error: null,
            error_kind: null,
        });
        expect(refreshedB).toMatchObject({ id: b!.id, status: SyncStatus.COMPLETED, source_urls: [url("b", 2)], file_id: fileId });
    });

    databaseTest("the user's edit drops the images it stops referencing; imports then keep the description and its format", async () => {
        await createLibrary();
        const { postId } = await sync({
            description: "![a](inline:a) ![b](inline:b)",
            inline_images: [
                { external_id: "a", url: url("a") },
                { external_id: "b", url: url("b") },
            ],
        });
        const edited = "![a](inline:a) and my note";
        await PostService.updateInfo(postId, { description: edited });
        expect((await bodyImages(postId)).map((image) => image.eid)).toEqual(["a"]);

        // The import's own description and format are ignored; only the images the edited description references take
        // new addresses, and the dropped one does not come back.
        await sync({
            description: "![a](inline:a) ![b](inline:b) ![c](inline:c)",
            format: "TEXT",
            inline_images: undefined,
        });
        await sync({
            description: "![a](inline:a) ![b](inline:b) ![c](inline:c)",
            inline_images: [
                { external_id: "a", url: url("a", 2) },
                { external_id: "b", url: url("b", 2) },
                { external_id: "c", url: url("c", 2) },
            ],
        });
        const post = await readPost(postId);
        expect(post.description).toBe(edited);
        expect(post.format).toBe(PostFormat.MARKDOWN);
        expect((await bodyImages(postId)).map((image) => [image.eid, image.source_urls])).toEqual([["a", [url("a", 2)]]]);
    });

    databaseTest("an edit that leaves the description as it was keeps every image", async () => {
        await createLibrary();
        const description = "![a](inline:a)";
        const { postId } = await sync({ description, inline_images: [{ external_id: "a", url: url("a") }] });
        await PostService.updateInfo(postId, { title: "renamed", description });
        expect((await bodyImages(postId)).map((image) => image.eid)).toEqual(["a"]);
        expect((await readPost(postId)).user_edited_fields).toEqual(["title"]);
    });

    databaseTest("partial data fills an empty description with its format and images, and otherwise leaves all three", async () => {
        await createLibrary();
        const { postId } = await sync({ kind: "QUESTION", format: "TEXT", description: "", title: "question" });

        await sync({
            partial: true,
            kind: "POST",
            description: "![a](inline:a)",
            inline_images: [{ external_id: "a", url: url("a") }],
        });
        let post = await readPost(postId);
        expect([post.kind, post.format, post.description]).toEqual([PostKind.QUESTION, PostFormat.MARKDOWN, "![a](inline:a)"]);
        expect((await bodyImages(postId)).map((image) => [image.eid, image.source_urls])).toEqual([["a", [url("a")]]]);

        await sync({
            partial: true,
            format: "MARKDOWN",
            description: "![a](inline:a) ![b](inline:b)",
            inline_images: [
                { external_id: "a", url: url("a", 2) },
                { external_id: "b", url: url("b") },
            ],
        });
        post = await readPost(postId);
        expect(post.description).toBe("![a](inline:a)");
        expect((await bodyImages(postId)).map((image) => [image.eid, image.source_urls])).toEqual([["a", [url("a")]]]);

        // A full import writes its kind.
        await sync({ kind: "QUESTION", description: "![a](inline:a)" });
        expect((await readPost(postId)).kind).toBe(PostKind.QUESTION);
    });
});
