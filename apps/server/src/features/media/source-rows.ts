/**
 * Shared state rules of source rows, the files `download` fetches: the originals, captions and cover of a media, and
 * the inline images and the cover of a post (docs/ingest.md "Source row state"). An error on a row belongs to the URLs it happened on.
 */
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
    DeleteStatus,
    InlineImage,
    Media,
    MediaCaption,
    MediaCover,
    MediaOriginal,
    PostCover,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import type { DbClient } from "@/global/db";

/** A table holding the source row columns: one per subject kind of `download`. */
export type SourceTable = typeof MediaOriginal | typeof MediaCaption | typeof MediaCover | typeof InlineImage | typeof PostCover;

/**
 * Rows the download pipeline fetches: imported ones, with URLs, and copies of another media's file (a context post copied
 * into another library), which may have no URL. Uploads have neither and never hold a media back.
 */
export function hasSource(table: SourceTable): SQL {
    return or(isNotNull(table.source_urls), isNotNull(table.copy_file_id))!;
}

/**
 * A source still waiting for its download or copy. A FAILED one failed on its current URLs and waits for new URLs or a
 * retry, which make it PENDING again (docs/ingest.md "Source row state"). Written out in SQL, as is `failedSource`, so
 * the partial indexes declared with the same expressions (`sourceIndexes`) can be proven to cover the queries.
 */
export function needsDownload(table: SourceTable): SQL {
    return sql`(${table.source_urls} IS NOT NULL OR ${table.copy_file_id} IS NOT NULL) AND ${table.status} IN ('PENDING', 'IN_PROGRESS')`;
}

/** A source whose download failed for good on its current URLs. */
export function failedSource(table: SourceTable): SQL {
    return sql`(${table.source_urls} IS NOT NULL OR ${table.copy_file_id} IS NOT NULL) AND ${table.status} = 'FAILED'`;
}

/** Clears the error of a source row. */
export const NO_SOURCE_ERROR = { last_error: null, error_kind: null, error_source_urls: null } as const;

/** Whether two URL lists are the same: the same URLs in the same order of preference. */
export function sameUrls(a: readonly string[] | null, b: readonly string[] | null): boolean {
    if (a === null || b === null) return a === b;
    return a.length === b.length && a.every((url, index) => url === b[index]);
}

/**
 * What an import offering `urls` for a source the media already has writes on its row, and whether the source needs a
 * download. New URLs void the error of the old ones, so a source not yet downloaded starts over on them; the same URLs
 * leave a FAILED source failed until a retry.
 */
export function refreshSource(current: { status: SyncStatus; source_urls: string[] | null }, urls: string[]) {
    const completed = current.status === SyncStatus.COMPLETED;
    if (sameUrls(current.source_urls, urls)) {
        return { values: {}, pending: current.status === SyncStatus.PENDING || current.status === SyncStatus.IN_PROGRESS };
    }
    if (completed) return { values: { source_urls: urls }, pending: false };
    return { values: { source_urls: urls, status: SyncStatus.PENDING, ...NO_SOURCE_ERROR }, pending: true };
}

/** Error kinds any retry may get past; the others need a new URL or a fix to the source (5). */
const RETRYABLE_KINDS = [SourceErrorKind.NETWORK, SourceErrorKind.INTERNAL];

/**
 * A retry the user aims at chosen sources also tries a link the platform refused once more: a 403 is only a guess at an
 * expired link, and one more request costs little (9.1). Bulk retries leave such links to the post being shared again.
 */
const TARGETED_RETRYABLE_KINDS = [...RETRYABLE_KINDS, SourceErrorKind.SOURCE_UNAVAILABLE];

/** The error kinds a retry may get past; `targeted` when the user aims it at chosen sources rather than all of them. */
export function retryableKinds(targeted: boolean): readonly SourceErrorKind[] {
    return targeted ? TARGETED_RETRYABLE_KINDS : RETRYABLE_KINDS;
}

/** Whether a retry may get an imported source past its failure: it failed, for a retryable reason. */
export function isRetryable(
    row: { source_urls: string[] | null; copy_file_id: string | null; status: SyncStatus; error_kind: SourceErrorKind | null },
    targeted: boolean,
): boolean {
    return (
        (row.source_urls !== null || row.copy_file_id !== null) &&
        row.status === SyncStatus.FAILED &&
        row.error_kind !== null &&
        retryableKinds(targeted).includes(row.error_kind)
    );
}

/**
 * Puts the rows `ids` of a source table that failed for a retryable reason back to PENDING, for the next download.
 * Returns the ids of those rows.
 */
export async function resetRetryableRows(
    client: DbClient,
    table: SourceTable,
    ids: readonly string[],
    targeted: boolean,
): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await client
        .update(table)
        .set({ status: SyncStatus.PENDING, ...NO_SOURCE_ERROR, update_time: Temporal.Now.instant() })
        .where(and(inArray(table.id, [...ids]), failedSource(table), inArray(table.error_kind, [...retryableKinds(targeted)])))
        .returning({ id: table.id });
    return rows.map((row) => row.id);
}

/**
 * Error kinds from the one that most needs the user to the one most likely to pass on its own (9.2). A final kind comes
 * first, as no retry gets past it; sharing the post again refreshes every URL of the post, so SOURCE_UNAVAILABLE leads.
 * Hence the main kind of a media is retryable only when every error on it is.
 */
const ERROR_KIND_PRIORITY = [
    SourceErrorKind.SOURCE_UNAVAILABLE,
    SourceErrorKind.KIND_MISMATCH,
    SourceErrorKind.UNREADABLE,
    SourceErrorKind.INTERNAL,
    SourceErrorKind.NETWORK,
];

/** The kind that sums up several errors, by ERROR_KIND_PRIORITY; null when there are none. */
export function mainErrorKind(kinds: Iterable<SourceErrorKind>): SourceErrorKind | null {
    const present = new Set(kinds);
    return ERROR_KIND_PRIORITY.find((kind) => present.has(kind)) ?? null;
}

/**
 * The main error kind of each of `mediaIds` that has an error on an imported source, failed or being retried. Read when
 * needed and never stored: the failure stays on its source row (4.4).
 */
export async function loadMainErrorKinds(client: DbClient, mediaIds: readonly string[]): Promise<Map<string, SourceErrorKind>> {
    if (mediaIds.length === 0) return new Map();
    const kinds = new Map<string, SourceErrorKind[]>();
    for (const table of [MediaOriginal, MediaCaption, MediaCover]) {
        const rows = await client
            .select({ mediaId: table.media_id, kind: table.error_kind })
            .from(table)
            .where(and(inArray(table.media_id, [...mediaIds]), hasSource(table), isNotNull(table.error_kind)));
        for (const row of rows) kinds.set(row.mediaId, [...(kinds.get(row.mediaId) ?? []), row.kind!]);
    }
    return new Map([...kinds].map(([mediaId, list]) => [mediaId, mainErrorKind(list)!]));
}

/**
 * The main error kind of each of `postIds` over its active media, its inline images and its cover, by the same rule as
 * a media's.
 */
export async function loadPostErrorKinds(client: DbClient, postIds: readonly string[]): Promise<Map<string, SourceErrorKind>> {
    if (postIds.length === 0) return new Map();
    const images = [];
    for (const table of [InlineImage, PostCover]) {
        images.push(
            ...(await client
                .select({ postId: table.post_id, kind: table.error_kind })
                .from(table)
                .where(and(inArray(table.post_id, [...postIds]), isNotNull(table.error_kind)))),
        );
    }
    const medias = await client
        .select({ id: Media.id, postId: Media.post_id })
        .from(Media)
        .where(and(inArray(Media.post_id, [...postIds]), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)));
    const byMedia = await loadMainErrorKinds(
        client,
        medias.map((media) => media.id),
    );
    const kinds = new Map<string, SourceErrorKind[]>();
    const add = (postId: string, kind: SourceErrorKind) => kinds.set(postId, [...(kinds.get(postId) ?? []), kind]);
    for (const media of medias) {
        const kind = byMedia.get(media.id);
        if (kind) add(media.postId!, kind);
    }
    for (const image of images) add(image.postId, image.kind!);
    return new Map([...kinds].map(([postId, list]) => [postId, mainErrorKind(list)!]));
}
