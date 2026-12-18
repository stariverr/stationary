import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import * as v from "valibot";
import {
    Author,
    File as DbFile,
    FileStatus,
    InlineImage,
    InlineImagePreview,
    JobQueue,
    Library,
    Media,
    MediaOriginal,
    MediaPreview,
    Post,
    PostCover,
    PostCoverPreview,
    PostRef,
    PreviewSize,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema } from "@/features/ingest/schema";
import { previewPipeline } from "@/features/media/preview-pipeline";
import { loadPostErrorKinds } from "@/features/media/source-rows";
import { loadCoverOriginalUrl } from "@/features/post/cover";
import { deletePost, restorePost, trashPost } from "@/features/post/lifecycle";
import { PostService } from "@/features/post/post-service";
import { loadPostSummaries } from "@/features/post/summary";
import { retrySync } from "@/features/sync/retry-sync";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { PIPELINE_NAMES } from "@/infra/queue/pipelines";
import { pipelineStatus, retryFailures } from "@/infra/queue/status";
import type { PipelineHandler, PipelineHandlers, SubjectPipelineHandler } from "@/infra/queue/types";
import { QueueWorker } from "@/infra/queue/worker";
import { MEDIA_RECIPE_VERSION } from "@/lib/utils/preview_profiles";

/**
 * The cover of a post (docs/content_model.zh-Hans.md "3.7 Post 封面", docs/external_api.contract.md "Post covers"):
 * imported, downloaded and rendered by the real `post_cover` kinds of download and preview against a local HTTP server
 * that also stands in for S3, replaced and removed by imports, shown on the Board and in the detail, and deleted with
 * its post. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
const runDbTests = process.env.RUN_DB_TESTS === "1";

const sources = new Map<string, Uint8Array>();
const objects = new Map<string, Uint8Array>();
let server: ReturnType<typeof Bun.serve> | undefined;
let workDir = "";
const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;
const spies: { mockRestore(): void }[] = [];

const base = () => `http://127.0.0.1:${server!.port}`;
const sourceUrl = (name: string) => `${base()}/source/${name}`;

/** Makes an image with ImageMagick and serves it at /source/<name>. */
async function image(name: string, args: string[]) {
    const path = join(workDir, name);
    const magick = Bun.spawnSync(["magick", ...args, path]);
    if (magick.exitCode !== 0) throw new Error(`magick failed: ${magick.stderr.toString()}`);
    sources.set(name, await Bun.file(path).bytes());
}

beforeAll(async () => {
    if (!runDbTests) return;
    env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8"];
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = decodeURIComponent(new URL(request.url).pathname);
            const file = path.startsWith("/source/") ? sources.get(path.slice("/source/".length)) : undefined;
            if (file) return new Response(file);
            const object = path.startsWith("/s3/") ? objects.get(path.slice("/s3/".length)) : undefined;
            return object ? new Response(object) : new Response("not found", { status: 404 });
        },
    });

    workDir = await mkdtemp(join(tmpdir(), "post-cover-"));
    await image("wide.png", ["-size", "2000x1000", "xc:gray"]);
    await image("small.png", ["-size", "300x200", "xc:gray"]);
    await image("square.png", ["-size", "500x500", "xc:gray"]);

    spies.push(
        spyOn(s3, "write").mockImplementation(async (key, data) => {
            objects.set(key, await new Response(data).bytes());
        }),
        spyOn(s3, "getPresignedUrl").mockImplementation(async (key) => `${base()}/s3/${key}`),
        spyOn(s3, "read").mockImplementation(async (key, { range }) => {
            const object = objects.get(key) ?? new Uint8Array();
            return range ? object.slice(range.start, range.end + 1) : object;
        }),
    );
});

afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
    server?.stop(true);
    if (workDir) await rm(workDir, { recursive: true, force: true });
});

const ownerId = crypto.randomUUID();
let libraryIds: string[] = [];
let existingFileIds: string[] = [];

beforeAll(async () => {
    if (!runDbTests) return;
    existingFileIds = (await db.select({ id: DbFile.id }).from(DbFile)).map((file) => file.id);
});

afterEach(async () => {
    if (!runDbTests || libraryIds.length === 0) return;
    const covers = db.select({ id: PostCover.id }).from(PostCover).where(inArray(PostCover.library_id, libraryIds));
    await db.delete(PostCoverPreview).where(inArray(PostCoverPreview.post_cover_id, covers));
    await db.delete(PostCover).where(inArray(PostCover.library_id, libraryIds));
    const images = db.select({ id: InlineImage.id }).from(InlineImage).where(inArray(InlineImage.library_id, libraryIds));
    await db.delete(InlineImagePreview).where(inArray(InlineImagePreview.inline_image_id, images));
    await db.delete(InlineImage).where(inArray(InlineImage.library_id, libraryIds));
    const media = db.select({ id: Media.id }).from(Media).where(inArray(Media.library_id, libraryIds));
    await db.delete(MediaPreview).where(inArray(MediaPreview.media_id, media));
    await db.delete(MediaOriginal).where(inArray(MediaOriginal.media_id, media));
    await db.delete(Media).where(inArray(Media.library_id, libraryIds));
    await db.delete(PostRef).where(inArray(PostRef.library_id, libraryIds));
    await db.delete(Post).where(inArray(Post.library_id, libraryIds));
    await db.delete(Author).where(inArray(Author.library_id, libraryIds));
    await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
    await db.delete(Library).where(inArray(Library.id, libraryIds));
    await db.delete(DbFile).where(existingFileIds.length > 0 ? notInArray(DbFile.id, existingFileIds) : undefined);
    libraryIds = [];
});

async function newLibrary() {
    const [library] = await db.insert(Library).values({ name: "cover", description: "", owner_id: ownerId }).returning({ id: Library.id });
    libraryIds.push(library!.id);
    return library!.id;
}

/** Imports a Zhihu column article; `fields` adds or overrides what the client sends, such as its `cover`. */
function importArticle(libraryId: string, fields: Record<string, unknown> = {}) {
    const item = v.parse(PostItemSchema, {
        title: "A column",
        external_id: "article:1",
        platform: "ZHIHU",
        kind: "ARTICLE",
        format: "MARKDOWN",
        description: "Text.",
        author: { name: "a" },
        media: [],
        ...fields,
    });
    return db.transaction((tx) => saveIngestMetadata(item, libraryId, tx));
}

const cover = (eid: string, file: string) => ({ external_id: eid, url: sourceUrl(file) });

const idleHandler: SubjectPipelineHandler = {
    reconcile: async () => ({ kind: "done" }),
    recordFailure: async () => undefined,
    scanPage: async () => ({ subjectIds: [], nextCursor: null }),
    countFailures: async () => new Map(),
    listFailures: async () => [],
};

/** The real download and preview; the other pipelines stay idle. */
const realHandlers = () =>
    ({
        ...(Object.fromEntries(PIPELINE_NAMES.map((pipeline) => [pipeline, idleHandler as PipelineHandler])) as PipelineHandlers),
        download: downloadPipeline,
        preview: previewPipeline,
    }) satisfies PipelineHandlers;

/** Runs the queue of the test libraries until it is empty, which includes everything the runs queued after them. */
async function runUntilIdle() {
    const worker = new QueueWorker(realHandlers(), { concurrency: 8, pollIntervalMs: 50, patrolIntervalMs: 0 });
    worker.start();
    try {
        const deadline = Date.now() + 30_000;
        while ((await db.$count(JobQueue, inArray(JobQueue.library_id, libraryIds))) > 0) {
            if (Date.now() > deadline) throw new Error("The queue did not drain");
            await Bun.sleep(50);
        }
    } finally {
        await worker.drain();
    }
}

const coversOf = (postId: string) => db.select().from(PostCover).where(eq(PostCover.post_id, postId));
const coverOf = async (postId: string) => (await coversOf(postId))[0];
const previewsOf = (coverId: string) =>
    db.select().from(PostCoverPreview).where(eq(PostCoverPreview.post_cover_id, coverId)).orderBy(asc(PostCoverPreview.size));
const fileStatus = async (id: string) => (await db.select({ status: DbFile.status }).from(DbFile).where(eq(DbFile.id, id)))[0]?.status;
const postSyncStatus = async (postId: string) =>
    (await db.select({ status: Post.sync_status }).from(Post).where(eq(Post.id, postId)))[0]!.status;
const queuedFor = async (subjectIds: string[]) =>
    (await db.select({ pipeline: JobQueue.pipeline }).from(JobQueue).where(inArray(JobQueue.subject_id, subjectIds))).map(
        (row) => row.pipeline,
    );
const summaryOf = async (postId: string) => (await loadPostSummaries(ownerId, [postId]))[0]!;
const statusOf = async (libraryId: string, pipeline: "download" | "preview") =>
    (await pipelineStatus([libraryId])).get(libraryId)!.find((status) => status.pipeline === pipeline)!;

/** The files a cover row and its previews hold. */
async function coverFiles(coverId: string) {
    const [row] = await db.select({ fileId: PostCover.file_id }).from(PostCover).where(eq(PostCover.id, coverId));
    const previews = await previewsOf(coverId);
    return [row!.fileId!, ...previews.map((preview) => preview.file_id!)];
}

describe.skipIf(!runDbTests)("post covers (DB)", () => {
    test("an imported column's cover downloads and renders the media sizes with the media recipe; the Board summary carries it and the detail shows it", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, { cover: cover("v2-wide", "wide.png") });
        const pending = (await coverOf(postId))!;
        expect(pending).toMatchObject({
            library_id: libraryId,
            eid: "v2-wide",
            status: SyncStatus.PENDING,
            source_urls: [sourceUrl("wide.png")],
        });
        expect(await queuedFor([pending.id])).toEqual(["download:post_cover"]);
        // The cover counts in the post's sync status.
        expect(await postSyncStatus(postId)).toBe(SyncStatus.PENDING);
        expect((await summaryOf(postId)).cover).toEqual({
            status: SyncStatus.PENDING,
            width: null,
            height: null,
            previews: { small: null, medium: null, large: null },
        });
        expect(await loadCoverOriginalUrl(postId)).toBeNull();

        await runUntilIdle();

        const done = (await coverOf(postId))!;
        expect(done).toMatchObject({ status: SyncStatus.COMPLETED, width: 2000, height: 1000 });
        expect(await postSyncStatus(postId)).toBe(SyncStatus.COMPLETED);
        const previews = await previewsOf(done.id);
        expect(previews.map((row) => [row.size, row.width, row.height, row.recipe_version, row.source_file_id, row.last_error])).toEqual([
            [PreviewSize.SMALL, 360, 180, MEDIA_RECIPE_VERSION, done.file_id, null],
            [PreviewSize.MEDIUM, 720, 360, MEDIA_RECIPE_VERSION, done.file_id, null],
            [PreviewSize.LARGE, 1440, 720, MEDIA_RECIPE_VERSION, done.file_id, null],
        ]);

        // The Board card shows the cover: the summary carries its three previews, and a post without media is still TEXT.
        const summary = await summaryOf(postId);
        expect(summary.type).toBe("TEXT");
        expect(summary.media).toEqual([]);
        expect(summary.cover).toMatchObject({ status: SyncStatus.COMPLETED, width: 2000, height: 1000 });
        const coverPreviews = summary.cover!.previews;
        expect([coverPreviews.small?.width, coverPreviews.medium?.width, coverPreviews.large?.width]).toEqual([360, 720, 1440]);
        expect(summary.quote_cover).toBeNull();

        // The original is in no response; a reader asks for it on its own.
        expect(await loadCoverOriginalUrl(postId)).toEqual(expect.any(String));

        // Rendered with the media recipe: up to date, so a scan finds nothing.
        expect((await previewPipeline.scanPage(libraryId, null, 100, { subjectKind: "post_cover", space: null })).subjectIds).toEqual([]);
    }, 90_000);

    test("an old client that sends no cover leaves the cover as it is, and a post never given one has none", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, { cover: cover("v2-wide", "wide.png") });
        await runUntilIdle();
        const before = (await coverOf(postId))!;

        await importArticle(libraryId, { title: "Renamed" });
        expect(await coversOf(postId)).toEqual([before]);
        expect(await queuedFor([before.id])).toEqual([]);

        const { postId: plain } = await importArticle(libraryId, { external_id: "article:2" });
        expect(await coversOf(plain)).toEqual([]);
        expect((await summaryOf(plain)).cover).toBeNull();
        expect(await loadCoverOriginalUrl(plain)).toBeUndefined();
        expect(await postSyncStatus(plain)).toBe(SyncStatus.COMPLETED);
    }, 60_000);

    test("the same external_id only refreshes the address, keeping a downloaded file; another one replaces the cover and its files go", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, { cover: cover("v2-wide", "wide.png") });
        await runUntilIdle();
        const first = (await coverOf(postId))!;
        const firstFiles = await coverFiles(first.id);

        // Same image at a new address: nothing is downloaded again.
        await importArticle(libraryId, { cover: cover("v2-wide", "small.png") });
        expect(await coverOf(postId)).toMatchObject({
            id: first.id,
            file_id: first.file_id,
            status: SyncStatus.COMPLETED,
            source_urls: [sourceUrl("small.png")],
        });
        expect(await queuedFor([first.id])).toEqual([]);

        // Another image: a new row replaces the old one, whose previews go with it and whose files are left to the purge.
        await importArticle(libraryId, { cover: cover("v2-square", "square.png") });
        const second = (await coverOf(postId))!;
        expect(second).toMatchObject({ eid: "v2-square", status: SyncStatus.PENDING });
        expect(second.id).not.toBe(first.id);
        expect(await coversOf(postId)).toHaveLength(1);
        expect(await previewsOf(first.id)).toEqual([]);
        expect(await Promise.all(firstFiles.map(fileStatus))).toEqual(firstFiles.map(() => FileStatus.DELETED));
        expect(await queuedFor([second.id])).toEqual(["download:post_cover"]);

        // A run still queued for the replaced row finds it gone and writes nothing.
        expect(await downloadPipeline.reconcile({ subjectKind: "post_cover", subjectId: first.id } as never)).toMatchObject({
            kind: "done",
        });

        await runUntilIdle();
        expect(await coverOf(postId)).toMatchObject({ id: second.id, status: SyncStatus.COMPLETED, width: 500, height: 500 });
        expect((await previewsOf(second.id)).map((row) => row.width)).toEqual([360, 500, 500]);
    }, 90_000);

    test("null removes the cover with its previews and files; a partial import only fills a missing cover and ignores null", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, { cover: cover("v2-wide", "wide.png") });
        await runUntilIdle();
        const first = (await coverOf(postId))!;
        const files = await coverFiles(first.id);

        // A partial import neither removes nor replaces the cover the post has.
        await importArticle(libraryId, { partial: true, cover: null });
        await importArticle(libraryId, { partial: true, cover: cover("v2-square", "square.png") });
        expect(await coversOf(postId)).toEqual([first]);

        await importArticle(libraryId, { cover: null });
        expect(await coversOf(postId)).toEqual([]);
        expect(await previewsOf(first.id)).toEqual([]);
        expect(await Promise.all(files.map(fileStatus))).toEqual(files.map(() => FileStatus.DELETED));
        expect((await summaryOf(postId)).cover).toBeNull();

        // A post without a cover takes one from a partial import.
        await importArticle(libraryId, { partial: true, cover: cover("v2-square", "square.png") });
        expect(await coverOf(postId)).toMatchObject({ eid: "v2-square", status: SyncStatus.PENDING });
    }, 90_000);

    test("a cover and an inline image with the same eid are two rows downloaded on their own; dropping the inline image leaves the cover", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, {
            description: "Intro.\n\n![Title image](inline:v2-same)",
            inline_images: [{ external_id: "v2-same", url: sourceUrl("small.png") }],
            cover: cover("v2-same", "wide.png"),
        });
        await runUntilIdle();
        const coverRow = (await coverOf(postId))!;
        const [inline] = await db.select().from(InlineImage).where(eq(InlineImage.post_id, postId));
        expect(coverRow).toMatchObject({ eid: "v2-same", status: SyncStatus.COMPLETED, width: 2000, height: 1000 });
        expect(inline).toMatchObject({ eid: "v2-same", status: SyncStatus.COMPLETED, width: 300, height: 200 });
        expect(inline!.file_id).not.toBe(coverRow.file_id);

        // The user removes the image from the text: the inline image goes, the cover stays with its files.
        await PostService.updateInfo(postId, { description: "Intro." });
        expect(await db.select().from(InlineImage).where(eq(InlineImage.post_id, postId))).toEqual([]);
        expect(await coversOf(postId)).toEqual([coverRow]);
        expect(await fileStatus(coverRow.file_id!)).toBe(FileStatus.ACTIVE);
        expect((await previewsOf(coverRow.id)).map((row) => row.size)).toEqual([PreviewSize.SMALL, PreviewSize.MEDIUM, PreviewSize.LARGE]);
    }, 90_000);

    test("the cover goes before the post's own media, and a quoted post's media stands in only for a post with neither", async () => {
        const libraryId = await newLibrary();
        const media = (eid: string) => ({
            external_id: eid,
            type: "IMAGE",
            originals: [{ url: sourceUrl("square.png"), source_key: "image", kind: "IMAGE" }],
        });
        const { mediaIds } = await importArticle(libraryId, { external_id: "quoted", media: [media("q1")] });
        // The quoted post's media as the preview pipeline would have rendered it.
        const [file] = await db
            .insert(DbFile)
            .values({ path: `tests/${crypto.randomUUID()}.avif`, bucket: "test", mime_type: "image/avif", status: FileStatus.ACTIVE })
            .returning({ id: DbFile.id });
        await db.insert(MediaPreview).values({
            media_id: mediaIds[0]!,
            size: PreviewSize.SMALL,
            source_file_id: file!.id,
            recipe_version: MEDIA_RECIPE_VERSION,
            file_id: file!.id,
            width: 360,
            height: 360,
        });
        const quote = [{ kind: "QUOTE", platform: "ZHIHU", external_id: "quoted" }];

        const { postId: coverAndMedia } = await importArticle(libraryId, {
            external_id: "a",
            media: [media("a1")],
            refs: quote,
            cover: cover("v2-a", "wide.png"),
        });
        const { postId: coverOnly } = await importArticle(libraryId, { external_id: "b", refs: quote, cover: cover("v2-b", "wide.png") });
        const { postId: mediaOnly } = await importArticle(libraryId, { external_id: "c", media: [media("c1")], refs: quote });
        const { postId: quoteOnly } = await importArticle(libraryId, { external_id: "d", refs: quote });

        const summaries = new Map(
            (await loadPostSummaries(ownerId, [coverAndMedia, coverOnly, mediaOnly, quoteOnly])).map((s) => [s.id, s]),
        );
        const shape = (id: string) => {
            const summary = summaries.get(id)!;
            return { cover: summary.cover !== null, media: summary.media.length, quote_cover: summary.quote_cover !== null };
        };
        expect(shape(coverAndMedia)).toEqual({ cover: true, media: 1, quote_cover: false });
        expect(shape(coverOnly)).toEqual({ cover: true, media: 0, quote_cover: false });
        expect(shape(mediaOnly)).toEqual({ cover: false, media: 1, quote_cover: false });
        expect(shape(quoteOnly)).toEqual({ cover: false, media: 0, quote_cover: true });
    }, 60_000);

    test("the trash keeps a cover and runs none of its work, restoring queues it again, and deleting the post for good deletes its rows and files", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, { cover: cover("v2-wide", "wide.png") });
        const pending = (await coverOf(postId))!;

        // In the trash a waiting cover is neither downloaded nor found by a scan.
        await trashPost(postId);
        await runUntilIdle();
        expect(await coversOf(postId)).toEqual([pending]);
        expect((await downloadPipeline.scanPage(libraryId, null, 100, { subjectKind: "post_cover", space: null })).subjectIds).toEqual([]);

        // Restored, its download is queued again, and its previews are checked against their source.
        await restorePost(postId);
        expect((await queuedFor([pending.id])).toSorted()).toEqual(["download:post_cover", "preview:post_cover"]);
        await runUntilIdle();
        const row = (await coverOf(postId))!;
        expect(row.status).toBe(SyncStatus.COMPLETED);
        const files = await coverFiles(row.id);
        expect(files).toHaveLength(4);

        await trashPost(postId);
        expect(await coversOf(postId)).toEqual([row]);
        expect(await previewsOf(row.id)).toHaveLength(3);

        await deletePost(postId);
        expect(await coversOf(postId)).toEqual([]);
        expect(await previewsOf(row.id)).toEqual([]);
        // The original and the three previews are left to the purge.
        expect(await Promise.all(files.map(fileStatus))).toEqual(files.map(() => FileStatus.DELETED));
    }, 90_000);

    test("a failed cover fails the post, is named on the jobs page by its post and retried there; a sync retry counts it", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importArticle(libraryId, { cover: cover("v2-gone", "gone.png") });
        await runUntilIdle();
        const row = (await coverOf(postId))!;
        expect(row).toMatchObject({ status: SyncStatus.FAILED, error_kind: SourceErrorKind.SOURCE_UNAVAILABLE });
        expect(await postSyncStatus(postId)).toBe(SyncStatus.FAILED);
        expect((await loadPostErrorKinds(db, [postId])).get(postId)).toBe(SourceErrorKind.SOURCE_UNAVAILABLE);
        expect((await summaryOf(postId)).error_kind).toBe(SourceErrorKind.SOURCE_UNAVAILABLE);

        expect(await statusOf(libraryId, "download")).toMatchObject({ queued: 0, failed: 1 });
        const failures = await downloadPipeline.listFailures(libraryId);
        expect(
            failures.map(({ subjectKind, subjectId, post, kind, inlineImage, media }) => ({
                subjectKind,
                subjectId,
                post,
                kind,
                inlineImage,
                media,
            })),
        ).toEqual([
            {
                subjectKind: "post_cover",
                subjectId: row.id,
                post: { id: postId, url: null, title: "A column" },
                kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                inlineImage: undefined,
                media: undefined,
            },
        ]);

        expect(await retryFailures(libraryId, "download", { subjects: [{ subjectKind: "post_cover", subjectId: row.id }] })).toBe(1);
        expect(await queuedFor([row.id])).toEqual(["download:post_cover"]);
        await runUntilIdle();
        expect((await coverOf(postId))!.status).toBe(SyncStatus.FAILED);

        // A sync retry counts the cover it queues again: here one that failed on the network.
        await db
            .update(PostCover)
            .set({ error_kind: SourceErrorKind.NETWORK, error_source_urls: sql`source_urls` })
            .where(eq(PostCover.id, row.id));
        expect(await retrySync({ post_ids: [postId] }, { ownerId })).toEqual({ retriedCount: 1 });
        expect(await queuedFor([row.id])).toEqual(["download:post_cover"]);

        // A new address fixes it.
        await importArticle(libraryId, { cover: cover("v2-gone", "small.png") });
        await runUntilIdle();
        expect(await coverOf(postId)).toMatchObject({ id: row.id, status: SyncStatus.COMPLETED, error_kind: null });
        expect(await postSyncStatus(postId)).toBe(SyncStatus.COMPLETED);
        expect(await downloadPipeline.listFailures(libraryId)).toEqual([]);
    }, 90_000);
});
