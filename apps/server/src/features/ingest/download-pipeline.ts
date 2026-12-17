import { setTimeout as delay } from "node:timers/promises";
import { and, eq, isNull, sql } from "drizzle-orm";
import { File, FileStatus, SourceErrorKind, SyncStatus } from "@/db/schema";
import { db, restartableTransaction, type Transaction } from "@/global/db";
import { env } from "@/global/env";
import { lockOwners, refreshOwners, type Owners } from "@/features/media/composition";
import { needsDownload, resetRetryableRows, retryableKinds } from "@/features/media/source-rows";
import { activateFile, copyToNewFile, createPendingFile, markFileUploaded } from "@/features/media/storage";
import { kindsOf } from "@/infra/queue/pipelines";
import type { PipelineFailure, ReconcileContext, SubjectPipelineHandler, SubjectRef } from "@/infra/queue/types";
import { BlockedUrlError } from "@/infra/url-fetch-guard";
import { DownloadStatusError, downloadStream, getBodyLength, resolveResponseFileType, uploadToS3 } from "@/lib/utils/media";
import { downloadKind, ownersOfSubjects, type DownloadKind, type FetchedFile, type SourceRow, type SourceTable } from "./download-kinds";
import { classifySourceError, CopySourceGoneError, SourceTransferError, type SourceError } from "./source-errors";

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
async function fetchSource(ctx: ReconcileContext, source: SourceRow): Promise<FetchedFile> {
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

/** Marks a source as downloading, unless the import gave it other URLs or it settled meanwhile. */
async function startSource(ctx: ReconcileContext, kind: DownloadKind, row: SourceRow, owners: Owners) {
    await restartableTransaction(async (tx) => {
        await lockOwners(tx, owners);
        await tx
            .update(kind.table)
            .set({ status: SyncStatus.IN_PROGRESS, update_time: Temporal.Now.instant() })
            .where(and(eq(kind.table.id, row.id), sameUrlsAs(kind.table, row), needsDownload(kind.table)));
        await refreshOwners(tx, owners);
        await ctx.fence(tx);
    });
}

/**
 * Completes a fetched and prepared source, unless the import replaced or removed it meanwhile; that change queues it
 * again. Its file then stays UPLOADED for orphan cleanup.
 */
async function completeSource(
    ctx: ReconcileContext,
    kind: DownloadKind,
    row: SourceRow,
    owners: Owners,
    file: FetchedFile,
    prepared: unknown,
) {
    await restartableTransaction(async (tx) => {
        await lockOwners(tx, owners);
        const [current] = await tx
            .select({ id: kind.table.id })
            .from(kind.table)
            .where(and(eq(kind.table.id, row.id), sameKeyAs(kind.table, row)))
            .for("update");
        if (!current) return;
        await activateFile(tx, file.id);
        const changes = await kind.commit(tx, row, file.id, prepared);
        await refreshOwners(tx, owners);
        await ctx.fence(tx, changes);
    });
}

/**
 * Records the error of a download on its row, bound to the URLs it happened on: PENDING while it is retried, FAILED
 * when it is final. An import that gave the source other URLs meanwhile voids it.
 */
async function recordSourceError(ctx: ReconcileContext, kind: DownloadKind, row: SourceRow, owners: Owners, error: SourceError) {
    await restartableTransaction(async (tx) => {
        await lockOwners(tx, owners);
        const recorded = await tx
            .update(kind.table)
            .set({
                status: error.retryable ? SyncStatus.PENDING : SyncStatus.FAILED,
                last_error: error.message,
                error_kind: error.kind,
                error_source_urls: row.source_urls,
                update_time: Temporal.Now.instant(),
            })
            .where(and(eq(kind.table.id, row.id), sameUrlsAs(kind.table, row), needsDownload(kind.table)))
            .returning({ id: kind.table.id });
        const changes = recorded.length > 0 && !error.retryable ? await kind.failed(tx, owners) : [];
        await refreshOwners(tx, owners);
        await ctx.fence(tx, changes);
    });
}

/**
 * Puts the rows of `subjects` that failed for a retryable reason back to PENDING, for the next download, and returns
 * them; the others stay failed. The caller reports them (reportSubjects).
 */
export async function retrySources(tx: Transaction, subjects: readonly SubjectRef[], targeted: boolean): Promise<SubjectRef[]> {
    const owners = await ownersOfSubjects(tx, subjects);
    await lockOwners(tx, owners);
    const retried: SubjectRef[] = [];
    for (const subjectKind of kindsOf("download")) {
        const ids = subjects.filter((subject) => subject.subjectKind === subjectKind).map((subject) => subject.subjectId);
        const reset = await resetRetryableRows(tx, downloadKind(subjectKind).table, ids, targeted);
        retried.push(...reset.map((row) => ({ subjectKind, subjectId: row.id })));
    }
    await refreshOwners(tx, owners);
    return retried;
}

/**
 * `download`: fetches one source row into storage per run (docs/job_queue.md "Pipelines are named for the work"),
 * downloading an imported file or copying one copied from another media, and completes it through its kind
 * (download-kinds.ts), or records the failure on that row alone. Every write to a row locks its owners first and
 * refreshes their sync status (docs/ingest.md "Source row state").
 */
export const downloadPipeline: SubjectPipelineHandler = {
    // A run may take up to two hours; without a limit, slow downloads could fill every slot of the worker. It covers
    // every kind: they all use the network.
    concurrency: 4,
    // A large source takes a long time on a slow link; one that stalls fails the idle read timeout long before this.
    timeoutMs: 2 * 60 * 60_000,

    async reconcile(ctx) {
        const kind = downloadKind(ctx.subjectKind);
        // Settled meanwhile, or its owner was deleted or put in the trash: restoring it reports the row again.
        const row = await kind.load(ctx.subjectId);
        if (!row) return { kind: "done" };
        const owners = kind.owners(row);

        await startSource(ctx, kind, row, owners);
        try {
            const file = await fetchSource(ctx, row);
            const prepared = await kind.prepare(ctx, row, file);
            await completeSource(ctx, kind, row, owners, file, prepared);
            return { kind: "done" };
        } catch (error) {
            if (ctx.signal.aborted) throw error;
            const sourceError = classifySourceError(error);
            await recordSourceError(ctx, kind, row, owners, sourceError);
            // A final error ends the row FAILED at once; one that may pass later backs off this row alone.
            if (!sourceError.retryable) return { kind: "done" };
            return { kind: "retry", error: sourceError.message, errorKind: sourceError.kind };
        }
    },

    /**
     * Fails a row still waiting for its download, so scans leave it until a retry or new URLs. It keeps the error its
     * own last attempt recorded; without one it takes the run's.
     */
    async recordFailure(tx, { subjectKind, subjectId, error, errorKind }) {
        const kind = downloadKind(subjectKind);
        const owners = await kind.ownersOf(tx, [subjectId]);
        await lockOwners(tx, owners);
        const failed = await tx
            .update(kind.table)
            .set({
                status: SyncStatus.FAILED,
                last_error: sql`coalesce(${kind.table.last_error}, ${error})`,
                error_kind: sql`coalesce(${kind.table.error_kind}, ${errorKind ?? SourceErrorKind.INTERNAL}::source_error_kind)`,
                error_source_urls: sql`${kind.table.source_urls}`,
                update_time: Temporal.Now.instant(),
            })
            .where(and(eq(kind.table.id, subjectId), needsDownload(kind.table)))
            .returning({ id: kind.table.id });
        if (failed.length === 0) return [];
        const changes = await kind.failed(tx, owners);
        await refreshOwners(tx, owners);
        return changes;
    },

    /** A row is retried by its error kind (docs/ingest.md "Repairs and views"). */
    retryable(kind, targeted) {
        return kind !== null && (retryableKinds(targeted) as readonly string[]).includes(kind);
    },

    resetFailures: retrySources,

    async scanPage(libraryId, cursor, limit, { subjectKind }) {
        return downloadKind(subjectKind).scanPage(libraryId, cursor, limit);
    },

    async countFailures(libraryIds) {
        const counts = new Map<string, number>();
        for (const subjectKind of kindsOf("download")) {
            for (const [libraryId, count] of await downloadKind(subjectKind).countFailures(libraryIds)) {
                counts.set(libraryId, (counts.get(libraryId) ?? 0) + count);
            }
        }
        return counts;
    },

    /** Every failed row of every kind, one per file, most recent first. */
    async listFailures(libraryId, limit) {
        const failures: PipelineFailure[] = [];
        for (const subjectKind of kindsOf("download")) failures.push(...(await downloadKind(subjectKind).listFailures(libraryId, limit)));
        failures.sort(
            (a, b) => (b.time && a.time ? Temporal.Instant.compare(b.time, a.time) : 0) || a.subjectId.localeCompare(b.subjectId),
        );
        return limit === undefined ? failures : failures.slice(0, limit);
    },
};
