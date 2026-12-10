import { setTimeout as delay } from "node:timers/promises";
import { and, asc, desc, eq, exists, gt, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import {
    DeleteStatus,
    File,
    FileStatus,
    Media,
    MediaCaption,
    MediaCover,
    MediaOriginal,
    Post,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { convertToVtt, makeDefaultCaption, uploadVtt } from "@/features/media/captions";
import { lockPosts, refreshMediaSyncStatus } from "@/features/media/composition";
import { completeOriginal, kindOfProbe, uploadProbeFiles } from "@/features/media/originals";
import { probeOriginal } from "@/features/media/probe";
import { failedMediaColumns, failedMediaSubject } from "@/features/media/failure-subject";
import { hasSource, mainErrorKind, NO_SOURCE_ERROR, resetRetryableSources, retryableKinds } from "@/features/media/source-rows";
import { activateFile, copyToNewFile, createPendingFile, markFileUploaded } from "@/features/media/storage";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import type { ReconcileContext, ReconcileResult, SubjectPipelineHandler } from "@/infra/queue/types";
import { BlockedUrlError } from "@/infra/url-fetch-guard";
import { DownloadStatusError, downloadStream, getBodyLength, resolveResponseFileType, uploadToS3 } from "@/lib/utils/media";
import { classifySourceError, CopySourceGoneError, KindMismatchError, SourceTransferError, type SourceError } from "./source-errors";

type MediaRow = typeof Media.$inferSelect;
type OriginalRow = typeof MediaOriginal.$inferSelect;
type CaptionRow = typeof MediaCaption.$inferSelect;
type CoverRow = typeof MediaCover.$inferSelect;

const activeMedia = (mediaId: string) =>
    and(eq(Media.id, mediaId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time));

type SourceTable = typeof MediaOriginal | typeof MediaCaption | typeof MediaCover;
type SourceRow = {
    id: string;
    source_urls: string[] | null;
    source_key: string | null;
    copy_file_id: string | null;
};

/**
 * A source still waiting for its download or copy. A FAILED one failed on its current URL and waits for a new URL
 * or a retry, which make it PENDING again (docs/ingest.md "Source row state"). Originals, captions and covers
 * share the shape.
 */
function pendingSource(table: SourceTable): SQL {
    return and(hasSource(table), inArray(table.status, [SyncStatus.PENDING, SyncStatus.IN_PROGRESS]))!;
}

/** Holds while a row still has the URLs a run read; a copy without URLs keeps having none. */
const sameUrlsAs = (table: SourceTable, row: SourceRow) =>
    row.source_urls === null ? isNull(table.source_urls) : eq(table.source_urls, row.source_urls);

/** Holds while a row still has the key a run read; an upload that is being copied has none. */
const sameKeyAs = (table: SourceTable, row: SourceRow) =>
    row.source_key === null ? isNull(table.source_key) : eq(table.source_key, row.source_key);

/** How long to wait before trying a source that answered 403 once more: CDNs also refuse for a moment. */
const FORBIDDEN_RETRY_DELAY_MS = 3_000;

/** Opens a source; a 403 is tried once more after a short pause, as a CDN may refuse for a moment. */
async function openSource(url: string, signal: AbortSignal): Promise<Response | null> {
    try {
        return await downloadStream(url, { signal });
    } catch (error) {
        if (!(error instanceof DownloadStatusError && error.status === 403)) throw error;
        await delay(FORBIDDEN_RETRY_DELAY_MS, undefined, { signal });
        return downloadStream(url, { signal });
    }
}

/**
 * Passes a source's body through, remembering an error reading it, so a source that breaks off mid-transfer is told
 * apart from storage that fails to take it.
 */
function watchSource(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const watched: { stream?: ReadableStream<Uint8Array>; error?: unknown } = {};
    watched.stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const chunk = await reader.read();
                if (chunk.done) controller.close();
                else controller.enqueue(chunk.value);
            } catch (error) {
                watched.error = error;
                controller.error(error);
            }
        },
        cancel: (reason) => reader.cancel(reason),
    });
    return watched as { stream: ReadableStream<Uint8Array>; error?: unknown };
}

/**
 * Downloads one URL into storage under an immutable v3 key and leaves its File row in `UPLOADED`. A refusal keeps its
 * status and a source that cannot be reached or breaks off is a SourceTransferError; storage errors stay as they are.
 */
async function fetchUrl(ctx: ReconcileContext, sourceUrl: string) {
    let response: Response | null;
    try {
        response = await openSource(sourceUrl, ctx.signal);
    } catch (error) {
        if (ctx.signal.aborted || error instanceof DownloadStatusError || error instanceof BlockedUrlError) throw error;
        throw new SourceTransferError(error);
    }
    if (!response?.body) throw new SourceTransferError(new Error(`Download of ${sourceUrl} returned no body`));

    const size = getBodyLength(response) ?? null;
    const body = watchSource(response.body);
    let resolved: { mimeType: string; extension: string; body: ReadableStream<Uint8Array> };
    try {
        resolved = await resolveResponseFileType(response, sourceUrl, body.stream, ctx.signal);
    } catch (error) {
        if (!ctx.signal.aborted && body.error !== undefined) throw new SourceTransferError(body.error);
        throw error;
    }
    const pending = await createPendingFile(db, {
        bucket: env.S3_BUCKET,
        mimeType: resolved.mimeType,
        extension: resolved.extension,
        size,
    });
    try {
        await uploadToS3(pending.path, resolved.body, resolved.mimeType, env.S3_BUCKET, size ?? undefined, ctx.signal);
    } catch (error) {
        if (!ctx.signal.aborted && body.error !== undefined) throw new SourceTransferError(body.error);
        throw error;
    }
    ctx.signal.throwIfAborted();
    const uploaded = await markFileUploaded(db, pending.id);
    if (!uploaded) throw new Error(`File ${pending.id} left PENDING before download finished`);
    return uploaded;
}

/** Errors that are about one URL of a source, which another URL of it may get past. */
const isUrlFailure = (error: unknown) =>
    error instanceof DownloadStatusError || error instanceof BlockedUrlError || error instanceof SourceTransferError;

/**
 * Copies the file of a source copied from another media into a new file of its own, server side; null when that file
 * is gone, for instance because the media it belonged to was deleted for good since.
 */
async function copyFile(ctx: ReconcileContext, fileId: string) {
    const [source] = await db
        .select()
        .from(File)
        .where(and(eq(File.id, fileId), eq(File.status, FileStatus.ACTIVE)))
        .limit(1);
    if (!source) return null;
    return copyToNewFile({
        sourcePath: source.path,
        bucket: source.bucket,
        mimeType: source.mime_type,
        extension: source.extension || "bin",
        size: source.size,
        signal: ctx.signal,
    });
}

/**
 * Fetches a source into a new file. A copied source copies its file first: it is the archived content, which the
 * platform may no longer serve. Otherwise, or once that file is gone, it downloads from the first of its URLs that
 * works, in their order of preference: a URL that is refused, blocked, cannot be reached or breaks off gives way to
 * the next. When none works, the error is that of a URL a later attempt may get past, else the last one's; any other
 * error, such as storage failing, ends the attempt at once.
 */
async function fetchSource(ctx: ReconcileContext, source: SourceRow) {
    if (source.copy_file_id) {
        const copied = await copyFile(ctx, source.copy_file_id);
        if (copied) return copied;
        if (!source.source_urls) throw new CopySourceGoneError(source.copy_file_id);
    }
    const failures: unknown[] = [];
    for (const url of source.source_urls!) {
        try {
            return await fetchUrl(ctx, url);
        } catch (error) {
            if (ctx.signal.aborted || !isUrlFailure(error)) throw error;
            failures.push(error);
        }
    }
    throw failures.find((error) => classifySourceError(error).retryable) ?? failures.at(-1);
}

/**
 * Downloads and probes one original, then completes it unless the import replaced or removed it meanwhile. An original
 * that is not the kind the import declared is not admitted: its file stays UPLOADED for orphan cleanup and nothing of its probe is kept.
 * A copied upload declares no kind and is admitted as it is.
 */
async function downloadOriginal(ctx: ReconcileContext, media: MediaRow, original: OriginalRow): Promise<void> {
    const file = await fetchSource(ctx, original);
    const probe = await probeOriginal(file);
    const probed = kindOfProbe(probe);
    if (original.declared_kind && probed !== original.declared_kind) throw new KindMismatchError(original.declared_kind, probed);
    const uploaded = await uploadProbeFiles(probe);

    await db.transaction(async (tx) => {
        await lockPosts(tx, { mediaIds: [media.id] });
        const [current] = await tx
            .select({ id: MediaOriginal.id })
            .from(MediaOriginal)
            .where(and(eq(MediaOriginal.id, original.id), sameKeyAs(MediaOriginal, original)))
            .for("update");
        if (!current) return;
        await activateFile(tx, file.id);
        await completeOriginal(tx, media, original.id, file.id, uploaded, ctx.priority);
        await refreshMediaSyncStatus(tx, [media.id]);
        await ctx.fence(tx);
    });
}

/** Downloads or copies one caption and converts it to WebVTT, keeping the fetched file as its source. */
async function downloadCaption(ctx: ReconcileContext, media: MediaRow, caption: CaptionRow): Promise<void> {
    const file = await fetchSource(ctx, caption);
    const vttFileId = await uploadVtt(await convertToVtt(file));

    await db.transaction(async (tx) => {
        await lockPosts(tx, { mediaIds: [media.id] });
        const [current] = await tx
            .select({ id: MediaCaption.id, is_default: MediaCaption.is_default })
            .from(MediaCaption)
            .where(and(eq(MediaCaption.id, caption.id), sameKeyAs(MediaCaption, caption)))
            .for("update");
        if (!current) return;
        await activateFile(tx, file.id);
        await activateFile(tx, vttFileId);
        await tx
            .update(MediaCaption)
            .set({
                source_file_id: file.id,
                vtt_file_id: vttFileId,
                copy_file_id: null,
                status: SyncStatus.COMPLETED,
                ...NO_SOURCE_ERROR,
                update_time: Temporal.Now.instant(),
            })
            .where(eq(MediaCaption.id, caption.id));
        if (current.is_default) await makeDefaultCaption(tx, media.id, caption.id);
        await refreshMediaSyncStatus(tx, [media.id]);
        await ctx.fence(tx);
        await markChanged(tx, Aspect.MEDIA_CONTENT, [media.id], ctx.priority);
    });
}

/**
 * Downloads or copies the cover into storage and completes it, unless the import replaced its source meanwhile.
 */
async function downloadCover(ctx: ReconcileContext, media: MediaRow, cover: CoverRow): Promise<void> {
    const file = await fetchSource(ctx, cover);
    await db.transaction(async (tx) => {
        await lockPosts(tx, { mediaIds: [media.id] });
        const [current] = await tx
            .select({ id: MediaCover.id })
            .from(MediaCover)
            .where(and(eq(MediaCover.id, cover.id), sameKeyAs(MediaCover, cover)))
            .for("update");
        if (!current) return;
        await activateFile(tx, file.id);
        await tx
            .update(MediaCover)
            .set({
                file_id: file.id,
                copy_file_id: null,
                status: SyncStatus.COMPLETED,
                ...NO_SOURCE_ERROR,
                update_time: Temporal.Now.instant(),
            })
            .where(eq(MediaCover.id, current.id));
        await refreshMediaSyncStatus(tx, [media.id]);
        await ctx.fence(tx);
        await markChanged(tx, Aspect.MEDIA_COVER, [media.id], ctx.priority);
    });
}

/** Marks a source as downloading, unless the import gave it other URLs or it completed meanwhile. */
async function startSource(ctx: ReconcileContext, table: SourceTable, row: SourceRow) {
    await db.transaction(async (tx) => {
        await lockPosts(tx, { mediaIds: [ctx.subjectId] });
        await tx
            .update(table)
            .set({
                status: SyncStatus.IN_PROGRESS,
                update_time: Temporal.Now.instant(),
            })
            .where(and(eq(table.id, row.id), sameUrlsAs(table, row), ne(table.status, SyncStatus.COMPLETED)));
        await refreshMediaSyncStatus(tx, [ctx.subjectId]);
        await ctx.fence(tx);
    });
}

/**
 * Records the error of a download on its row, bound to the URLs it happened on: PENDING while it is retried, FAILED
 * when it is final. An import that gave the source other URLs meanwhile voids it.
 */
async function recordSourceError(ctx: ReconcileContext, table: SourceTable, row: SourceRow, error: SourceError) {
    await db.transaction(async (tx) => {
        await lockPosts(tx, { mediaIds: [ctx.subjectId] });
        await tx
            .update(table)
            .set({
                status: error.retryable ? SyncStatus.PENDING : SyncStatus.FAILED,
                last_error: error.message,
                error_kind: error.kind,
                error_source_urls: row.source_urls,
                update_time: Temporal.Now.instant(),
            })
            .where(and(eq(table.id, row.id), sameUrlsAs(table, row), ne(table.status, SyncStatus.COMPLETED)));
        await refreshMediaSyncStatus(tx, [ctx.subjectId]);
        await ctx.fence(tx);
    });
}

const failedMedia = (libraryIds: readonly string[]) =>
    and(
        inArray(Media.library_id, [...libraryIds]),
        eq(Media.delete_status, DeleteStatus.ACTIVE),
        isNull(Media.recycle_time),
        eq(Media.sync_status, SyncStatus.FAILED),
    );

const SOURCE_TABLES = [MediaOriginal, MediaCaption, MediaCover] as const;

/**
 * `download`: fetches the sources of a media into storage, downloading imported ones and copying those copied from
 * another media: its originals, which are probed, its captions, which are converted to WebVTT, and its cover. Every write to a source refreshes the status of the media and its post
 * (refreshMediaSyncStatus). Content and cover changes are reported as they land, which queues the previews.
 */
export const downloadPipeline: SubjectPipelineHandler = {
    // A run may take up to two hours; without a limit, slow downloads could fill every slot of the worker.
    concurrency: 4,
    // A large source takes a long time on a slow link; one that stalls fails the idle read timeout long before this.
    timeoutMs: 2 * 60 * 60_000,

    async reconcile(ctx) {
        const [media] = await db.select().from(Media).where(activeMedia(ctx.subjectId)).limit(1);
        if (!media) return { kind: "done" };

        const [originals, captions, covers] = await Promise.all([
            db
                .select()
                .from(MediaOriginal)
                .where(and(eq(MediaOriginal.media_id, media.id), pendingSource(MediaOriginal)))
                .orderBy(asc(MediaOriginal.create_time)),
            db
                .select()
                .from(MediaCaption)
                .where(and(eq(MediaCaption.media_id, media.id), pendingSource(MediaCaption)))
                .orderBy(asc(MediaCaption.create_time)),
            db
                .select()
                .from(MediaCover)
                .where(and(eq(MediaCover.media_id, media.id), pendingSource(MediaCover))),
        ]);

        // A final error ends its source FAILED at once and the others still run; one that may pass later retries the media.
        let retry: ReconcileResult | undefined;
        const attempt = async (table: SourceTable, row: SourceRow, download: () => Promise<void>) => {
            await startSource(ctx, table, row);
            try {
                await download();
            } catch (error) {
                if (ctx.signal.aborted) throw error;
                const sourceError = classifySourceError(error);
                await recordSourceError(ctx, table, row, sourceError);
                if (sourceError.retryable)
                    retry ??= {
                        kind: "retry",
                        error: sourceError.message,
                        errorKind: sourceError.kind,
                    };
            }
        };
        for (const original of originals) await attempt(MediaOriginal, original, () => downloadOriginal(ctx, media, original));
        for (const caption of captions) await attempt(MediaCaption, caption, () => downloadCaption(ctx, media, caption));
        for (const cover of covers) await attempt(MediaCover, cover, () => downloadCover(ctx, media, cover));
        if (retry) return retry;

        // Also settles a media queued with nothing left to download, such as one an import changed.
        await db.transaction(async (tx) => {
            await refreshMediaSyncStatus(tx, [media.id]);
            await ctx.fence(tx);
        });
        return { kind: "done" };
    },

    /**
     * Fails the sources still waiting for a download, which fails the media, so scans leave them until a retry or a new
     * URL. A source keeps the error its own last attempt recorded; one without takes the run's.
     */
    async recordFailure(tx, { subjectId: mediaId, error, errorKind }) {
        await lockPosts(tx, { mediaIds: [mediaId] });
        const [media] = await tx.select({ id: Media.id }).from(Media).where(activeMedia(mediaId)).limit(1);
        if (!media) return;
        for (const table of SOURCE_TABLES) {
            await tx
                .update(table)
                .set({
                    status: SyncStatus.FAILED,
                    last_error: sql`coalesce(${table.last_error}, ${error})`,
                    error_kind: sql`coalesce(${table.error_kind}, ${errorKind ?? SourceErrorKind.INTERNAL}::source_error_kind)`,
                    error_source_urls: sql`${table.source_urls}`,
                    update_time: Temporal.Now.instant(),
                })
                .where(and(eq(table.media_id, mediaId), pendingSource(table)));
        }
        await refreshMediaSyncStatus(tx, [mediaId]);
    },

    /** A media is retried by its main error kind, which is retryable only when every failure under it is (9.2). */
    retryable(kind, targeted) {
        return kind !== null && (retryableKinds(targeted) as readonly string[]).includes(kind);
    },

    /** A media is retried when one of its sources failed for a retryable reason; the others fail it again anyway. */
    async resetFailures(tx, mediaIds, targeted) {
        await lockPosts(tx, { mediaIds });
        const retried = await resetRetryableSources(tx, mediaIds, targeted);
        await refreshMediaSyncStatus(tx, retried);
        return retried;
    },

    async scanPage(libraryId, cursor, limit) {
        const conditions = [eq(Media.library_id, libraryId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)];
        if (cursor) conditions.push(gt(Media.id, cursor));
        const page = await db
            .select({ id: Media.id })
            .from(Media)
            .where(and(...conditions))
            .orderBy(asc(Media.id))
            .limit(limit);
        if (page.length === 0) return { subjectIds: [], nextCursor: null };

        const pending = await db
            .select({ id: Media.id })
            .from(Media)
            .where(
                and(
                    inArray(
                        Media.id,
                        page.map((media) => media.id),
                    ),
                    or(
                        ...SOURCE_TABLES.map((table) =>
                            exists(
                                db
                                    .select({ id: table.id })
                                    .from(table)
                                    .where(and(eq(table.media_id, Media.id), pendingSource(table))),
                            ),
                        ),
                    ),
                ),
            );
        return {
            subjectIds: pending.map((media) => media.id),
            nextCursor: page.length === limit ? page[page.length - 1]!.id : null,
        };
    },

    async countFailures(libraryIds) {
        if (libraryIds.length === 0) return new Map();
        const rows = await db
            .select({
                libraryId: Media.library_id,
                count: sql<number>`count(*)::int`,
            })
            .from(Media)
            .where(failedMedia(libraryIds))
            .groupBy(Media.library_id);
        return new Map(rows.map((row) => [row.libraryId, row.count]));
    },

    /**
     * A failed media is listed with its main error kind (9.2) and the error of its most recently failed source of that
     * kind, where the failure is kept (4.4).
     */
    async listFailures(libraryId, limit) {
        const query = db
            .select({ subjectId: Media.id, time: Media.update_time, ...failedMediaColumns() })
            .from(Media)
            .leftJoin(Post, eq(Post.id, Media.post_id))
            .where(failedMedia([libraryId]))
            .orderBy(desc(Media.update_time), asc(Media.id))
            .$dynamic();
        const medias = limit === undefined ? await query : await query.limit(limit);
        const ids = medias.map((media) => media.subjectId);
        const sources =
            ids.length === 0
                ? []
                : (
                      await Promise.all(
                          SOURCE_TABLES.map((table) =>
                              db
                                  .select({
                                      mediaId: table.media_id,
                                      error: table.last_error,
                                      kind: table.error_kind,
                                      time: table.update_time,
                                  })
                                  .from(table)
                                  .where(and(inArray(table.media_id, ids), hasSource(table), eq(table.status, SyncStatus.FAILED))),
                          ),
                      )
                  )
                      .flat()
                      .sort((a, b) => Temporal.Instant.compare(b.time, a.time));
        return medias.map((media) => {
            const own = sources.filter((source) => source.mediaId === media.subjectId);
            const kind = mainErrorKind(own.map((source) => source.kind!));
            return {
                subjectId: media.subjectId,
                time: media.time,
                ...failedMediaSubject(media),
                kind,
                error: own.find((source) => source.kind === kind)?.error ?? "",
            };
        });
    },
};
