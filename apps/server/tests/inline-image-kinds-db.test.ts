import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import * as v from "valibot";
import {
    Author,
    File as DbFile,
    InlineImage,
    InlineImagePreview,
    InlineImagePreviewSize,
    JobQueue,
    Library,
    Post,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema } from "@/features/ingest/schema";
import { loadPostErrorKinds } from "@/features/media/source-rows";
import { previewPipeline } from "@/features/media/preview-pipeline";
import { restorePost, trashPost } from "@/features/post/lifecycle";
import { retrySync } from "@/features/sync/retry-sync";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { PIPELINE_NAMES, queueName } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { pipelineStatus, retryFailures } from "@/infra/queue/status";
import { enqueue } from "@/infra/queue/store";
import type { PipelineHandler, PipelineHandlers, SubjectPipelineHandler } from "@/infra/queue/types";
import { QueueWorker } from "@/infra/queue/worker";
import { INLINE_IMAGE_RECIPE_VERSION } from "@/lib/utils/preview_profiles";

/**
 * The `inline_image` kinds of download and preview end to end (docs/job_queue.md "Subject kinds"): an imported answer's
 * images are fetched and rendered by the real pipelines, against a local HTTP server that also stands in for S3, so
 * ImageMagick and FFmpeg read real files. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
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

/** Runs ImageMagick on bytes, as a file, and returns what it prints. */
async function inspect(bytes: Uint8Array, args: string[]) {
    const path = join(workDir, `inspect-${crypto.randomUUID()}`);
    await Bun.write(path, bytes);
    const magick = Bun.spawnSync(["magick", ...args.map((arg) => arg.replace("$in", path))]);
    if (magick.exitCode !== 0) throw new Error(`magick failed: ${magick.stderr.toString()}`);
    return magick.stdout.toString().trim();
}

const frameCount = async (bytes: Uint8Array) => (await inspect(bytes, ["identify", "-format", "%n\n", "$in"])).split("\n")[0];
const firstPixel = (bytes: Uint8Array) =>
    inspect(bytes, ["$in[0]", "-format", "%[fx:round(p{4,4}.r)],%[fx:round(p{4,4}.g)],%[fx:round(p{4,4}.b)]", "info:"]);

beforeAll(async () => {
    if (!runDbTests) return;
    env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8"];
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = decodeURIComponent(new URL(request.url).pathname);
            if (path === "/source/page.png")
                return new Response("<!doctype html><title>login</title>", { headers: { "Content-Type": "text/html" } });
            const file = path.startsWith("/source/") ? sources.get(path.slice("/source/".length)) : undefined;
            if (file) return new Response(file);
            const object = path.startsWith("/s3/") ? objects.get(path.slice("/s3/".length)) : undefined;
            return object ? new Response(object) : new Response("not found", { status: 404 });
        },
    });

    workDir = await mkdtemp(join(tmpdir(), "inline-image-kinds-"));
    await image("wide.png", ["-size", "2000x100", "xc:gray"]);
    await image("small.png", ["-size", "300x200", "xc:gray"]);
    await image("tall.png", ["-size", "800x4000", "xc:gray"]);
    // Three frames: red, then green, then blue.
    await image("anim.gif", ["-size", "64x64", "xc:red", "xc:lime", "xc:blue", "-set", "delay", "10", "-loop", "0"]);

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
    const images = db.select({ id: InlineImage.id }).from(InlineImage).where(inArray(InlineImage.library_id, libraryIds));
    await db.delete(InlineImagePreview).where(inArray(InlineImagePreview.inline_image_id, images));
    await db.delete(InlineImage).where(inArray(InlineImage.library_id, libraryIds));
    await db.delete(Post).where(inArray(Post.library_id, libraryIds));
    await db.delete(Author).where(inArray(Author.library_id, libraryIds));
    await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
    await db.delete(Library).where(inArray(Library.id, libraryIds));
    await db.delete(DbFile).where(existingFileIds.length > 0 ? notInArray(DbFile.id, existingFileIds) : undefined);
    libraryIds = [];
});

async function newLibrary() {
    const [library] = await db.insert(Library).values({ name: "inline", description: "", owner_id: ownerId }).returning({ id: Library.id });
    libraryIds.push(library!.id);
    return library!.id;
}

/** Imports a Zhihu answer whose description shows `images` in order, each offered at `urls[eid]` or its own file. */
function importAnswer(libraryId: string, images: readonly string[], urls: Record<string, string> = {}) {
    const item = v.parse(PostItemSchema, {
        title: "An answer",
        external_id: "answer:1",
        platform: "ZHIHU",
        kind: "ANSWER",
        format: "MARKDOWN",
        author: { name: "a" },
        media: [],
        description: images.map((eid) => `![${eid}](inline:${eid})`).join("\n\n"),
        inline_images: images.map((eid) => ({ external_id: eid, url: urls[eid] ?? sourceUrl(`${eid}.${eid === "anim" ? "gif" : "png"}`) })),
    });
    return db.transaction((tx) => saveIngestMetadata(item, libraryId, tx));
}

const idleHandler: SubjectPipelineHandler = {
    reconcile: async () => ({ kind: "done" }),
    recordFailure: async () => undefined,
    scanPage: async () => ({ subjectIds: [], nextCursor: null }),
    countFailures: async () => new Map(),
    listFailures: async () => [],
};

/** The real download and preview; the pipelines no inline image reaches stay idle. */
const realHandlers = (overrides: Partial<PipelineHandlers> = {}) =>
    ({
        ...(Object.fromEntries(PIPELINE_NAMES.map((pipeline) => [pipeline, idleHandler as PipelineHandler])) as PipelineHandlers),
        download: downloadPipeline,
        preview: previewPipeline,
        ...overrides,
    }) satisfies PipelineHandlers;

/** Runs the queue of the test libraries until it is empty, which includes everything the runs queued after them. */
async function runUntilIdle(handlers: PipelineHandlers = realHandlers()) {
    const worker = new QueueWorker(handlers, { concurrency: 8, pollIntervalMs: 50, patrolIntervalMs: 0 });
    worker.start();
    try {
        const deadline = Date.now() + 30_000;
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

const imagesOf = async (postId: string) =>
    new Map(
        (await db.select().from(InlineImage).where(eq(InlineImage.post_id, postId)).orderBy(asc(InlineImage.eid))).map((row) => [
            row.eid,
            row,
        ]),
    );

const previewOf = async (imageId: string) =>
    (await db.select().from(InlineImagePreview).where(eq(InlineImagePreview.inline_image_id, imageId)))[0];

const fileBytes = async (fileId: string) => {
    const [file] = await db.select({ path: DbFile.path }).from(DbFile).where(eq(DbFile.id, fileId));
    return objects.get(file!.path)!;
};

const postSyncStatus = async (postId: string) =>
    (await db.select({ status: Post.sync_status }).from(Post).where(eq(Post.id, postId)))[0]!.status;

const queuedRows = (subjectIds: string[]) =>
    db
        .select({ pipeline: JobQueue.pipeline, subjectId: JobQueue.subject_id, libraryId: JobQueue.library_id })
        .from(JobQueue)
        .where(inArray(JobQueue.subject_id, subjectIds))
        .orderBy(JobQueue.pipeline);

const statusOf = async (libraryId: string, pipeline: "download" | "preview") =>
    (await pipelineStatus([libraryId])).get(libraryId)!.find((status) => status.pipeline === pipeline)!;

describe.skipIf(!runDbTests)("inline images through download and preview (DB)", () => {
    test("an imported answer's images download and render READING previews: at most 1440 wide, never upscaled, any height; an animated one previews its first frame", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importAnswer(libraryId, ["wide", "small", "tall", "anim"]);
        const queued = [...(await imagesOf(postId)).values()].map((row) => row.id);
        // Each image's download is queued in the library the image is in.
        expect((await queuedRows(queued)).map(({ pipeline, libraryId }) => ({ pipeline, libraryId }))).toEqual(
            queued.map(() => ({ pipeline: "download:inline_image", libraryId })),
        );
        expect(await postSyncStatus(postId)).toBe(SyncStatus.PENDING);

        await runUntilIdle();

        const images = await imagesOf(postId);
        expect(await postSyncStatus(postId)).toBe(SyncStatus.COMPLETED);
        const sizes = Object.fromEntries(
            await Promise.all(
                [...images].map(async ([eid, row]) => {
                    const preview = await previewOf(row.id);
                    return [
                        eid,
                        {
                            status: row.status,
                            original: [row.width, row.height],
                            preview: [preview?.size, preview?.width, preview?.height, preview?.recipe_version, preview?.last_error],
                        },
                    ];
                }),
            ),
        );
        const reading = (width: number, height: number) => [
            InlineImagePreviewSize.READING,
            width,
            height,
            INLINE_IMAGE_RECIPE_VERSION,
            null,
        ];
        expect(sizes).toEqual({
            wide: { status: SyncStatus.COMPLETED, original: [2000, 100], preview: reading(1440, 72) },
            small: { status: SyncStatus.COMPLETED, original: [300, 200], preview: reading(300, 200) },
            // A media's LARGE would fit the long edge into 1440; a reading preview keeps the height.
            tall: { status: SyncStatus.COMPLETED, original: [800, 4000], preview: reading(800, 4000) },
            anim: { status: SyncStatus.COMPLETED, original: [64, 64], preview: reading(64, 64) },
        });

        // The animated original is stored as fetched, every frame kept; its preview is the first frame alone.
        const anim = images.get("anim")!;
        const original = await fileBytes(anim.file_id!);
        expect(original).toEqual(sources.get("anim.gif")!);
        expect(await frameCount(original)).toBe("3");
        const preview = await fileBytes((await previewOf(anim.id))!.file_id!);
        expect(await frameCount(preview)).toBe("1");
        expect(await firstPixel(preview)).toBe("1,0,0");
    }, 90_000);

    test("preview runs of media and inline images share preview's one concurrency cap", async () => {
        const libraryId = await newLibrary();
        let active = 0;
        let most = 0;
        const ran: string[] = [];
        const preview: SubjectPipelineHandler = {
            ...previewPipeline,
            async reconcile(ctx) {
                active += 1;
                most = Math.max(most, active);
                await Bun.sleep(150);
                ran.push(ctx.subjectKind);
                active -= 1;
                return { kind: "done" };
            },
        };
        await enqueue(
            db,
            (["media", "inline_image"] as const).flatMap((subjectKind) =>
                Array.from({ length: 3 }, () => ({
                    pipeline: queueName("preview", { subjectKind }),
                    subjectId: crypto.randomUUID(),
                    libraryId,
                    priority: Priority.CHANGE,
                })),
            ),
        );

        await runUntilIdle(realHandlers({ preview }));

        expect(previewPipeline.concurrency).toBe(2);
        expect(most).toBe(2);
        expect(ran.toSorted()).toEqual(["inline_image", "inline_image", "inline_image", "media", "media", "media"]);
    }, 30_000);

    test("a failed download fails the post, is named on the jobs page and retried there, and a new address fixes it; a downloaded image is not fetched again for a new address", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importAnswer(libraryId, ["small", "gone", "page"], {
            gone: sourceUrl("gone.png"),
            page: sourceUrl("page.png"),
        });
        await runUntilIdle();

        let images = await imagesOf(postId);
        const small = images.get("small")!;
        const gone = images.get("gone")!;
        const page = images.get("page")!;
        expect([small.status, gone.status, page.status]).toEqual([SyncStatus.COMPLETED, SyncStatus.FAILED, SyncStatus.FAILED]);
        // A page served in place of an image is refused, not stored as the image.
        expect([gone.error_kind, page.error_kind]).toEqual([SourceErrorKind.SOURCE_UNAVAILABLE, SourceErrorKind.UNREADABLE]);
        expect(page.file_id).toBeNull();
        expect(await postSyncStatus(postId)).toBe(SyncStatus.FAILED);
        expect((await loadPostErrorKinds(db, [postId])).get(postId)).toBeDefined();

        // The jobs page counts both and names each by its post and its place in the description.
        expect(await statusOf(libraryId, "download")).toMatchObject({ queued: 0, failed: 2 });
        const failures = await downloadPipeline.listFailures(libraryId);
        expect(
            failures
                .map(({ subjectKind, subjectId, inlineImage, post, kind }) => ({ subjectKind, subjectId, inlineImage, post, kind }))
                .toSorted((a, b) => a.inlineImage!.position! - b.inlineImage!.position!),
        ).toEqual([
            {
                subjectKind: "inline_image",
                subjectId: gone.id,
                inlineImage: { id: gone.id, position: 2 },
                post: { id: postId, url: null, title: "An answer" },
                kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            },
            {
                subjectKind: "inline_image",
                subjectId: page.id,
                inlineImage: { id: page.id, position: 3 },
                post: { id: postId, url: null, title: "An answer" },
                kind: SourceErrorKind.UNREADABLE,
            },
        ]);

        // Retrying the refused link from the jobs page queues it again; it fails the same way.
        expect(await retryFailures(libraryId, "download", { subjects: [{ subjectKind: "inline_image", subjectId: gone.id }] })).toBe(1);
        expect(await queuedRows([gone.id])).toEqual([{ pipeline: "download:inline_image", subjectId: gone.id, libraryId }]);
        expect((await imagesOf(postId)).get("gone")!.status).toBe(SyncStatus.PENDING);
        await runUntilIdle();
        expect((await imagesOf(postId)).get("gone")!.status).toBe(SyncStatus.FAILED);

        // A sync retry counts the inline images it queues again: here one that failed on the network.
        await db
            .update(InlineImage)
            .set({ error_kind: SourceErrorKind.NETWORK, error_source_urls: sql`source_urls` })
            .where(eq(InlineImage.id, page.id));
        expect(await retrySync({ post_ids: [postId] }, { ownerId })).toEqual({ retriedCount: 1 });
        expect(await queuedRows([page.id])).toEqual([{ pipeline: "download:inline_image", subjectId: page.id, libraryId }]);
        await runUntilIdle();

        // Imported again with new addresses: the failed images download from them; the downloaded one keeps its file.
        await importAnswer(libraryId, ["small", "gone", "page"], {
            small: sourceUrl("wide.png"),
            gone: sourceUrl("small.png"),
            page: sourceUrl("tall.png"),
        });
        expect((await queuedRows([small.id, gone.id, page.id])).map((row) => row.subjectId).toSorted()).toEqual(
            [gone.id, page.id].toSorted(),
        );
        await runUntilIdle();

        images = await imagesOf(postId);
        expect(images.get("small")).toMatchObject({ status: SyncStatus.COMPLETED, file_id: small.file_id, width: 300, height: 200 });
        expect(images.get("small")!.source_urls).toEqual([sourceUrl("wide.png")]);
        expect(images.get("gone")).toMatchObject({ status: SyncStatus.COMPLETED, width: 300, height: 200, error_kind: null });
        expect(images.get("page")).toMatchObject({ status: SyncStatus.COMPLETED, width: 800, height: 4000, error_kind: null });
        expect(await postSyncStatus(postId)).toBe(SyncStatus.COMPLETED);
        expect(await statusOf(libraryId, "download")).toMatchObject({ queued: 0, failed: 0 });
        expect(await downloadPipeline.listFailures(libraryId)).toEqual([]);
    }, 90_000);

    test("previews of an older recipe are found and rendered again", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importAnswer(libraryId, ["small"]);
        await runUntilIdle();
        const imageId = (await imagesOf(postId)).get("small")!.id;
        const before = (await previewOf(imageId))!;

        // Up to date: a scan has nothing to do.
        expect((await previewPipeline.scanPage(libraryId, null, 100, { subjectKind: "inline_image", space: null })).subjectIds).toEqual([]);

        // As if rendered by the recipe before the current one.
        await db
            .update(InlineImagePreview)
            .set({ recipe_version: INLINE_IMAGE_RECIPE_VERSION - 1 })
            .where(eq(InlineImagePreview.id, before.id));
        expect((await previewPipeline.scanPage(libraryId, null, 100, { subjectKind: "inline_image", space: null })).subjectIds).toEqual([
            imageId,
        ]);

        await enqueue(db, [
            { pipeline: queueName("preview", { subjectKind: "inline_image" }), subjectId: imageId, libraryId, priority: Priority.CHANGE },
        ]);
        await runUntilIdle();
        const after = (await previewOf(imageId))!;
        expect(after.recipe_version).toBe(INLINE_IMAGE_RECIPE_VERSION);
        expect(after.file_id).not.toBe(before.file_id);
        expect((await previewPipeline.scanPage(libraryId, null, 100, { subjectKind: "inline_image", space: null })).subjectIds).toEqual([]);
    }, 60_000);

    test("a post in the trash runs and counts none of its images' work; restoring it queues the work again", async () => {
        const libraryId = await newLibrary();
        const { postId } = await importAnswer(libraryId, ["small", "gone"], { gone: sourceUrl("gone.png") });
        await runUntilIdle();
        const gone = (await imagesOf(postId)).get("gone")!;
        // The failed image is pending again, as if the user retried it, and the image that rendered lost its preview.
        await db.update(InlineImage).set({ status: SyncStatus.PENDING }).where(eq(InlineImage.id, gone.id));
        const small = (await imagesOf(postId)).get("small")!;
        await db.delete(InlineImagePreview).where(eq(InlineImagePreview.inline_image_id, small.id));
        expect(await statusOf(libraryId, "download")).toMatchObject({ failed: 0 });

        await trashPost(postId);
        await enqueue(db, [
            { pipeline: queueName("download", { subjectKind: "inline_image" }), subjectId: gone.id, libraryId, priority: Priority.CHANGE },
            { pipeline: queueName("preview", { subjectKind: "inline_image" }), subjectId: small.id, libraryId, priority: Priority.CHANGE },
        ]);
        // Nothing runs: the download is not tried and no preview is rendered.
        const fetched = spyOn(downloadPipeline, "recordFailure");
        await runUntilIdle();
        expect(fetched).not.toHaveBeenCalled();
        fetched.mockRestore();
        expect((await imagesOf(postId)).get("gone")!.status).toBe(SyncStatus.PENDING);
        expect(await previewOf(small.id)).toBeUndefined();
        // A failure of a post in the trash is neither counted nor listed, and no scan finds its work.
        await db.update(InlineImage).set({ status: SyncStatus.FAILED }).where(eq(InlineImage.id, gone.id));
        expect(await statusOf(libraryId, "download")).toMatchObject({ queued: 0, failed: 0 });
        expect(await downloadPipeline.listFailures(libraryId)).toEqual([]);
        expect((await previewPipeline.scanPage(libraryId, null, 100, { subjectKind: "inline_image", space: null })).subjectIds).toEqual([]);
        await db.update(InlineImage).set({ status: SyncStatus.PENDING }).where(eq(InlineImage.id, gone.id));

        // Restored: the waiting download and the missing preview are queued again and go on.
        await restorePost(postId);
        expect(await queuedRows([gone.id, small.id])).toEqual(
            expect.arrayContaining([
                { pipeline: "download:inline_image", subjectId: gone.id, libraryId },
                { pipeline: "preview:inline_image", subjectId: small.id, libraryId },
            ]),
        );
        await runUntilIdle();
        expect((await imagesOf(postId)).get("gone")!.status).toBe(SyncStatus.FAILED);
        expect(await previewOf(small.id)).toMatchObject({ width: 300, height: 200, last_error: null });
        expect(await statusOf(libraryId, "download")).toMatchObject({ queued: 0, failed: 1 });
    }, 90_000);
});
