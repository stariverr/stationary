import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import * as v from "valibot";
import {
    Author,
    DeleteStatus,
    File as DbFile,
    FileStatus,
    InlineImage,
    InlineImagePreview,
    InlineImagePreviewSize,
    JobQueue,
    Library,
    Post,
    PostCover,
    PostCoverPreview,
    PostRef,
    PostRefKind,
    PostSource,
    PreviewSize,
    SyncStatus,
} from "@/db/schema";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { PostItemSchema } from "@/features/ingest/schema";
import { moveLibraryItems } from "@/features/library/move-items";
import { previewPipeline } from "@/features/media/preview-pipeline";
import { loadCoverDetail } from "@/features/post/cover";
import { deletePost, trashPost } from "@/features/post/lifecycle";
import { POST_IMAGES } from "@/features/post/post-images";
import { sweepOrphanPostImages } from "@/features/post/sweep-orphan-images";
import { purgeExpiredFiles } from "@/features/trash/purge-expired-files";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { markChanged } from "@/infra/queue/changes";
import { Aspect, PIPELINE_NAMES } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import type { PipelineHandler, PipelineHandlers, SubjectPipelineHandler } from "@/infra/queue/types";
import { QueueWorker } from "@/infra/queue/worker";

/**
 * The images a post owns, its inline images and its cover with their previews, through every lifecycle of the post
 * (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图", "3.7 Post 封面"; docs/delete_engine.zh-Hans.md): hard
 * delete, moving to another library with their queued work, copying a shared context post, and the daily sweep of
 * orphans. Downloads and previews run through the real pipelines against a local HTTP server that also stands in for
 * S3. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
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

    workDir = await mkdtemp(join(tmpdir(), "post-images-"));
    const path = join(workDir, "image.png");
    const magick = Bun.spawnSync(["magick", "-size", "800x600", "xc:gray", path]);
    if (magick.exitCode !== 0) throw new Error(`magick failed: ${magick.stderr.toString()}`);
    sources.set("image.png", await Bun.file(path).bytes());

    spies.push(
        spyOn(s3, "write").mockImplementation(async (key, data) => {
            objects.set(key, await new Response(data).bytes());
        }),
        spyOn(s3, "copy").mockImplementation(async (from, to) => {
            objects.set(to, objects.get(from) ?? new Uint8Array());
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
    const posts = db.select({ id: Post.id }).from(Post).where(inArray(Post.library_id, libraryIds));
    for (const images of POST_IMAGES) {
        const rows = await db.select({ id: images.table.id }).from(images.table).where(inArray(images.table.post_id, posts));
        await images.deleteRows(
            db,
            rows.map((row) => row.id),
        );
    }
    await db.delete(PostRef).where(inArray(PostRef.library_id, libraryIds));
    await db.delete(Post).where(inArray(Post.library_id, libraryIds));
    await db.delete(Author).where(inArray(Author.library_id, libraryIds));
    await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
    await db.delete(Library).where(inArray(Library.id, libraryIds));
    await db.delete(DbFile).where(existingFileIds.length > 0 ? notInArray(DbFile.id, existingFileIds) : undefined);
    libraryIds = [];
});

async function newLibrary() {
    const [library] = await db
        .insert(Library)
        .values({ name: "post-images", description: "", owner_id: ownerId })
        .returning({ id: Library.id });
    libraryIds.push(library!.id);
    return library!.id;
}

type Sent = { refs?: { kind: PostRefKind; to: string }[]; is_context?: boolean };

/** Imports a Zhihu article with two inline images and a cover, as a client would. */
async function send(libraryId: string, eid: string, sent: Sent = {}) {
    const postData = v.parse(PostItemSchema, {
        title: `post ${eid}`,
        external_id: eid,
        platform: "ZHIHU",
        kind: "ARTICLE",
        format: "MARKDOWN",
        description: "First ![a](inline:img-a) then ![b](inline:img-b).",
        inline_images: [
            { external_id: "img-a", url: sourceUrl("image.png") },
            { external_id: "img-b", url: sourceUrl("image.png") },
        ],
        cover: { external_id: "cover", url: sourceUrl("image.png") },
        author: { external_id: "alice", name: "alice" },
        is_context: sent.is_context,
        refs: sent.refs?.map((ref) => ({
            kind: ref.kind,
            platform: PostSource.ZHIHU,
            external_id: ref.to,
            url: `https://zhihu.example/${ref.to}`,
        })),
        media: [],
    });
    return (await IngestPipeline.processPostIngest({ postData, targetLibraryId: libraryId })).postId;
}
const reply = (to: string) => ({ kind: PostRefKind.REPLY, to });

const move = (target: string, postIds: string[]) =>
    moveLibraryItems({ target_library_id: target, post_ids: postIds, media_ids: [] }, { ownerId });

const idleHandler: SubjectPipelineHandler = {
    reconcile: async () => ({ kind: "done" }),
    recordFailure: async () => undefined,
    scanPage: async () => ({ subjectIds: [], nextCursor: null }),
    countFailures: async () => new Map(),
    listFailures: async () => [],
};

/** The real download and preview, unless `preview` holds its runs back; the other pipelines stay idle. */
const handlers = (preview: PipelineHandler = previewPipeline) =>
    ({
        ...(Object.fromEntries(PIPELINE_NAMES.map((pipeline) => [pipeline, idleHandler as PipelineHandler])) as PipelineHandlers),
        download: downloadPipeline,
        preview,
    }) satisfies PipelineHandlers;

/** Runs the queue of the test libraries until `done` holds. */
async function runUntil(done: () => Promise<boolean>, preview?: PipelineHandler) {
    const worker = new QueueWorker(handlers(preview), { concurrency: 8, pollIntervalMs: 50, patrolIntervalMs: 0 });
    worker.start();
    try {
        const deadline = Date.now() + 30_000;
        while (!(await done())) {
            if (Date.now() > deadline) throw new Error("The queue did not settle");
            await Bun.sleep(50);
        }
    } finally {
        await worker.drain();
    }
}
const queueRows = (where = inArray(JobQueue.library_id, libraryIds)) => db.select().from(JobQueue).where(where);
const runUntilIdle = () => runUntil(async () => (await queueRows()).length === 0);

/** The image rows of a post, inline images and cover, each with its previews. */
async function imagesOf(postId: string) {
    const inline = await db.select().from(InlineImage).where(eq(InlineImage.post_id, postId)).orderBy(InlineImage.eid);
    const covers = await db.select().from(PostCover).where(eq(PostCover.post_id, postId));
    const inlinePreviews = inline.length
        ? await db
              .select()
              .from(InlineImagePreview)
              .where(
                  inArray(
                      InlineImagePreview.inline_image_id,
                      inline.map((row) => row.id),
                  ),
              )
        : [];
    const coverPreviews = covers.length
        ? await db
              .select()
              .from(PostCoverPreview)
              .where(
                  inArray(
                      PostCoverPreview.post_cover_id,
                      covers.map((row) => row.id),
                  ),
              )
        : [];
    const ids = [...inline, ...covers].map((row) => row.id);
    const files = [...inline, ...covers, ...inlinePreviews, ...coverPreviews].flatMap((row) => (row.file_id ? [row.file_id] : []));
    return { inline, covers, inlinePreviews, coverPreviews, ids, files };
}

const fileStatuses = async (ids: string[]) =>
    new Set((await db.select({ status: DbFile.status }).from(DbFile).where(inArray(DbFile.id, ids))).map((row) => row.status));

/** A post's images are downloaded and rendered: two inline images at READING, the cover at the three media sizes. */
async function expectShown(postId: string) {
    const images = await imagesOf(postId);
    expect(images.inline.map((row) => [row.eid, row.status])).toEqual([
        ["img-a", SyncStatus.COMPLETED],
        ["img-b", SyncStatus.COMPLETED],
    ]);
    expect(images.covers.map((row) => row.status)).toEqual([SyncStatus.COMPLETED]);
    expect(images.inlinePreviews.map((row) => row.size)).toEqual([InlineImagePreviewSize.READING, InlineImagePreviewSize.READING]);
    expect(images.coverPreviews.map((row) => row.size).toSorted()).toEqual([PreviewSize.LARGE, PreviewSize.MEDIUM, PreviewSize.SMALL]);
    expect([...images.inlinePreviews, ...images.coverPreviews].every((row) => row.file_id !== null)).toBe(true);
    expect(await fileStatuses(images.files)).toEqual(new Set([FileStatus.ACTIVE]));
    const cover = await loadCoverDetail(postId);
    expect(cover?.original_url).not.toBeNull();
    return images;
}

describe.skipIf(!runDbTests)("images a post owns follow it (DB)", () => {
    test("deleting a post for good deletes its inline images, cover and previews; the purge removes their files from storage", async () => {
        const library = await newLibrary();
        const postId = await send(library, "p");
        await runUntilIdle();
        const before = await expectShown(postId);
        expect(before.files).toHaveLength(2 + 1 + 2 + 3);

        // The trash keeps them.
        await trashPost(postId);
        expect((await imagesOf(postId)).files.toSorted()).toEqual(before.files.toSorted());

        await deletePost(postId);
        const after = await imagesOf(postId);
        expect([after.inline, after.covers, after.inlinePreviews, after.coverPreviews]).toEqual([[], [], [], []]);
        expect(await fileStatuses(before.files)).toEqual(new Set([FileStatus.DELETED]));

        // Past the retention period, the purge deletes the objects and the file rows, in the background.
        await db
            .update(DbFile)
            .set({ delete_time: sql`now() - interval '31 days'` })
            .where(inArray(DbFile.id, before.files));
        const paths = (await db.select({ path: DbFile.path }).from(DbFile).where(inArray(DbFile.id, before.files))).map((row) => row.path);
        const deleted = spyOn(s3, "delete").mockResolvedValue();
        try {
            await purgeExpiredFiles();
            expect(deleted.mock.calls.map(([path]) => path).toSorted()).toEqual(paths.toSorted());
        } finally {
            deleted.mockRestore();
        }
        expect(await db.$count(DbFile, inArray(DbFile.id, before.files))).toBe(0);
    });

    test("moving a post takes its images and their queued downloads and previews to the target library, where they run", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const postId = await send(a, "p");
        const { ids } = await imagesOf(postId);
        expect((await queueRows(inArray(JobQueue.subject_id, ids))).map((row) => row.library_id)).toEqual([a, a, a]);

        await move(b, [postId]);

        const moved = await imagesOf(postId);
        expect([...moved.inline, ...moved.covers].map((row) => row.library_id)).toEqual([b, b, b]);
        expect((await queueRows(inArray(JobQueue.subject_id, ids))).map((row) => [row.pipeline, row.library_id]).toSorted()).toEqual([
            ["download:inline_image", b],
            ["download:inline_image", b],
            ["download:post_cover", b],
        ]);
        expect(await queueRows(eq(JobQueue.library_id, a))).toEqual([]);

        // The downloads run in the target and queue the previews there; previews are held back to look at them.
        const heldPreview: SubjectPipelineHandler = { ...idleHandler, reconcile: async () => ({ kind: "deferred", delaySeconds: 3600 }) };
        await runUntil(async () => (await queueRows(sql`${JobQueue.pipeline} LIKE 'download:%'`)).length === 0, heldPreview);
        expect((await queueRows(inArray(JobQueue.subject_id, ids))).map((row) => [row.pipeline, row.library_id]).toSorted()).toEqual([
            ["preview:inline_image", b],
            ["preview:inline_image", b],
            ["preview:post_cover", b],
        ]);
        await db
            .update(JobQueue)
            .set({ available_at: sql`now()` })
            .where(inArray(JobQueue.library_id, libraryIds));

        await runUntilIdle();
        await expectShown(postId);
        expect(await queueRows(eq(JobQueue.library_id, a))).toEqual([]);
    });

    test("previews queued when the post moves are rendered in the target library", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const postId = await send(a, "p");
        await runUntilIdle();
        const { ids, inline, covers } = await imagesOf(postId);
        for (const images of POST_IMAGES) {
            await db.delete(images.previewTable).where(inArray(images.preview.subject, ids));
        }
        await markChanged(
            db,
            Aspect.INLINE_IMAGE_CONTENT,
            inline.map((row) => row.id),
            Priority.CHANGE,
        );
        await markChanged(
            db,
            Aspect.POST_COVER_CONTENT,
            covers.map((row) => row.id),
            Priority.CHANGE,
        );
        expect((await queueRows(inArray(JobQueue.subject_id, ids))).map((row) => row.library_id)).toEqual([a, a, a]);

        await move(b, [postId]);

        expect((await queueRows(inArray(JobQueue.subject_id, ids))).map((row) => row.library_id)).toEqual([b, b, b]);
        await runUntilIdle();
        await expectShown(postId);
    });

    describe("copying a shared context post", () => {
        /**
         * Two replies in A share a context root with images; moving one to B copies the root into B. Returns the root
         * in A and its copy in B, once the copy's files are copied and rendered.
         */
        async function copiedRoot() {
            const a = await newLibrary();
            const b = await newLibrary();
            const root = await send(a, "root", { is_context: true });
            const m1 = await send(a, "m1", { refs: [reply("root")] });
            const m2 = await send(a, "m2", { refs: [reply("root")] });
            await runUntilIdle();
            const original = await expectShown(root);

            await move(b, [m1]);

            const [copy] = await db
                .select({ id: Post.id })
                .from(Post)
                .where(and(eq(Post.library_id, b), eq(Post.eid, "root"), eq(Post.delete_status, DeleteStatus.ACTIVE)));
            expect(copy!.id).not.toBe(root);
            const copied = await imagesOf(copy!.id);
            const byEid = new Map<string, string | null>([...original.inline, ...original.covers].map((row) => [row.eid, row.file_id]));
            expect(
                [...copied.inline, ...copied.covers].map((row) => [row.eid, row.library_id, row.status, row.file_id, row.copy_file_id]),
            ).toEqual(
                [...copied.inline, ...copied.covers].map((row) => [row.eid, b, SyncStatus.PENDING, null, byEid.get(row.eid) ?? "missing"]),
            );
            expect([copied.inlinePreviews, copied.coverPreviews]).toEqual([[], []]);
            expect((await queueRows(inArray(JobQueue.subject_id, copied.ids))).map((row) => row.library_id)).toEqual([b, b, b]);

            await runUntilIdle();
            const shown = await expectShown(copy!.id);
            // Each side owns its own files.
            expect(shown.files.filter((id) => original.files.includes(id))).toEqual([]);
            return { root, copy: copy!.id, m1, m2 };
        }

        test("deleting the original leaves the copy's images shown", async () => {
            const { root, copy, m2 } = await copiedRoot();

            // m2 is the root's last anchor in A, so the root goes with it.
            await trashPost(m2);
            await deletePost(m2);

            expect((await imagesOf(root)).ids).toEqual([]);
            await expectShown(copy);
        });

        test("deleting the copy leaves the original's images shown", async () => {
            const { root, copy, m1 } = await copiedRoot();

            // m1 is the copy's only anchor in B, so the copy goes with it.
            await trashPost(m1);
            await deletePost(m1);

            expect((await imagesOf(copy)).ids).toEqual([]);
            await expectShown(root);
        });
    });

    test("the daily sweep deletes images without a live or trashed post, and previews without an image, with their files", async () => {
        const library = await newLibrary();
        const live = await send(library, "live");
        const trashed = await send(library, "trashed");
        const deleted = await send(library, "deleted");
        await runUntilIdle();
        await trashPost(trashed);
        const kept = [...(await imagesOf(live)).files, ...(await imagesOf(trashed)).files];

        // Left behind by a path that missed them: the images of a post deleted for good, of a post that is gone,
        // and previews whose image is gone.
        const ofDeleted = await imagesOf(deleted);
        await db.update(Post).set({ delete_status: DeleteStatus.DELETED }).where(eq(Post.id, deleted));
        const gone = crypto.randomUUID();
        await db.update(InlineImage).set({ post_id: gone }).where(eq(InlineImage.id, ofDeleted.inline[0]!.id));
        const ofLive = await imagesOf(live);
        const strayPreviews = [ofLive.inlinePreviews[0]!, ofLive.coverPreviews[0]!];
        await db
            .update(InlineImagePreview)
            .set({ inline_image_id: crypto.randomUUID() })
            .where(eq(InlineImagePreview.id, strayPreviews[0]!.id));
        await db.update(PostCoverPreview).set({ post_cover_id: crypto.randomUUID() }).where(eq(PostCoverPreview.id, strayPreviews[1]!.id));

        expect(await sweepOrphanPostImages()).toEqual({ images: 3, previews: 2 });

        expect(await db.$count(InlineImage, inArray(InlineImage.id, ofDeleted.ids))).toBe(0);
        expect(await db.$count(PostCover, inArray(PostCover.id, ofDeleted.ids))).toBe(0);
        expect(await fileStatuses(ofDeleted.files)).toEqual(new Set([FileStatus.DELETED]));
        expect(await fileStatuses(strayPreviews.map((row) => row.file_id!))).toEqual(new Set([FileStatus.DELETED]));
        const stillKept = kept.filter((id) => !strayPreviews.some((row) => row.file_id === id));
        expect(await fileStatuses(stillKept)).toEqual(new Set([FileStatus.ACTIVE]));
        expect((await imagesOf(trashed)).ids).toHaveLength(3);

        // Nothing is left for the next run.
        expect(await sweepOrphanPostImages()).toEqual({ images: 0, previews: 0 });
    });
});
