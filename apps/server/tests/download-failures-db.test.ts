import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";
import { JobQueue, Library, Media, MediaCover, MediaOriginal, MediaType, Post, SourceErrorKind, SyncStatus } from "@/db/schema";
import type { DownloadKindName } from "@/features/ingest/download-kinds";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { syncImportedSources } from "@/features/ingest/media-sources";
import { refreshMediaSyncStatus } from "@/features/media/composition";
import { loadMainErrorKinds, loadPostErrorKinds, mainErrorKind } from "@/features/media/source-rows";
import { retrySync } from "@/features/sync/retry-sync";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { Priority } from "@/infra/queue/policy";
import { listFailureGroups } from "@/infra/queue/status";
import type { ReconcileContext } from "@/infra/queue/types";

/**
 * Download failure handling (docs/ingest.md "Source row state", "Error kinds") against a local HTTP server that answers with
 * the status in its path. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;

const hits = new Map<string, number>();
let server: ReturnType<typeof Bun.serve> | undefined;
const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;

beforeAll(() => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8"];
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = new URL(request.url).pathname;
            hits.set(path, (hits.get(path) ?? 0) + 1);
            return new Response("no", { status: Number(path.split("/")[1]) });
        },
    });
});

afterAll(() => {
    env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
    server?.stop(true);
});

let libraryId = crypto.randomUUID();

afterEach(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    const media = db.select({ id: Media.id }).from(Media).where(eq(Media.library_id, libraryId));
    for (const table of [MediaOriginal, MediaCover]) await db.delete(table).where(inArray(table.media_id, media));
    await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
    await db.delete(Media).where(eq(Media.library_id, libraryId));
    await db.delete(Post).where(eq(Post.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    libraryId = crypto.randomUUID();
});

const url = (status: number, name = crypto.randomUUID()) => `http://127.0.0.1:${server!.port}/${status}/${name}`;

async function imageMedia(originalUrl: string | string[], extra: { cover?: string } = {}) {
    const mediaId = crypto.randomUUID();
    await db
        .insert(Library)
        .values({
            id: libraryId,
            name: "test",
            description: "",
            owner_id: crypto.randomUUID(),
        })
        .onConflictDoNothing();
    await db.insert(Media).values({
        id: mediaId,
        library_id: libraryId,
        eid: `download-${mediaId}`,
        title: "",
        description: "",
        type: MediaType.IMAGE,
        sort_order: 0,
    });
    await db.insert(MediaOriginal).values({
        media_id: mediaId,
        source_urls: [originalUrl].flat(),
        source_key: "image",
        declared_kind: "IMAGE",
        status: SyncStatus.PENDING,
    });
    if (extra.cover)
        await db.insert(MediaCover).values({
            media_id: mediaId,
            source_urls: [extra.cover],
            source_key: "cover",
            status: SyncStatus.PENDING,
        });
    return mediaId;
}

function reconcileRow(subjectKind: DownloadKindName, subjectId: string) {
    const ctx: ReconcileContext = {
        subjectKind,
        subjectId,
        libraryId,
        space: null,
        priority: Priority.CHANGE,
        signal: new AbortController().signal,
        fence: async () => {},
    };
    return downloadPipeline.reconcile(ctx);
}

const originalOf = async (mediaId: string) => (await db.select().from(MediaOriginal).where(eq(MediaOriginal.media_id, mediaId)))[0]!;
const coverOf = async (mediaId: string) => (await db.select().from(MediaCover).where(eq(MediaCover.media_id, mediaId)))[0]!;

/** Downloads the original of a media, which these tests give one each. */
const reconcile = async (mediaId: string) => reconcileRow("media_original", (await originalOf(mediaId)).id);
const reconcileCover = async (mediaId: string) => reconcileRow("media_cover", (await coverOf(mediaId)).id);
const original = (id: string) => ({ subjectKind: "media_original", subjectId: id }) as const;
const originalsOf = async (...mediaIds: string[]) => Promise.all(mediaIds.map(async (mediaId) => original((await originalOf(mediaId)).id)));
const ORIGINALS = { subjectKind: "media_original", space: null } as const;
const mediaOf = async (mediaId: string) => (await db.select().from(Media).where(eq(Media.id, mediaId)))[0]!;

/** Puts the media into a new post of the library and returns the post. */
async function postOf(mediaIds: string[]) {
    const postId = crypto.randomUUID();
    await db.insert(Post).values({
        id: postId,
        eid: `download-${postId}`,
        title: "",
        description: "",
        media_count: mediaIds.length,
        library_id: libraryId,
        url: "https://platform.example/post",
    });
    for (const [index, mediaId] of mediaIds.entries()) {
        await db.update(Media).set({ post_id: postId, sort_order: index }).where(eq(Media.id, mediaId));
    }
    return postId;
}

/** Fails the original of a media for `kind` (already PENDING with the error while `retrying`). */
const failOriginal = (mediaId: string, kind: SourceErrorKind, retrying = false) =>
    db
        .update(MediaOriginal)
        .set({
            status: retrying ? SyncStatus.PENDING : SyncStatus.FAILED,
            last_error: `${kind} error`,
            error_kind: kind,
            error_source_urls: sql`source_urls`,
        })
        .where(eq(MediaOriginal.media_id, mediaId));

describe("download failures", () => {
    databaseTest("source rows refuse an error that does not belong to their current URL", async () => {
        const mediaId = await imageMedia(url(404));
        const original = await originalOf(mediaId);
        const write = async (values: Partial<typeof MediaOriginal.$inferInsert>) => {
            await db.update(MediaOriginal).set(values).where(eq(MediaOriginal.id, original.id));
        };

        await expect(write({ status: SyncStatus.FAILED })).rejects.toThrow();
        await expect(write({ last_error: "gone" })).rejects.toThrow();
        await expect(
            write({
                last_error: "gone",
                error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                error_source_urls: ["https://elsewhere"],
            }),
        ).rejects.toThrow();
        await write({
            status: SyncStatus.FAILED,
            last_error: "gone",
            error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            error_source_urls: original.source_urls,
        });
        // A new URL has to clear the error of the old one with it.
        await expect(write({ source_urls: [url(200)] })).rejects.toThrow();
    });

    databaseTest("a source that is gone fails at once, bound to its URL, and fails the media", async () => {
        const gone = url(404);
        const mediaId = await imageMedia(gone);

        expect(await reconcile(mediaId)).toEqual({ kind: "done" });

        expect(await originalOf(mediaId)).toMatchObject({
            status: SyncStatus.FAILED,
            error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            error_source_urls: [gone],
        });
        expect((await mediaOf(mediaId)).sync_status).toBe(SyncStatus.FAILED);
        expect((await downloadPipeline.scanPage(libraryId, null, 100, ORIGINALS)).subjectIds).toEqual([]);
    });

    databaseTest("a URL that fails gives way to the next, and the source fails only when every one does", async () => {
        const gone = url(404);
        const expired = url(410);
        const mediaId = await imageMedia([gone, expired]);

        expect(await reconcile(mediaId)).toEqual({ kind: "done" });

        expect(hits.get(new URL(gone).pathname)).toBe(1);
        expect(hits.get(new URL(expired).pathname)).toBe(1);
        expect(await originalOf(mediaId)).toMatchObject({
            status: SyncStatus.FAILED,
            error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            error_source_urls: [gone, expired],
        });
    });

    databaseTest(
        "when no URL works, the source keeps the error a later attempt may get past",
        async () => {
            const broken = url(500);
            const gone = url(404);
            const mediaId = await imageMedia([broken, gone]);

            expect(await reconcile(mediaId)).toMatchObject({ kind: "retry", errorKind: SourceErrorKind.NETWORK });

            expect(hits.get(new URL(gone).pathname)).toBe(1);
            expect(await originalOf(mediaId)).toMatchObject({
                status: SyncStatus.PENDING,
                error_kind: SourceErrorKind.NETWORK,
                error_source_urls: [broken, gone],
            });
        },
        15_000,
    );

    databaseTest(
        "a 403 is tried once more before the source fails",
        async () => {
            const forbidden = url(403);
            const mediaId = await imageMedia(forbidden);

            expect(await reconcile(mediaId)).toEqual({ kind: "done" });

            expect(hits.get(new URL(forbidden).pathname)).toBe(2);
            expect(await originalOf(mediaId)).toMatchObject({
                status: SyncStatus.FAILED,
                error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            });
        },
        15_000,
    );

    databaseTest(
        "a server error keeps the source waiting with its error and retries it",
        async () => {
            const broken = url(500);
            const mediaId = await imageMedia(broken);

            expect(await reconcile(mediaId)).toMatchObject({
                kind: "retry",
                errorKind: SourceErrorKind.NETWORK,
            });

            expect(await originalOf(mediaId)).toMatchObject({
                status: SyncStatus.PENDING,
                error_kind: SourceErrorKind.NETWORK,
                error_source_urls: [broken],
            });
            expect((await mediaOf(mediaId)).sync_status).toBe(SyncStatus.PENDING);
            expect((await downloadPipeline.scanPage(libraryId, null, 100, ORIGINALS)).subjectIds).toEqual([(await originalOf(mediaId)).id]);
        },
        15_000,
    );

    databaseTest("each file of a media downloads on its own, and the media fails once none is still waiting", async () => {
        const gone = url(404);
        const cover = url(410);
        const mediaId = await imageMedia(gone, { cover });

        expect(await reconcile(mediaId)).toEqual({ kind: "done" });

        expect((await originalOf(mediaId)).status).toBe(SyncStatus.FAILED);
        expect(hits.get(new URL(cover).pathname)).toBeUndefined();
        expect((await coverOf(mediaId)).status).toBe(SyncStatus.PENDING);
        expect((await mediaOf(mediaId)).sync_status).toBe(SyncStatus.PENDING);

        expect(await reconcileCover(mediaId)).toEqual({ kind: "done" });

        expect(await coverOf(mediaId)).toMatchObject({
            status: SyncStatus.FAILED,
            error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            error_source_urls: [cover],
        });
        expect((await mediaOf(mediaId)).sync_status).toBe(SyncStatus.FAILED);
    });

    databaseTest("a media sums up its imported sources, and one still syncing wins over a failed one", async () => {
        const mediaId = await imageMedia(url(500), { cover: url(404) });
        const status = async () => {
            await db.transaction((tx) => refreshMediaSyncStatus(tx, [mediaId]));
            return (await mediaOf(mediaId)).sync_status;
        };
        const fail = (table: typeof MediaOriginal | typeof MediaCover, error: string) =>
            db
                .update(table)
                .set({
                    status: SyncStatus.FAILED,
                    last_error: error,
                    error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                    error_source_urls: sql`source_urls`,
                })
                .where(eq(table.media_id, mediaId));

        await fail(MediaCover, "404");
        expect(await status()).toBe(SyncStatus.PENDING);
        await db.update(MediaOriginal).set({ status: SyncStatus.IN_PROGRESS }).where(eq(MediaOriginal.media_id, mediaId));
        expect(await status()).toBe(SyncStatus.IN_PROGRESS);
        await fail(MediaOriginal, "410");
        expect(await status()).toBe(SyncStatus.FAILED);
    });

    databaseTest("used-up attempts fail the file, which keeps its own error, and leave the media's other files alone", async () => {
        const mediaId = await imageMedia(url(500), { cover: url(200) });
        await db
            .update(MediaOriginal)
            .set({
                last_error: "503 from the CDN",
                error_kind: SourceErrorKind.NETWORK,
                error_source_urls: sql`source_urls`,
            })
            .where(eq(MediaOriginal.media_id, mediaId));
        const giveUp = (subjectKind: DownloadKindName, subjectId: string) =>
            db.transaction((tx) =>
                downloadPipeline.recordFailure(tx, {
                    subjectKind,
                    subjectId,
                    space: null,
                    priority: Priority.CHANGE,
                    error: "The run timed out",
                    errorKind: null,
                }),
            );

        await giveUp("media_original", (await originalOf(mediaId)).id);

        expect(await originalOf(mediaId)).toMatchObject({
            status: SyncStatus.FAILED,
            last_error: "503 from the CDN",
            error_kind: SourceErrorKind.NETWORK,
        });
        expect((await coverOf(mediaId)).status).toBe(SyncStatus.PENDING);
        expect((await mediaOf(mediaId)).sync_status).toBe(SyncStatus.PENDING);

        await giveUp("media_cover", (await coverOf(mediaId)).id);

        expect(await coverOf(mediaId)).toMatchObject({
            status: SyncStatus.FAILED,
            last_error: "The run timed out",
            error_kind: SourceErrorKind.INTERNAL,
        });
        expect((await mediaOf(mediaId)).sync_status).toBe(SyncStatus.FAILED);
    });

    databaseTest("a failed file is listed with its error and its media", async () => {
        const mediaId = await imageMedia(url(404));
        await reconcile(mediaId);

        expect(await downloadPipeline.listFailures(libraryId)).toEqual([
            {
                subjectKind: "media_original",
                subjectId: (await originalOf(mediaId)).id,
                label: "",
                time: expect.anything(),
                kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                error: expect.stringContaining(": 404"),
                media: { id: mediaId, type: MediaType.IMAGE, position: expect.any(Number) },
                post: null,
            },
        ]);
    });

    databaseTest("an original declared with another kind is a new original", async () => {
        const original = url(200);
        const mediaId = await imageMedia(original);
        await db
            .update(MediaOriginal)
            .set({
                status: SyncStatus.FAILED,
                last_error: "x",
                error_kind: SourceErrorKind.UNREADABLE,
                error_source_urls: [original],
            })
            .where(eq(MediaOriginal.media_id, mediaId));
        const before = await originalOf(mediaId);
        // A live photo takes both kinds, so the key may change its kind.
        await db.update(Media).set({ type: MediaType.LIVE_PHOTO }).where(eq(Media.id, mediaId));
        const sync = (kind: "IMAGE" | "VIDEO") =>
            db.transaction((tx) =>
                syncImportedSources(
                    tx,
                    { id: mediaId, type: MediaType.LIVE_PHOTO, excluded_source_keys: [] },
                    {
                        originals: [
                            {
                                urls: [original],
                                source_key: "image",
                                kind,
                                language: null,
                                label: null,
                                is_default: false,
                            },
                        ],
                        cover: null,
                        captions: [],
                    },
                ),
            );

        expect(await sync("IMAGE")).toBe(false);
        expect((await originalOf(mediaId)).id).toBe(before.id);

        expect(await sync("VIDEO")).toBe(true);
        const after = await originalOf(mediaId);
        expect(after.id).not.toBe(before.id);
        expect(after).toMatchObject({
            declared_kind: "VIDEO",
            status: SyncStatus.PENDING,
            error_kind: null,
        });
    });

    databaseTest("retrying failures only runs files a retry can get past", async () => {
        const retryable = await imageMedia(url(500));
        const gone = await imageMedia(url(404));
        await db.transaction(async (tx) =>
            downloadPipeline.recordFailure(tx, {
                ...original((await originalOf(retryable)).id),
                space: null,
                priority: Priority.CHANGE,
                error: "503",
                errorKind: SourceErrorKind.NETWORK,
            }),
        );
        await reconcile(gone);

        const subjects = await originalsOf(retryable, gone);
        const retried = await db.transaction((tx) => downloadPipeline.resetFailures!(tx, subjects, false));

        expect(retried).toEqual([subjects[0]!]);
        expect(await originalOf(retryable)).toMatchObject({
            status: SyncStatus.PENDING,
            last_error: null,
            error_kind: null,
        });
        expect((await mediaOf(retryable)).sync_status).toBe(SyncStatus.PENDING);
        expect(await originalOf(gone)).toMatchObject({
            status: SyncStatus.FAILED,
            error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
        });
        expect((await mediaOf(gone)).sync_status).toBe(SyncStatus.FAILED);
    });

    databaseTest("the main error kind of a media and a post puts what needs the user first", async () => {
        const network = await imageMedia(url(500), { cover: url(404) });
        const retrying = await imageMedia(url(500));
        const clean = await imageMedia(url(200));
        await failOriginal(network, SourceErrorKind.NETWORK);
        await db
            .update(MediaCover)
            .set({
                status: SyncStatus.FAILED,
                last_error: "404",
                error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                error_source_urls: sql`source_urls`,
            })
            .where(eq(MediaCover.media_id, network));
        await failOriginal(retrying, SourceErrorKind.INTERNAL, true);
        const postId = await postOf([retrying, clean]);

        expect(await loadMainErrorKinds(db, [network, retrying, clean])).toEqual(
            new Map([
                [network, SourceErrorKind.SOURCE_UNAVAILABLE],
                [retrying, SourceErrorKind.INTERNAL],
            ]),
        );
        expect(await loadPostErrorKinds(db, [postId])).toEqual(new Map([[postId, SourceErrorKind.INTERNAL]]));
    });

    databaseTest("failures are grouped by their main kind, the largest group first", async () => {
        const mismatch = await imageMedia(url(200));
        const gone = await imageMedia(url(404));
        const goneToo = await imageMedia(url(404));
        await failOriginal(mismatch, SourceErrorKind.KIND_MISMATCH);
        await failOriginal(gone, SourceErrorKind.SOURCE_UNAVAILABLE);
        await failOriginal(goneToo, SourceErrorKind.SOURCE_UNAVAILABLE);
        const postId = await postOf([gone]);
        await db.transaction((tx) => refreshMediaSyncStatus(tx, [mismatch, gone, goneToo]));

        const groups = await listFailureGroups(libraryId, "download", 1);

        expect(groups.map(({ kind, count }) => ({ kind, count }))).toEqual([
            { kind: SourceErrorKind.SOURCE_UNAVAILABLE, count: 2 },
            { kind: SourceErrorKind.KIND_MISMATCH, count: 1 },
        ]);
        expect(groups[0]!.failures).toHaveLength(1);
        const [listedGone] = (await listFailureGroups(libraryId, "download", 2))[0]!.failures.filter(
            (failure) => failure.media?.id === gone,
        );
        expect(listedGone).toMatchObject({
            error: "SOURCE_UNAVAILABLE error",
            media: { type: MediaType.IMAGE },
            post: { id: postId, url: "https://platform.example/post" },
        });
        expect(groups[0]).toMatchObject({ retryable: false, itemRetryable: true });
        expect(groups[1]).toMatchObject({ retryable: false, itemRetryable: false });

        const pages = await Promise.all(
            [0, 1].map((offset) => listFailureGroups(libraryId, "download", 1, { kind: SourceErrorKind.SOURCE_UNAVAILABLE, offset })),
        );
        expect(pages.map((page) => page.map(({ kind, count }) => ({ kind, count })))).toEqual([
            [{ kind: SourceErrorKind.SOURCE_UNAVAILABLE, count: 2 }],
            [{ kind: SourceErrorKind.SOURCE_UNAVAILABLE, count: 2 }],
        ]);
        expect(pages.map((page) => page[0]!.failures[0]!.media?.id).sort()).toEqual([gone, goneToo].sort());
    });

    databaseTest("only a targeted reset retries a source that was unavailable", async () => {
        const gone = await imageMedia(url(404));
        await failOriginal(gone, SourceErrorKind.SOURCE_UNAVAILABLE);

        const subjects = await originalsOf(gone);
        expect(await db.transaction((tx) => downloadPipeline.resetFailures!(tx, subjects, false))).toEqual([]);
        expect(await db.transaction((tx) => downloadPipeline.resetFailures!(tx, subjects, true))).toEqual(subjects);
        expect(await originalOf(gone)).toMatchObject({ status: SyncStatus.PENDING, error_kind: null });
    });

    databaseTest("retrying sync counts only the media that had a retryable failure", async () => {
        const retryable = await imageMedia(url(500));
        const gone = await imageMedia(url(404));
        await failOriginal(retryable, SourceErrorKind.NETWORK);
        await failOriginal(gone, SourceErrorKind.SOURCE_UNAVAILABLE);
        const [library] = await db.select({ ownerId: Library.owner_id }).from(Library).where(eq(Library.id, libraryId));

        expect(await retrySync({ media_ids: [retryable, gone] }, { ownerId: library!.ownerId })).toEqual({ retriedCount: 1 });
        expect((await originalOf(retryable)).status).toBe(SyncStatus.PENDING);
        expect((await originalOf(gone)).status).toBe(SyncStatus.FAILED);
    });
});

test("mainErrorKind puts final kinds before retryable ones", () => {
    expect(mainErrorKind([])).toBeNull();
    expect(mainErrorKind([SourceErrorKind.NETWORK, SourceErrorKind.INTERNAL])).toBe(SourceErrorKind.INTERNAL);
    expect(mainErrorKind([SourceErrorKind.NETWORK, SourceErrorKind.UNREADABLE])).toBe(SourceErrorKind.UNREADABLE);
    expect(mainErrorKind([SourceErrorKind.UNREADABLE, SourceErrorKind.KIND_MISMATCH])).toBe(SourceErrorKind.KIND_MISMATCH);
    expect(mainErrorKind([SourceErrorKind.KIND_MISMATCH, SourceErrorKind.SOURCE_UNAVAILABLE])).toBe(SourceErrorKind.SOURCE_UNAVAILABLE);
});
