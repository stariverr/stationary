import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray, notInArray, sql } from "drizzle-orm";
import {
    AvFile,
    AvStream,
    File as DbFile,
    JobQueue,
    Library,
    Media,
    MediaCover,
    MediaOriginal,
    MediaType,
    Post,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import { DOWNLOAD_KINDS, type DownloadKindName } from "@/features/ingest/download-kinds";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { OwnersMovedError, refreshMediaSyncStatus } from "@/features/media/composition";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { Aspect, PIPELINE_NAMES } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { retryFailures } from "@/infra/queue/status";
import { enqueue } from "@/infra/queue/store";
import type { Change, PipelineHandler, PipelineHandlers, SubjectPipelineHandler } from "@/infra/queue/types";
import { QueueWorker } from "@/infra/queue/worker";

const idleHandler: SubjectPipelineHandler = {
    reconcile: async () => ({ kind: "done" }),
    recordFailure: async () => undefined,
    scanPage: async () => ({ subjectIds: [], nextCursor: null }),
    countFailures: async () => new Map(),
    listFailures: async () => [],
};
const everyPipeline = (handler: PipelineHandler) =>
    Object.fromEntries(PIPELINE_NAMES.map((pipeline) => [pipeline, handler])) as PipelineHandlers;

/**
 * The owners of a download (docs/job_queue.md "Owners and sync status"): each file of a media downloads in a run of its
 * own, and the writes of one media's files are serialized on the media row. A local HTTP server stands in for the
 * download source and S3, so ffprobe reads a real file. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable
 * instance.
 */
const runDbTests = process.env.RUN_DB_TESTS === "1";

const objects = new Map<string, Uint8Array>();
let server: ReturnType<typeof Bun.serve> | undefined;
let workDir = "";
let song = new Uint8Array();
const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;
const spies: { mockRestore(): void }[] = [];

const base = () => `http://127.0.0.1:${server!.port}`;

beforeAll(async () => {
    if (!runDbTests) return;
    env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8"];
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = decodeURIComponent(new URL(request.url).pathname);
            if (path === "/source/song.flac") return new Response(song);
            if (path === "/source/cover.jpg") return new Response("cover bytes");
            const object = path.startsWith("/s3/") ? objects.get(path.slice("/s3/".length)) : undefined;
            return object ? new Response(object) : new Response("not found", { status: 404 });
        },
    });

    workDir = await mkdtemp(join(tmpdir(), "download-owners-"));
    const songPath = join(workDir, "song.flac");
    const ffmpeg = Bun.spawnSync([
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-c:a",
        "flac",
        songPath,
    ]);
    if (ffmpeg.exitCode !== 0) throw new Error(`ffmpeg failed: ${ffmpeg.stderr.toString()}`);
    song = await Bun.file(songPath).bytes();

    spies.push(
        spyOn(s3, "write").mockImplementation(async (key, data) => {
            objects.set(key, await new Response(data).bytes());
        }),
        spyOn(s3, "getPresignedUrl").mockImplementation(async (key) => `${base()}/s3/${key}`),
    );
});

afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
    server?.stop(true);
    if (workDir) await rm(workDir, { recursive: true, force: true });
});

let libraryId = crypto.randomUUID();
let existingFileIds: string[] = [];
const newFiles = () => (existingFileIds.length > 0 ? notInArray(DbFile.id, existingFileIds) : undefined);

beforeAll(async () => {
    if (!runDbTests) return;
    existingFileIds = (await db.select({ id: DbFile.id }).from(DbFile)).map((file) => file.id);
});

afterEach(async () => {
    if (!runDbTests) return;
    const media = db.select({ id: Media.id }).from(Media).where(eq(Media.library_id, libraryId));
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
    await db.delete(MediaCover).where(inArray(MediaCover.media_id, media));
    await db.delete(Media).where(eq(Media.library_id, libraryId));
    await db.delete(Post).where(eq(Post.library_id, libraryId));
    await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    await db.delete(DbFile).where(newFiles());
    libraryId = crypto.randomUUID();
});

/** A media of the library, outside any post, with the imported files given, all waiting for their download. */
async function importedMedia(type: MediaType, files: { original?: string; cover?: string }) {
    await db.insert(Library).values({ id: libraryId, name: "test", description: "", owner_id: crypto.randomUUID() }).onConflictDoNothing();
    const [media] = await db
        .insert(Media)
        .values({ library_id: libraryId, eid: `owners-${crypto.randomUUID()}`, title: "", description: "", type, sort_order: 0 })
        .returning({ id: Media.id });
    const mediaId = media!.id;
    const [original] = files.original
        ? await db
              .insert(MediaOriginal)
              .values({
                  media_id: mediaId,
                  source_urls: [`${base()}${files.original}`],
                  source_key: "original",
                  declared_kind: "AUDIO",
                  status: SyncStatus.PENDING,
              })
              .returning({ id: MediaOriginal.id })
        : [];
    const [cover] = files.cover
        ? await db
              .insert(MediaCover)
              .values({ media_id: mediaId, source_urls: [`${base()}${files.cover}`], source_key: "cover", status: SyncStatus.PENDING })
              .returning({ id: MediaCover.id })
        : [];
    return { mediaId, originalId: original?.id, coverId: cover?.id };
}

/** Runs the download of one file, collecting what its fence reports. */
function download(subjectKind: DownloadKindName, subjectId: string, reported: Change[]) {
    return downloadPipeline.reconcile({
        subjectKind,
        subjectId,
        libraryId,
        space: null,
        priority: Priority.CHANGE,
        signal: new AbortController().signal,
        fence: async (_tx, changes = []) => void reported.push(...changes),
    });
}

/** Makes `prepare` of `kind` run `after` once it has prepared the file, before the download commits it. */
function afterPrepare(kind: DownloadKindName, after: () => Promise<void>) {
    const target = DOWNLOAD_KINDS[kind];
    const prepare = target.prepare.bind(target);
    const spy = spyOn(target, "prepare").mockImplementation(async (...args) => {
        const prepared = await prepare(...args);
        await after();
        return prepared;
    });
    spies.push(spy);
    return spy;
}

/** Waits until some statement of this database waits for a row lock. */
async function untilLockWait() {
    const deadline = Date.now() + 10_000;
    for (;;) {
        const result = await db.execute<{ waiting: number }>(
            sql`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if ((result.rows[0]?.waiting ?? 0) > 0) return;
        if (Date.now() > deadline) throw new Error("No statement waited for a lock");
        await Bun.sleep(20);
    }
}

describe.skipIf(!runDbTests)("download owners (DB)", () => {
    afterEach(() => {
        for (const spy of spies.splice(2)) spy.mockRestore();
    });

    test("two files of one media completing at once report the media's content once, from the one that finishes it", async () => {
        const { mediaId, originalId, coverId } = await importedMedia(MediaType.AUDIO, {
            original: "/source/song.flac",
            cover: "/source/cover.jpg",
        });
        // Both runs fetch and prepare their file before either commits, so the two commits contend for the media.
        const { promise: bothPrepared, resolve: prepared } = Promise.withResolvers<void>();
        let arrived = 0;
        const barrier = async () => {
            arrived += 1;
            if (arrived === 2) prepared();
            await bothPrepared;
        };
        afterPrepare("media_original", barrier);
        afterPrepare("media_cover", barrier);

        const reported: Change[] = [];
        const results = await Promise.all([download("media_original", originalId!, reported), download("media_cover", coverId!, reported)]);

        expect(results).toEqual([{ kind: "done" }, { kind: "done" }]);
        expect(reported.filter((change) => change.aspect === Aspect.MEDIA_CONTENT)).toEqual([
            { aspect: Aspect.MEDIA_CONTENT, ids: [mediaId] },
        ]);
        const [original] = await db.select().from(MediaOriginal).where(eq(MediaOriginal.id, originalId!));
        const [cover] = await db.select().from(MediaCover).where(eq(MediaCover.id, coverId!));
        const [media] = await db.select().from(Media).where(eq(Media.id, mediaId));
        expect(original).toMatchObject({ status: SyncStatus.COMPLETED, last_error: null });
        expect(cover).toMatchObject({ status: SyncStatus.COMPLETED, last_error: null });
        expect(media!.sync_status).toBe(SyncStatus.COMPLETED);
    }, 30_000);

    /**
     * Binds the media to a new post the way every writer that moves a media does, holding the media row: once it holds
     * it, `held` resolves; it binds and commits as soon as another transaction waits for a row lock, which is the
     * transaction under test, having read the media's posts (none yet) and now waiting for the media row behind them.
     */
    function bindToNewPost(mediaId: string, postStatus: SyncStatus) {
        const postId = crypto.randomUUID();
        const { promise: held, resolve: holding } = Promise.withResolvers<void>();
        const bound = db.transaction(async (tx) => {
            await tx.insert(Post).values({
                id: postId,
                eid: `owners-${postId}`,
                title: "",
                description: "",
                media_count: 1,
                library_id: libraryId,
                sync_status: postStatus,
            });
            await tx.select({ id: Media.id }).from(Media).where(eq(Media.id, mediaId)).for("update");
            holding();
            await untilLockWait();
            await tx.update(Media).set({ post_id: postId }).where(eq(Media.id, mediaId));
        });
        return { postId, held, bound };
    }

    /** Counts the transactions that rolled back to start over because a media moved under them. */
    function countOwnerMoves() {
        const transaction = db.transaction.bind(db);
        const moved: unknown[] = [];
        spies.push(
            spyOn(db, "transaction").mockImplementation(((callback: Parameters<typeof db.transaction>[0], config) =>
                transaction(callback, config).catch((error: unknown) => {
                    if (error instanceof OwnersMovedError) moved.push(error);
                    throw error;
                })) as typeof db.transaction),
        );
        return moved;
    }

    const stateOf = async (mediaId: string, coverId: string, postId: string) => ({
        cover: (await db.select().from(MediaCover).where(eq(MediaCover.id, coverId)))[0]!,
        media: (await db.select().from(Media).where(eq(Media.id, mediaId)))[0]!,
        post: (await db.select().from(Post).where(eq(Post.id, postId)))[0]!,
    });

    test("a media bound to a post while its file downloads starts the commit over and refreshes that post too", async () => {
        const { mediaId, coverId } = await importedMedia(MediaType.VIDEO, { cover: "/source/cover.jpg" });
        let binding: ReturnType<typeof bindToNewPost> | undefined;
        afterPrepare("media_cover", async () => {
            binding = bindToNewPost(mediaId, SyncStatus.PENDING);
            await binding.held;
        });
        const moved = countOwnerMoves();

        const reported: Change[] = [];
        expect(await download("media_cover", coverId!, reported)).toEqual({ kind: "done" });
        await binding!.bound;

        expect(moved).toHaveLength(1);
        expect(reported).toEqual([{ aspect: Aspect.MEDIA_CONTENT, ids: [mediaId] }]);
        const { cover, media, post } = await stateOf(mediaId, coverId!, binding!.postId);
        expect(cover.status).toBe(SyncStatus.COMPLETED);
        expect(media).toMatchObject({ post_id: binding!.postId, sync_status: SyncStatus.COMPLETED });
        expect(post.sync_status).toBe(SyncStatus.COMPLETED);
    }, 30_000);

    test("a media bound to a post while its failure is recorded starts the give-up over, which then deletes the run's row", async () => {
        const { mediaId, coverId } = await importedMedia(MediaType.VIDEO, { cover: "/source/cover.jpg" });
        await enqueue(db, [{ pipeline: "download:media_cover", subjectId: coverId!, libraryId, priority: Priority.CHANGE }]);
        const binding = bindToNewPost(mediaId, SyncStatus.PENDING);
        await binding.held;
        const moved = countOwnerMoves();
        // The run fails at once, so the first transaction that locks the media's owners is the one that records it.
        const worker = new QueueWorker(
            {
                ...everyPipeline(idleHandler),
                download: { ...downloadPipeline, reconcile: async () => ({ kind: "rejected", error: "unreadable" }) },
            },
            { concurrency: 1, pollIntervalMs: 50, patrolIntervalMs: 0 },
        );
        worker.start();
        try {
            await binding.bound;
            const deadline = Date.now() + 10_000;
            while ((await db.$count(JobQueue, eq(JobQueue.subject_id, coverId!))) > 0) {
                if (Date.now() > deadline) throw new Error("The run was not given up");
                await Bun.sleep(50);
            }
        } finally {
            await worker.drain();
        }

        expect(moved).toHaveLength(1);
        const { cover, media, post } = await stateOf(mediaId, coverId!, binding.postId);
        expect(cover).toMatchObject({ status: SyncStatus.FAILED, last_error: "unreadable", error_kind: SourceErrorKind.INTERNAL });
        expect(media).toMatchObject({ post_id: binding.postId, sync_status: SyncStatus.FAILED });
        expect(post.sync_status).toBe(SyncStatus.FAILED);
    }, 30_000);

    test("a media bound to a post while the jobs page retries its failure starts the retry over and queues the file", async () => {
        const { mediaId, coverId } = await importedMedia(MediaType.VIDEO, { cover: "/source/cover.jpg" });
        await db
            .update(MediaCover)
            .set({
                status: SyncStatus.FAILED,
                last_error: "503 from the CDN",
                error_kind: SourceErrorKind.NETWORK,
                error_source_urls: sql`source_urls`,
            })
            .where(eq(MediaCover.id, coverId!));
        await db.transaction((tx) => refreshMediaSyncStatus(tx, [mediaId]));
        const binding = bindToNewPost(mediaId, SyncStatus.FAILED);
        await binding.held;
        const moved = countOwnerMoves();

        const retried = await retryFailures(libraryId, "download", { subjects: [{ subjectKind: "media_cover", subjectId: coverId! }] });
        await binding.bound;

        expect(retried).toBe(1);
        expect(moved).toHaveLength(1);
        const { cover, media, post } = await stateOf(mediaId, coverId!, binding.postId);
        expect(cover).toMatchObject({ status: SyncStatus.PENDING, last_error: null, error_kind: null });
        expect(media).toMatchObject({ post_id: binding.postId, sync_status: SyncStatus.PENDING });
        expect(post.sync_status).toBe(SyncStatus.PENDING);
        const queued = await db.select().from(JobQueue).where(eq(JobQueue.subject_id, coverId!));
        expect(queued.map((row) => [row.pipeline, row.library_id])).toEqual([["download:media_cover", libraryId]]);
    }, 30_000);
});
