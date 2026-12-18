import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
    DeleteStatus,
    File as DbFile,
    FileStatus,
    Media,
    MediaCover,
    MediaPreview,
    MediaType,
    Post,
    PostCoverPreview,
    PreviewSize,
    SyncStatus,
} from "@/db/schema";
import { db } from "@/global/db";
import { Aspect } from "@/infra/queue/pipelines";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { MEDIA_RECIPE_VERSION, PREVIEW_PROFILES } from "@/lib/utils/preview_profiles";
import { COVER_MEDIA_TYPES } from "@/lib/validation/media-composition";
import { failedMediaColumns, failedMediaSubject } from "./failure-subject";
import { loadOriginalFiles, type OriginalFile } from "./originals";
import type { PreviewKind, PreviewSource } from "./preview-kinds";

/** Media types whose previews come from their content when they have no cover. Audio and PDF have no renderable content yet. */
const CONTENT_PREVIEW_TYPES: ReadonlySet<MediaType> = new Set([MediaType.IMAGE, MediaType.LIVE_PHOTO, MediaType.VIDEO]);

/** Content formats the renderer cannot decode; a media with nothing else gets no preview. */
const UNRENDERABLE_EXTENSIONS = new Set(["jxl"]);

type StoredFile = Pick<typeof DbFile.$inferSelect, "id" | "path" | "bucket">;

/** A content file the renderer can decode: an image or video original, completed and in a known format. */
interface ContentFile {
    kind: "IMAGE" | "VIDEO";
    file: OriginalFile["file"];
}

/** The originals a preview can be rendered from. */
function contentFiles(originals: readonly OriginalFile[]): ContentFile[] {
    return originals.flatMap(({ kind, file }) => (kind === "IMAGE" || kind === "VIDEO" ? [{ kind, file }] : []));
}

/** The content a preview is rendered from: renderable formats first, then an image before a video (a live photo's still). */
export function pickContentSource(contents: readonly ContentFile[]): PreviewSource | null {
    const rank = (content: ContentFile) =>
        (UNRENDERABLE_EXTENSIONS.has((content.file.extension || "").toLowerCase()) ? 2 : 0) + (content.kind === "IMAGE" ? 0 : 1);
    const best = [...contents].sort((a, b) => rank(a) - rank(b))[0];
    if (!best) return null;
    return {
        fileId: best.file.id,
        path: best.file.path,
        bucket: best.file.bucket,
        renderAs: best.kind === "VIDEO" ? MediaType.VIDEO : MediaType.IMAGE,
    };
}

/** What a media's previews are rendered from: its completed cover, else (for visual media) its content. */
export function previewSourceOf(type: MediaType, cover: StoredFile | null, contents: readonly ContentFile[]): PreviewSource | null {
    if (cover && COVER_MEDIA_TYPES.has(type)) {
        return { fileId: cover.id, path: cover.path, bucket: cover.bucket, renderAs: MediaType.IMAGE };
    }
    return CONTENT_PREVIEW_TYPES.has(type) ? pickContentSource(contents) : null;
}

/** Media that are neither deleted nor in the trash. */
const liveMedia = and(eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time))!;

/** Live media failing to render, by library. */
const failedPreviews = (libraryIds: readonly string[]) =>
    and(inArray(Media.library_id, [...libraryIds]), liveMedia, isNotNull(MediaPreview.last_error));

/**
 * The `media` kind of `preview` (docs/media.md "Previews"): three sizes of a media, rendered from its cover or its
 * content. AI work reads the large one, so every run reports `media.preview` once it ends.
 */
export const mediaPreviewKind: PreviewKind<PreviewSize> = {
    table: MediaPreview,
    subject: MediaPreview.media_id,
    profiles: PREVIEW_PROFILES,
    recipeVersion: MEDIA_RECIPE_VERSION,
    contentAspect: Aspect.MEDIA_CONTENT,
    output: Aspect.MEDIA_PREVIEW,

    async sources(client, ids) {
        if (ids.length === 0) return new Map();
        const mediaRows = await client
            .select({ id: Media.id, type: Media.type })
            .from(Media)
            .where(and(inArray(Media.id, [...ids]), liveMedia));
        const mediaIds = mediaRows.map((media) => media.id);
        if (mediaIds.length === 0) return new Map();
        const [covers, originalsByMedia] = await Promise.all([
            client
                .select({ mediaId: MediaCover.media_id, file: { id: DbFile.id, path: DbFile.path, bucket: DbFile.bucket } })
                .from(MediaCover)
                .innerJoin(DbFile, and(eq(DbFile.id, MediaCover.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
                .where(and(inArray(MediaCover.media_id, mediaIds), eq(MediaCover.status, SyncStatus.COMPLETED))),
            loadOriginalFiles(client, mediaIds),
        ]);
        return new Map(
            mediaRows.map((media) => {
                const cover = covers.find((row) => row.mediaId === media.id)?.file ?? null;
                return [media.id, previewSourceOf(media.type, cover, contentFiles(originalsByMedia.get(media.id) ?? []))];
            }),
        );
    },

    async page(libraryId, cursor, limit) {
        const rows = await db
            .select({ id: Media.id })
            .from(Media)
            .where(and(eq(Media.library_id, libraryId), liveMedia, cursor ? gt(Media.id, cursor) : undefined))
            .orderBy(asc(Media.id))
            .limit(limit);
        return rows.map((row) => row.id);
    },

    inLibrary: (client, libraryId) => sql`${client.select({ id: Media.id }).from(Media).where(eq(Media.library_id, libraryId))}`,

    subjectsOf: async (_client, { mediaIds = [] }) => [...mediaIds],

    async countFailures(libraryIds) {
        if (libraryIds.length === 0) return new Map();
        const rows = await db
            .select({ libraryId: Media.library_id, count: sql<number>`count(DISTINCT ${Media.id})::int` })
            .from(MediaPreview)
            .innerJoin(Media, eq(Media.id, MediaPreview.media_id))
            .where(failedPreviews(libraryIds))
            .groupBy(Media.library_id);
        return new Map(rows.map((row) => [row.libraryId, row.count]));
    },

    async listFailures(libraryId, limit) {
        const latest = db
            .selectDistinctOn([Media.id], {
                subjectId: Media.id,
                error: MediaPreview.last_error,
                time: MediaPreview.update_time,
                ...failedMediaColumns(),
            })
            .from(MediaPreview)
            .innerJoin(Media, eq(Media.id, MediaPreview.media_id))
            .leftJoin(Post, eq(Post.id, Media.post_id))
            .where(failedPreviews([libraryId]))
            .orderBy(Media.id, desc(MediaPreview.update_time))
            .as("latest");
        const query = db.select().from(latest).orderBy(desc(latest.time), asc(latest.subjectId)).$dynamic();
        const rows = limit === undefined ? await query : await query.limit(limit);
        return rows.map((row) => ({
            subjectKind: "media" as const,
            subjectId: row.subjectId,
            time: row.time,
            error: row.error ?? "",
            ...failedMediaSubject(row),
        }));
    },
};

export interface PreviewImage {
    url: string;
    width: number;
    height: number;
}

export interface PreviewImages {
    small: PreviewImage | null;
    medium: PreviewImage | null;
    large: PreviewImage | null;
}

export const NO_PREVIEWS: PreviewImages = { small: null, medium: null, large: null };

/** The rendered previews of each media, for responses; every media id is in the map. */
export function loadPreviewImages(mediaIds: readonly string[]): Promise<Map<string, PreviewImages>> {
    return loadSizedPreviews(MediaPreview, MediaPreview.media_id, mediaIds);
}

/**
 * The rendered previews of each subject of a table of previews in the media sizes (a media's, or a post cover's, which
 * shares them), for responses; every id is in the map.
 */
export async function loadSizedPreviews(
    table: typeof MediaPreview | typeof PostCoverPreview,
    subject: typeof MediaPreview.media_id | typeof PostCoverPreview.post_cover_id,
    ids: readonly string[],
): Promise<Map<string, PreviewImages>> {
    const result = new Map<string, PreviewImages>(ids.map((id) => [id, { ...NO_PREVIEWS }]));
    if (ids.length === 0) return result;
    const rows = await db
        .select({ subjectId: subject, size: table.size, width: table.width, height: table.height, file: DbFile })
        .from(table)
        .innerJoin(DbFile, and(eq(DbFile.id, table.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
        .where(inArray(subject, [...ids]));
    for (const row of rows) {
        const images = result.get(row.subjectId);
        if (!images || row.width === null || row.height === null) continue;
        const key = row.size === PreviewSize.SMALL ? "small" : row.size === PreviewSize.MEDIUM ? "medium" : "large";
        images[key] = { url: buildCdnUrl(row.file.bucket, row.file.path), width: row.width, height: row.height };
    }
    return result;
}
