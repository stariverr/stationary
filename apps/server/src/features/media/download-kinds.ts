/**
 * The media kinds of `download` (docs/job_queue.md "Subject kinds"): originals, caption files and the cover of a media,
 * one run per row. Their owner is the media, and through it the post.
 */
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { DeleteStatus, Media, MediaCaption, MediaCover, MediaOriginal, Post, SyncStatus } from "@/db/schema";
import type { DownloadKind, SourceRow } from "@/features/ingest/download-kinds";
import { KindMismatchError } from "@/features/ingest/source-errors";
import { db, type Transaction } from "@/global/db";
import { Aspect } from "@/infra/queue/pipelines";
import type { Change } from "@/infra/queue/types";
import { convertToVtt, makeDefaultCaption, uploadVtt } from "./captions";
import type { Owners } from "./composition";
import { failedMediaColumns, failedMediaSubject } from "./failure-subject";
import { completeOriginal, kindOfProbe, uploadProbeFiles, type UploadedProbe } from "./originals";
import { probeOriginal } from "./probe";
import { failedSource, needsDownload, NO_SOURCE_ERROR } from "./source-rows";
import { activateFile } from "./storage";

type MediaSourceTable = typeof MediaOriginal | typeof MediaCaption | typeof MediaCover;
type MediaKindName = "media_original" | "media_caption" | "media_cover";

export interface MediaSourceRow extends SourceRow {
    readonly media_id: string;
    /** The import's stable key for the source; null for an upload being copied. */
    readonly source_key: string | null;
}

/** Media that are neither deleted nor in the trash; the rows of other media are left alone. */
const liveMedia = and(eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time))!;

/**
 * A media's content settles when no original or cover of it waits for a download any more: then its previews and
 * descriptions are made once, from all its files (docs/job_queue.md "Owners and sync status"). Called in the transaction
 * that completed or failed one of them, which holds the media's lock, so of two files finishing at once only the
 * second sees the media settled.
 */
async function contentSettled(tx: Transaction, { mediaIds = [] }: Owners): Promise<Change[]> {
    if (mediaIds.length === 0) return [];
    const waiting = new Set<string>();
    for (const table of [MediaOriginal, MediaCover]) {
        const rows = await tx
            .select({ mediaId: table.media_id })
            .from(table)
            .where(and(inArray(table.media_id, [...mediaIds]), needsDownload(table)));
        for (const row of rows) waiting.add(row.mediaId);
    }
    const settled = mediaIds.filter((id) => !waiting.has(id));
    return settled.length > 0 ? [{ aspect: Aspect.MEDIA_CONTENT, ids: settled }] : [];
}

interface Steps<Prepared> {
    prepare: DownloadKind<MediaSourceRow, Prepared>["prepare"];
    commit: DownloadKind<MediaSourceRow, Prepared>["commit"];
    /** Whether the media's content waits for this kind of row (originals and the cover do, captions do not). */
    content: boolean;
}

/** What every media kind shares: the owner is the media named by `media_id`, live while the media is. */
function mediaKind<Prepared>(
    subjectKind: MediaKindName,
    table: MediaSourceTable,
    steps: Steps<Prepared>,
): DownloadKind<MediaSourceRow, Prepared> {
    const columns = {
        id: table.id,
        media_id: table.media_id,
        source_urls: table.source_urls,
        source_key: table.source_key,
        copy_file_id: table.copy_file_id,
    };
    const inLibraries = (libraryIds: readonly string[]) => and(inArray(Media.library_id, [...libraryIds]), liveMedia);

    return {
        table,
        sourceAspect: `${subjectKind}.source` as Aspect,

        async load(id) {
            const [row] = await db
                .select(columns)
                .from(table)
                .innerJoin(Media, eq(Media.id, table.media_id))
                .where(and(eq(table.id, id), liveMedia, needsDownload(table)))
                .limit(1);
            return row ?? null;
        },

        // A media keeps a source by its key across new URLs; a new key is another source (docs/ingest.md "Source row state").
        sameSource: (row) => (row.source_key === null ? isNull(table.source_key) : eq(table.source_key, row.source_key)),

        owners: (row) => ({ mediaIds: [row.media_id] }),

        async ownersOf(client, ids) {
            if (ids.length === 0) return { mediaIds: [] };
            const rows = await client
                .selectDistinct({ mediaId: table.media_id })
                .from(table)
                .where(inArray(table.id, [...ids]));
            return { mediaIds: rows.map((row) => row.mediaId) };
        },

        prepare: steps.prepare,
        commit: steps.commit,
        failed: (tx, owners) => (steps.content ? contentSettled(tx, owners) : Promise.resolve([])),

        async subjectsOf(client, { mediaIds = [] }, which) {
            if (mediaIds.length === 0) return [];
            const rows = await client
                .select({ id: table.id })
                .from(table)
                .where(and(inArray(table.media_id, [...mediaIds]), which === "pending" ? needsDownload(table) : undefined))
                .orderBy(asc(table.id));
            return rows.map((row) => row.id);
        },

        async scanPage(libraryId, cursor, limit) {
            const rows = await db
                .select({ id: table.id })
                .from(table)
                .innerJoin(Media, eq(Media.id, table.media_id))
                .where(and(inLibraries([libraryId]), needsDownload(table), cursor ? gt(table.id, cursor) : undefined))
                .orderBy(asc(table.id))
                .limit(limit);
            return {
                subjectIds: rows.map((row) => row.id),
                nextCursor: rows.length === limit ? rows[rows.length - 1]!.id : null,
            };
        },

        async countFailures(libraryIds) {
            if (libraryIds.length === 0) return new Map();
            const rows = await db
                .select({ libraryId: Media.library_id, count: sql<number>`count(*)::int` })
                .from(table)
                .innerJoin(Media, eq(Media.id, table.media_id))
                .where(and(inLibraries(libraryIds), failedSource(table)))
                .groupBy(Media.library_id);
            return new Map(rows.map((row) => [row.libraryId, row.count]));
        },

        async listFailures(libraryId, limit) {
            const query = db
                .select({
                    subjectId: table.id,
                    error: table.last_error,
                    kind: table.error_kind,
                    time: table.update_time,
                    ...failedMediaColumns(),
                })
                .from(table)
                .innerJoin(Media, eq(Media.id, table.media_id))
                .leftJoin(Post, eq(Post.id, Media.post_id))
                .where(and(inLibraries([libraryId]), failedSource(table)))
                .orderBy(desc(table.update_time), asc(table.id))
                .$dynamic();
            const rows = limit === undefined ? await query : await query.limit(limit);
            return rows.map((row) => ({
                subjectKind,
                subjectId: row.subjectId,
                kind: row.kind,
                time: row.time,
                error: row.error ?? "",
                ...failedMediaSubject(row),
            }));
        },
    };
}

/**
 * An original is probed and checked against the kind the import declared before it is admitted: one that is not is
 * not completed, its file stays UPLOADED for orphan cleanup and nothing of its probe is kept. A copied upload declares
 * no kind and is admitted as it is.
 */
const original = mediaKind<UploadedProbe>("media_original", MediaOriginal, {
    content: true,
    async prepare(_ctx, row, file) {
        const [declared] = await db
            .select({ kind: MediaOriginal.declared_kind })
            .from(MediaOriginal)
            .where(eq(MediaOriginal.id, row.id))
            .limit(1);
        const probe = await probeOriginal(file);
        const probed = kindOfProbe(probe);
        if (declared?.kind && probed !== declared.kind) throw new KindMismatchError(declared.kind, probed);
        return uploadProbeFiles(probe);
    },
    async commit(tx, row, fileId, probe) {
        const [media] = await tx.select({ id: Media.id, type: Media.type }).from(Media).where(eq(Media.id, row.media_id));
        await completeOriginal(tx, media!, row.id, fileId, probe);
        return contentSettled(tx, { mediaIds: [row.media_id] });
    },
});

/** A caption file is converted to WebVTT, keeping the fetched file as its source. No pipeline reads captions. */
const caption = mediaKind<string>("media_caption", MediaCaption, {
    content: false,
    prepare: async (_ctx, _row, file) => uploadVtt(await convertToVtt(file)),
    async commit(tx, row, fileId, vttFileId) {
        const [current] = await tx.select({ is_default: MediaCaption.is_default }).from(MediaCaption).where(eq(MediaCaption.id, row.id));
        await activateFile(tx, vttFileId);
        await tx
            .update(MediaCaption)
            .set({
                source_file_id: fileId,
                vtt_file_id: vttFileId,
                copy_file_id: null,
                status: SyncStatus.COMPLETED,
                ...NO_SOURCE_ERROR,
                update_time: Temporal.Now.instant(),
            })
            .where(eq(MediaCaption.id, row.id));
        if (current?.is_default) await makeDefaultCaption(tx, row.media_id, row.id);
        return [];
    },
});

/** An imported cover is stored as it is. */
const cover = mediaKind<null>("media_cover", MediaCover, {
    content: true,
    prepare: async () => null,
    async commit(tx, row, fileId) {
        await tx
            .update(MediaCover)
            .set({
                file_id: fileId,
                copy_file_id: null,
                status: SyncStatus.COMPLETED,
                ...NO_SOURCE_ERROR,
                update_time: Temporal.Now.instant(),
            })
            .where(eq(MediaCover.id, row.id));
        return contentSettled(tx, { mediaIds: [row.media_id] });
    },
});

export const mediaDownloadKinds: Record<MediaKindName, DownloadKind> = {
    media_original: original,
    media_caption: caption,
    media_cover: cover,
};
