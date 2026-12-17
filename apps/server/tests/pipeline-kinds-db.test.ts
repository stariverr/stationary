import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import {
    AssetOrigin,
    AvFile,
    AvStream,
    File as DbFile,
    JobQueue,
    Library,
    Media,
    MediaCaption,
    MediaCover,
    MediaOriginal,
    MediaType,
    Post,
    SourceErrorKind,
    SyncStatus,
    type OriginalKind,
} from "@/db/schema";
import { reportSources, type DownloadKindName } from "@/features/ingest/download-kinds";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { moveLibraryItems } from "@/features/library/move-items";
import { refreshMediaSyncStatus } from "@/features/media/composition";
import { restorePost, trashPost } from "@/features/post/lifecycle";
import { retrySync } from "@/features/sync/retry-sync";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { Aspect, PIPELINE_NAMES, queueName } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { pipelineStatus } from "@/infra/queue/status";
import { enqueue } from "@/infra/queue/store";
import type { PipelineHandler, PipelineHandlers, SubjectPipelineHandler } from "@/infra/queue/types";
import { QueueWorker } from "@/infra/queue/worker";

/**
 * The pipelines by object kind end to end (docs/job_queue.md "Subject kinds"): what one media's files trigger
 * downstream, and where each kind's queue rows and failures go when their owners move, leave the trash or retry. Real
 * downloads run against a local HTTP server that also stands in for S3, so ffprobe reads real files; the pipelines
 * after download are counted, not run. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
const runDbTests = process.env.RUN_DB_TESTS === "1";

const SRT = "1\n00:00:00,000 --> 00:00:00,900\nHello\n";
const sources = new Map<string, Uint8Array>();
const objects = new Map<string, Uint8Array>();
let server: ReturnType<typeof Bun.serve> | undefined;
let workDir = "";
const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;
const spies: { mockRestore(): void }[] = [];

const base = () => `http://127.0.0.1:${server!.port}`;

/** Makes a small real file with ffmpeg and serves it at /source/<name>. */
async function source(name: string, args: string[]) {
    const path = join(workDir, name);
    const ffmpeg = Bun.spawnSync(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args, path]);
    if (ffmpeg.exitCode !== 0) throw new Error(`ffmpeg failed: ${ffmpeg.stderr.toString()}`);
    sources.set(name, await Bun.file(path).bytes());
}

beforeAll(async () => {
    if (!runDbTests) return;
    env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8"];
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = decodeURIComponent(new URL(request.url).pathname);
            if (path === "/source/caption.srt") return new Response(SRT, { headers: { "Content-Type": "application/x-subrip" } });
            if (path === "/source/cover.jpg") return new Response("cover bytes");
            const file = path.startsWith("/source/") ? sources.get(path.slice("/source/".length)) : undefined;
            if (file) return new Response(file);
            const object = path.startsWith("/s3/") ? objects.get(path.slice("/s3/".length)) : undefined;
            return object ? new Response(object) : new Response("not found", { status: 404 });
        },
    });

    workDir = await mkdtemp(join(tmpdir(), "pipeline-kinds-"));
    await source("image.png", ["-f", "lavfi", "-i", "color=c=red:s=32x32", "-frames:v", "1"]);
    await source("video.mp4", ["-f", "lavfi", "-i", "testsrc=duration=1:size=64x64:rate=10", "-c:v", "libx264", "-pix_fmt", "yuv420p"]);

    spies.push(
        spyOn(s3, "write").mockImplementation(async (key, data) => {
            objects.set(key, await new Response(data).bytes());
        }),
        spyOn(s3, "getPresignedUrl").mockImplementation(async (key) => `${base()}/s3/${key}`),
        // Probing reads an image, and the boxes of an MP4, straight from S3.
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
const newFiles = () => (existingFileIds.length > 0 ? notInArray(DbFile.id, existingFileIds) : undefined);

beforeAll(async () => {
    if (!runDbTests) return;
    existingFileIds = (await db.select({ id: DbFile.id }).from(DbFile)).map((file) => file.id);
});

afterEach(async () => {
    if (!runDbTests) return;
    const media = db.select({ id: Media.id }).from(Media).where(inArray(Media.library_id, libraryIds));
    const originals = await db.delete(MediaOriginal).where(inArray(MediaOriginal.media_id, media)).returning();
    const fileIds = originals.flatMap((original) => (original.file_id ? [original.file_id] : []));
    if (fileIds.length > 0) {
        const avFiles = await db.delete(AvFile).where(inArray(AvFile.file_id, fileIds)).returning({ id: AvFile.id });
        if (avFiles.length > 0)
            await db.delete(AvStream).where(
                inArray(
                    AvStream.av_file_id,
                    avFiles.map((file) => file.id),
                ),
            );
    }
    await db.delete(MediaCaption).where(inArray(MediaCaption.media_id, media));
    await db.delete(MediaCover).where(inArray(MediaCover.media_id, media));
    await db.delete(Media).where(inArray(Media.library_id, libraryIds));
    await db.delete(Post).where(inArray(Post.library_id, libraryIds));
    await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
    await db.delete(Library).where(inArray(Library.id, libraryIds));
    await db.delete(DbFile).where(newFiles());
    libraryIds = [];
});

async function newLibrary() {
    const [library] = await db.insert(Library).values({ name: "kinds", description: "", owner_id: ownerId }).returning({ id: Library.id });
    libraryIds.push(library!.id);
    return library!.id;
}

/** A post of the library with one media of `type`, whose imported files are added with the helpers below. */
async function postWithMedia(libraryId: string, type: MediaType) {
    const [post] = await db
        .insert(Post)
        .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: 1, library_id: libraryId })
        .returning({ id: Post.id });
    const [media] = await db
        .insert(Media)
        .values({ eid: crypto.randomUUID(), post_id: post!.id, library_id: libraryId, sort_order: 0, title: "", description: "", type })
        .returning({ id: Media.id });
    return { postId: post!.id, mediaId: media!.id };
}

const addOriginal = async (mediaId: string, file: string, kind: OriginalKind) =>
    (
        await db
            .insert(MediaOriginal)
            .values({
                media_id: mediaId,
                source_urls: [`${base()}/source/${file}`],
                source_key: file,
                declared_kind: kind,
                status: SyncStatus.PENDING,
            })
            .returning({ id: MediaOriginal.id })
    )[0]!.id;

const addCover = async (mediaId: string) =>
    (
        await db
            .insert(MediaCover)
            .values({ media_id: mediaId, source_urls: [`${base()}/source/cover.jpg`], source_key: "cover", status: SyncStatus.PENDING })
            .returning({ id: MediaCover.id })
    )[0]!.id;

const addCaption = async (mediaId: string) =>
    (
        await db
            .insert(MediaCaption)
            .values({
                media_id: mediaId,
                origin: AssetOrigin.FILE,
                source_urls: [`${base()}/source/caption.srt`],
                source_key: "caption",
                status: SyncStatus.PENDING,
            })
            .returning({ id: MediaCaption.id })
    )[0]!.id;

/** Queues the download of one file, as reporting its `.source` would. */
const queueDownload = (libraryId: string, subjectKind: DownloadKindName, subjectId: string) =>
    enqueue(db, [{ pipeline: queueName("download", { subjectKind }), subjectId, libraryId, priority: Priority.CHANGE }]);

const idleHandler: SubjectPipelineHandler = {
    reconcile: async () => ({ kind: "done" }),
    recordFailure: async () => undefined,
    scanPage: async () => ({ subjectIds: [], nextCursor: null }),
    countFailures: async () => new Map(),
    listFailures: async () => [],
};

/**
 * The real download, and the pipelines after it counted: a preview run renders nothing and reports `media.preview`, as
 * a rendered preview does, so AI describe queues behind it; describe runs are counted.
 */
function countingHandlers() {
    const previews: string[] = [];
    const describes: string[] = [];
    const handlers = {
        ...(Object.fromEntries(PIPELINE_NAMES.map((pipeline) => [pipeline, idleHandler as PipelineHandler])) as PipelineHandlers),
        download: downloadPipeline,
        preview: {
            ...idleHandler,
            async reconcile(ctx) {
                previews.push(ctx.subjectId);
                return { kind: "done", changed: Aspect.MEDIA_PREVIEW };
            },
        },
        "ai.describe": {
            ...idleHandler,
            async reconcile(ctx) {
                describes.push(ctx.subjectId);
                return { kind: "done" };
            },
        },
    } satisfies PipelineHandlers;
    return { handlers, previews, describes };
}

/** Runs the queue of the test libraries until it is empty, which includes everything the runs queued after them. */
async function runUntilIdle(handlers: PipelineHandlers) {
    const worker = new QueueWorker(handlers, { concurrency: 2, pollIntervalMs: 50, patrolIntervalMs: 0 });
    worker.start();
    try {
        const deadline = Date.now() + 20_000;
        while ((await db.$count(JobQueue, inArray(JobQueue.library_id, libraryIds))) > 0) {
            if (Date.now() > deadline) {
                const left = await db.select().from(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
                throw new Error(`The queue did not drain: ${JSON.stringify(left.map((row) => [row.pipeline, row.attempts, row.dirty]))}`);
            }
            await Bun.sleep(50);
        }
    } finally {
        await worker.drain();
    }
}

const statusOf = async (libraryId: string, pipeline: "download" | "preview") =>
    (await pipelineStatus([libraryId])).get(libraryId)!.find((status) => status.pipeline === pipeline)!;

const queuedRows = (subjectIds: string[]) =>
    db
        .select({ pipeline: JobQueue.pipeline, subjectId: JobQueue.subject_id, libraryId: JobQueue.library_id })
        .from(JobQueue)
        .where(inArray(JobQueue.subject_id, subjectIds))
        .orderBy(JobQueue.pipeline);

describe.skipIf(!runDbTests)("pipelines by object kind (DB)", () => {
    test.each([
        { name: "a Live Photo", type: MediaType.LIVE_PHOTO, files: ["image", "video"] as const },
        { name: "a video with an imported cover", type: MediaType.VIDEO, files: ["video", "cover"] as const },
    ])(
        "$name renders one preview and is described once, after its last file lands",
        async ({ type, files }) => {
            const libraryId = await newLibrary();
            const { mediaId } = await postWithMedia(libraryId, type);
            const add = {
                image: async () => ({ kind: "media_original" as const, id: await addOriginal(mediaId, "image.png", "IMAGE") }),
                video: async () => ({ kind: "media_original" as const, id: await addOriginal(mediaId, "video.mp4", "VIDEO") }),
                cover: async () => ({ kind: "media_cover" as const, id: await addCover(mediaId) }),
            };
            const first = await add[files[0]]();
            const second = await add[files[1]]();
            const { handlers, previews, describes } = countingHandlers();

            // The first file lands while the second still waits: nothing about the whole media has changed yet.
            await queueDownload(libraryId, first.kind, first.id);
            await runUntilIdle(handlers);
            expect(previews).toEqual([]);
            expect(describes).toEqual([]);

            await queueDownload(libraryId, second.kind, second.id);
            await runUntilIdle(handlers);
            expect(previews).toEqual([mediaId]);
            expect(describes).toEqual([mediaId]);
            const [media] = await db.select().from(Media).where(eq(Media.id, mediaId));
            expect(media!.sync_status).toBe(SyncStatus.COMPLETED);
        },
        60_000,
    );

    test("a caption landing triggers no preview", async () => {
        const libraryId = await newLibrary();
        const { mediaId } = await postWithMedia(libraryId, MediaType.VIDEO);
        const originalId = await addOriginal(mediaId, "video.mp4", "VIDEO");
        const captionId = await addCaption(mediaId);
        const { handlers, previews, describes } = countingHandlers();

        await queueDownload(libraryId, "media_original", originalId);
        await runUntilIdle(handlers);
        // The video is in, but the media still waits for its caption, which is not part of what a preview is made from.
        expect(previews).toEqual([mediaId]);

        await queueDownload(libraryId, "media_caption", captionId);
        await runUntilIdle(handlers);
        const [caption] = await db.select().from(MediaCaption).where(eq(MediaCaption.id, captionId));
        expect(caption!.status).toBe(SyncStatus.COMPLETED);
        expect(previews).toEqual([mediaId]);
        expect(describes).toEqual([mediaId]);
    }, 60_000);

    test("each kind's queue rows and failures follow a move, the trash and a sync retry, and so do the jobs page counts", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const { postId, mediaId } = await postWithMedia(a, MediaType.VIDEO);
        const originalId = await addOriginal(mediaId, "video.mp4", "VIDEO");
        const captionId = await addCaption(mediaId);
        const coverId = await addCover(mediaId);
        const fail = (table: typeof MediaOriginal | typeof MediaCaption, id: string, kind: SourceErrorKind) =>
            db
                .update(table)
                .set({ status: SyncStatus.FAILED, last_error: `${kind} error`, error_kind: kind, error_source_urls: sql`source_urls` })
                .where(eq(table.id, id));
        // The original failed for a reason a retry may get past, the caption for one it may not; the cover still waits.
        await fail(MediaOriginal, originalId, SourceErrorKind.NETWORK);
        await fail(MediaCaption, captionId, SourceErrorKind.SOURCE_UNAVAILABLE);
        await db.transaction(async (tx) => {
            await refreshMediaSyncStatus(tx, [mediaId]);
            await reportSources(tx, { mediaIds: [mediaId] }, Priority.CHANGE);
        });
        const files = [originalId, captionId, coverId];
        expect(await queuedRows(files)).toEqual([{ pipeline: "download:media_cover", subjectId: coverId, libraryId: a }]);
        expect(await statusOf(a, "download")).toMatchObject({ queued: 1, failed: 2 });

        // Moved: the queued cover runs in the new library, and both failures are listed and counted there.
        await moveLibraryItems({ target_library_id: b, post_ids: [postId], media_ids: [] }, { ownerId });
        expect(await queuedRows(files)).toEqual([{ pipeline: "download:media_cover", subjectId: coverId, libraryId: b }]);
        expect(await statusOf(a, "download")).toMatchObject({ queued: 0, failed: 0 });
        expect(await statusOf(b, "download")).toMatchObject({ queued: 1, failed: 2 });
        expect(await downloadPipeline.listFailures(a)).toEqual([]);
        expect(
            (await downloadPipeline.listFailures(b)).map(({ subjectKind, subjectId, media }) => ({
                subjectKind,
                subjectId,
                media: media?.id,
            })),
        ).toEqual(
            expect.arrayContaining([
                { subjectKind: "media_original", subjectId: originalId, media: mediaId },
                { subjectKind: "media_caption", subjectId: captionId, media: mediaId },
            ]),
        );

        // In the trash: the cover's run ends without work, and the failures are neither counted nor listed.
        await trashPost(postId);
        const { handlers } = countingHandlers();
        await runUntilIdle(handlers);
        const [cover] = await db.select().from(MediaCover).where(eq(MediaCover.id, coverId));
        expect(cover!.status).toBe(SyncStatus.PENDING);
        expect(await statusOf(b, "download")).toMatchObject({ queued: 0, failed: 0 });
        expect(await downloadPipeline.listFailures(b)).toEqual([]);

        // Restored: the cover is queued again where the media now is, and the failures are back.
        await restorePost(postId);
        expect((await queuedRows(files)).filter((row) => row.pipeline.startsWith("download:"))).toEqual([
            { pipeline: "download:media_cover", subjectId: coverId, libraryId: b },
        ]);
        expect(await statusOf(b, "download")).toMatchObject({ queued: 1, failed: 2 });
        expect(await statusOf(a, "download")).toMatchObject({ queued: 0, failed: 0 });

        // Retrying sync queues the original in that library too; the caption the platform no longer serves stays failed.
        expect(await retrySync({ media_ids: [mediaId] }, { ownerId })).toEqual({ retriedCount: 1 });
        expect((await queuedRows(files)).filter((row) => row.pipeline.startsWith("download:"))).toEqual([
            { pipeline: "download:media_cover", subjectId: coverId, libraryId: b },
            { pipeline: "download:media_original", subjectId: originalId, libraryId: b },
        ]);
        expect(await statusOf(b, "download")).toMatchObject({ queued: 2, failed: 1 });
        expect(await statusOf(a, "download")).toMatchObject({ queued: 0, failed: 0 });
        const [original] = await db
            .select()
            .from(MediaOriginal)
            .where(and(eq(MediaOriginal.id, originalId)));
        expect(original).toMatchObject({ status: SyncStatus.PENDING, error_kind: null });
    }, 60_000);
});
