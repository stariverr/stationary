/**
 * User edits of a media's type, originals, captions, cover and audio tracks (docs/media.md "av_stream", "media_caption",
 * 4, 10; docs/ingest.md "The sync never undoes the user's fixes", "Repairs and views"). New files come in as draft files of the library; they are probed
 * before anything is written, and every edit leaves a media that satisfies the composition rules, judged by the
 * probed kind of completed originals and the declared kind of the others.
 * An imported source the user deletes or replaces is excluded, so later imports do not bring it back. Each edit runs
 * in one transaction that locks the post first and refreshes the media's sync status last.
 */
import { and, eq } from "drizzle-orm";
import {
    AvFile,
    AvStream,
    AvStreamType,
    DeleteStatus,
    DraftFile,
    DraftFileStatus,
    File as DbFile,
    FileStatus,
    Media,
    MediaCaption,
    MediaCover,
    MediaOriginal,
    MediaType,
    SyncStatus,
} from "@/db/schema";
import { db, restartableTransaction, type Transaction } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { consumeDraftFile } from "@/features/import/draft-file";
import { DOWNLOAD_KINDS } from "@/features/ingest/download-kinds";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { getFileCategories } from "@/lib/utils/file";
import { CAPTION_MEDIA_TYPES, compositionError, COVER_MEDIA_TYPES } from "@/lib/validation/media-composition";
import {
    convertToVtt,
    deleteCaptions,
    deleteMediaCaptions,
    insertUploadedCaption,
    makeDefaultCaption,
    uploadVtt,
    type CaptionDeclaration,
} from "./captions";
import { lockOwners, refreshMediaSyncStatus } from "./composition";
import { CoverNotAllowedError, CoverService, type UploadedCoverFile } from "./cover";
import { FileActivationError, markFileUploaded } from "./storage";
import {
    deleteOriginals,
    insertUploadedOriginal,
    kindOfOriginal,
    kindOfProbe,
    loadOriginalStates,
    refreshAvSummary,
    removeOriginal,
    settleDefaultAudio,
    uploadProbeFiles,
    type OriginalKind,
    type OriginalState,
} from "./originals";
import { excludeSources, withValues, type SourceKind } from "./ownership";
import { probeOriginal, ProbeRejectedError } from "./probe";
import { Priority } from "@/infra/queue/policy";
import { isRetryable, NO_SOURCE_ERROR } from "./source-rows";

type MediaRow = typeof Media.$inferSelect;

export class MediaEditError extends Error {
    constructor(
        public readonly status: 400 | 404 | 409,
        message: string,
    ) {
        super(message);
        this.name = "MediaEditError";
    }
}

async function loadDraftFile(libraryId: string, draftFileId: string) {
    const [row] = await db
        .select({ draft: DraftFile, file: DbFile })
        .from(DraftFile)
        .innerJoin(DbFile, eq(DraftFile.file_id, DbFile.id))
        .where(and(eq(DraftFile.id, draftFileId), eq(DraftFile.library_id, libraryId), eq(DraftFile.status, DraftFileStatus.DRAFT)))
        .limit(1);
    if (!row) throw new MediaEditError(400, `Draft file ${draftFileId} is invalid or already consumed`);
    return row;
}

/**
 * Runs an edit of one media: locks its post, then the media (lockOwners), hands the edit the media as it is now, and
 * refreshes the sync status of the media and its post from the sources the edit left (docs/ingest.md "Source row state").
 */
function editMedia<T>(mediaId: string, edit: (tx: Transaction, media: MediaRow) => Promise<T>): Promise<T> {
    return restartableTransaction(async (tx) => {
        await lockOwners(tx, { mediaIds: [mediaId] });
        const [media] = await tx
            .select()
            .from(Media)
            .where(and(eq(Media.id, mediaId), eq(Media.delete_status, DeleteStatus.ACTIVE)));
        if (!media) throw new MediaEditError(404, "Media not found");
        const result = await edit(tx, media);
        await refreshMediaSyncStatus(tx, [mediaId]);
        return result;
    });
}

async function originalStates(tx: Transaction, mediaId: string): Promise<OriginalState[]> {
    return (await loadOriginalStates(tx, [mediaId])).get(mediaId) ?? [];
}

/** Why a media of `type` cannot be made of the given originals plus `added`, or null when it can. */
function compositionOf(type: MediaType, states: readonly OriginalState[], added: OriginalKind[] = []): string | null {
    const kinds = [...states.map(kindOfOriginal), ...added];
    if (kinds.includes(null)) return "An original is of no known kind";
    return compositionError(type, kinds as OriginalKind[]);
}

/**
 * Adds an original from a draft file, or replaces `replaces` with it; the media must stay well composed. A replaced
 * imported original is excluded, and the upload takes over its declarations (docs/ingest.md "The sync never undoes the user's fixes").
 */
export async function addOriginal(media: MediaRow, draftFileId: string, replaces?: string): Promise<string> {
    const { draft, file } = await loadDraftFile(media.library_id, draftFileId);
    let probe;
    try {
        probe = await probeOriginal(file);
    } catch (error) {
        if (error instanceof ProbeRejectedError) throw new MediaEditError(400, `${draft.original_name}: ${error.message}`);
        throw error;
    }
    const uploaded = await uploadProbeFiles(probe);

    return editMedia(media.id, async (tx, current) => {
        const states = await originalStates(tx, current.id);
        const replaced = replaces ? states.find((state) => state.original.id === replaces) : undefined;
        if (replaces && !replaced) throw new MediaEditError(404, "Original not found");
        const composition = compositionOf(
            current.type,
            states.filter((state) => state !== replaced),
            [kindOfProbe(uploaded)],
        );
        if (composition) throw new MediaEditError(400, composition);

        if (replaced) {
            await excludeSources(tx, current.id, [{ kind: "original", sourceKey: replaced.original.source_key }]);
            await deleteOriginals(tx, { ids: [replaced.original.id] });
        }
        const fileId = await consumeDraftFile(tx, draftFileId, current.library_id);
        return insertUploadedOriginal(tx, current, fileId, uploaded, Priority.CHANGE, {
            language: replaced?.original.declared_language,
            label: replaced?.original.declared_label,
            is_default: replaced?.original.declared_default,
        });
    });
}

/** Deletes an original; refused when the media would no longer be well composed (e.g. its only video). */
export async function deleteOriginal(media: MediaRow, originalId: string): Promise<void> {
    await editMedia(media.id, async (tx, current) => {
        const states = await originalStates(tx, current.id);
        const deleted = states.find((state) => state.original.id === originalId);
        if (!deleted) throw new MediaEditError(404, "Original not found");
        const composition = compositionOf(
            current.type,
            states.filter((state) => state !== deleted),
        );
        if (composition) throw new MediaEditError(400, `Deleting it would leave the media incomplete: ${composition}`);
        await excludeSources(tx, current.id, [{ kind: "original", sourceKey: deleted.original.source_key }]);
        await removeOriginal(tx, current, originalId, Priority.CHANGE);
    });
}

/**
 * Changes the type of a media and deletes the originals the new type does not take, checked as a whole
 * (docs/ingest.md "Repairs and views"): a LIVE_PHOTO whose video is broken becomes an IMAGE without it. Captions
 * and the cover go when the new type has none; the type is the user's from then on (8.2).
 */
export async function changeType(media: MediaRow, type: MediaType, deleteOriginalIds: readonly string[]): Promise<void> {
    await editMedia(media.id, async (tx, current) => {
        const states = await originalStates(tx, current.id);
        const ids = new Set(deleteOriginalIds);
        const deleted = states.filter((state) => ids.has(state.original.id));
        if (deleted.length !== ids.size) throw new MediaEditError(404, "Original not found");
        const composition = compositionOf(
            type,
            states.filter((state) => !ids.has(state.original.id)),
        );
        if (composition) throw new MediaEditError(400, composition);

        await excludeSources(
            tx,
            current.id,
            deleted.map((state) => ({ kind: "original", sourceKey: state.original.source_key })),
        );
        for (const state of deleted) await removeOriginal(tx, current, state.original.id, Priority.CHANGE);
        if (type === current.type) return;

        if (!CAPTION_MEDIA_TYPES.has(type)) await deleteMediaCaptions(tx, [current.id]);
        if (!COVER_MEDIA_TYPES.has(type)) await CoverService.remove(tx, current.id, Priority.CHANGE);
        await tx
            .update(Media)
            .set({
                type,
                user_edited_fields: withValues(Media.user_edited_fields, ["type"]),
                // The probed summary follows the type: an image or PDF has no duration, audio or a PDF no size.
                ...(type === MediaType.IMAGE || type === MediaType.PDF ? { duration: null } : {}),
                ...(type === MediaType.AUDIO || type === MediaType.PDF ? { display_width: null, display_height: null } : {}),
                update_time: Temporal.Now.instant(),
            })
            .where(eq(Media.id, current.id));
        await refreshAvSummary(tx, { id: current.id, type });
        await settleDefaultAudio(tx, current.id);
        // Previews, playback and descriptions are made by type.
        await markChanged(tx, Aspect.MEDIA_CONTENT, [current.id], Priority.CHANGE);
    });
}

async function loadCaptionFile(media: MediaRow, draftFileId: string) {
    const { draft, file } = await loadDraftFile(media.library_id, draftFileId);
    if (!getFileCategories(draft.original_name, file.mime_type).includes("SUBTITLE")) {
        throw new MediaEditError(400, `${draft.original_name} is not a caption file`);
    }
    try {
        return await convertToVtt(file);
    } catch (error) {
        if (error instanceof ProbeRejectedError) throw new MediaEditError(400, `${draft.original_name}: ${error.message}`);
        throw error;
    }
}

/**
 * Adds a caption from a draft subtitle file, converted to WebVTT, or replaces `replaces` with it. A replacement keeps
 * the language, label and default of the caption it replaces unless given, and an imported one is excluded
 * (docs/ingest.md "The sync never undoes the user's fixes").
 */
export async function addCaption(media: MediaRow, draftFileId: string, declared: CaptionDeclaration, replaces?: string): Promise<string> {
    if (!CAPTION_MEDIA_TYPES.has(media.type)) throw new MediaEditError(400, `${media.type} media cannot have captions`);
    const vttFileId = await uploadVtt(await loadCaptionFile(media, draftFileId));
    return editMedia(media.id, async (tx, current) => {
        if (!CAPTION_MEDIA_TYPES.has(current.type)) throw new MediaEditError(400, `${current.type} media cannot have captions`);
        let inherited: CaptionDeclaration = {};
        if (replaces) {
            const [replaced] = await tx
                .select()
                .from(MediaCaption)
                .where(and(eq(MediaCaption.id, replaces), eq(MediaCaption.media_id, current.id)))
                .for("update");
            if (!replaced) throw new MediaEditError(404, "Caption not found");
            inherited = { language: replaced.language, label: replaced.label, is_default: replaced.is_default };
            await excludeSources(tx, current.id, [{ kind: "caption", sourceKey: replaced.source_key }]);
            await deleteCaptions(tx, current.id, [replaced.id]);
        }
        const sourceFileId = await consumeDraftFile(tx, draftFileId, current.library_id);
        return insertUploadedCaption(tx, current.id, { sourceFileId, vttFileId }, { ...inherited, ...definedOnly(declared) });
    });
}

const definedOnly = (declared: CaptionDeclaration): CaptionDeclaration =>
    Object.fromEntries(Object.entries(declared).filter(([, value]) => value !== undefined));

export async function updateCaption(media: MediaRow, captionId: string, patch: CaptionDeclaration): Promise<void> {
    await editMedia(media.id, async (tx, current) => {
        const [caption] = await tx
            .update(MediaCaption)
            .set({
                ...(patch.language !== undefined ? { language: patch.language } : {}),
                ...(patch.label !== undefined ? { label: patch.label } : {}),
                ...(patch.is_default === false ? { is_default: false } : {}),
                update_time: Temporal.Now.instant(),
            })
            .where(and(eq(MediaCaption.id, captionId), eq(MediaCaption.media_id, current.id)))
            .returning({ id: MediaCaption.id });
        if (!caption) throw new MediaEditError(404, "Caption not found");
        if (patch.is_default) await makeDefaultCaption(tx, current.id, captionId);
    });
}

/** Deletes a caption; an imported one is excluded. */
export async function deleteCaption(media: MediaRow, captionId: string): Promise<void> {
    await editMedia(media.id, async (tx, current) => {
        const [caption] = await tx
            .select({ id: MediaCaption.id, source_key: MediaCaption.source_key })
            .from(MediaCaption)
            .where(and(eq(MediaCaption.id, captionId), eq(MediaCaption.media_id, current.id)))
            .for("update");
        if (!caption) throw new MediaEditError(404, "Caption not found");
        await excludeSources(tx, current.id, [{ kind: "caption", sourceKey: caption.source_key }]);
        await deleteCaptions(tx, current.id, [caption.id]);
    });
}

async function coverKey(tx: Transaction, mediaId: string) {
    const [cover] = await tx
        .select({ source_key: MediaCover.source_key })
        .from(MediaCover)
        .where(eq(MediaCover.media_id, mediaId))
        .for("update");
    return cover;
}

/** Sets the cover to an image the user uploaded; an imported cover it replaces is excluded. */
export async function setCover(media: MediaRow, upload: UploadedCoverFile): Promise<void> {
    if (!COVER_MEDIA_TYPES.has(media.type)) throw new MediaEditError(400, `${media.type} media cannot have a cover`);
    if (upload.bucket !== env.S3_BUCKET) throw new MediaEditError(400, "Cover upload bucket does not match storage");

    const [fileRow] = await db.select().from(DbFile).where(eq(DbFile.id, upload.file_id)).limit(1);
    if (!fileRow || fileRow.path !== upload.path || fileRow.bucket !== env.S3_BUCKET) {
        throw new MediaEditError(400, "Cover upload file does not match presigned record");
    }
    if (fileRow.status !== FileStatus.PENDING) {
        throw new MediaEditError(409, "Cover upload is already confirmed or expired");
    }

    const stat = await s3.stat(fileRow.path, { bucket: fileRow.bucket });
    if (!stat) throw new MediaEditError(400, "Uploaded cover object not found in storage");

    const uploaded = await markFileUploaded(db, fileRow.id, { size: stat.size });
    if (!uploaded) throw new MediaEditError(409, "Cover upload is already confirmed or expired");

    await editMedia(media.id, async (tx, current) => {
        const replaced = await coverKey(tx, current.id);
        try {
            await CoverService.setUploaded(tx, current, uploaded.id, Priority.CHANGE);
        } catch (error) {
            if (error instanceof CoverNotAllowedError) throw new MediaEditError(400, error.message);
            if (error instanceof FileActivationError) throw new MediaEditError(409, "Cover upload was claimed or expired");
            throw error;
        }
        await excludeSources(tx, current.id, [{ kind: "cover", sourceKey: replaced?.source_key ?? null }]);
    });
}

/** Removes the cover; an imported one is excluded. */
export async function removeCover(media: MediaRow): Promise<void> {
    await editMedia(media.id, async (tx, current) => {
        const removed = await coverKey(tx, current.id);
        if (!removed) throw new MediaEditError(404, "Media has no cover");
        await excludeSources(tx, current.id, [{ kind: "cover", sourceKey: removed.source_key }]);
        await CoverService.remove(tx, current.id, Priority.CHANGE);
    });
}

const SOURCE_TABLES = { original: MediaOriginal, caption: MediaCaption, cover: MediaCover } as const;
const DOWNLOAD_KIND_OF = { original: "media_original", caption: "media_caption", cover: "media_cover" } as const;

/**
 * Retries one imported source the user chose: it waits for the download again (docs/ingest.md "Source row state",
 * 9.1). A file that could not be read or is not what the import declared needs a fix in the editor instead. A cover is
 * named by its media alone.
 */
export async function retrySource(media: MediaRow, kind: SourceKind, sourceId?: string): Promise<void> {
    const table = SOURCE_TABLES[kind];
    await editMedia(media.id, async (tx, current) => {
        const [row] = await tx
            .select()
            .from(table)
            .where(and(eq(table.media_id, current.id), sourceId ? eq(table.id, sourceId) : undefined))
            .for("update");
        if (!row) throw new MediaEditError(404, "Source not found");
        if (!isRetryable(row, true)) throw new MediaEditError(400, "Only a source whose download failed can be retried");
        await tx
            .update(table)
            .set({ status: SyncStatus.PENDING, ...NO_SOURCE_ERROR, update_time: Temporal.Now.instant() })
            .where(eq(table.id, row.id));
        await markChanged(tx, DOWNLOAD_KINDS[DOWNLOAD_KIND_OF[kind]].sourceAspect, [row.id], Priority.CHANGE);
    });
}

/** Renames or relabels an audio track, or makes it the media's default. */
export async function updateAudioTrack(media: MediaRow, streamId: string, patch: CaptionDeclaration): Promise<void> {
    await db.transaction(async (tx) => {
        const [stream] = await tx
            .select({ id: AvStream.id })
            .from(AvStream)
            .innerJoin(AvFile, eq(AvFile.id, AvStream.av_file_id))
            .innerJoin(MediaOriginal, eq(MediaOriginal.file_id, AvFile.file_id))
            .where(and(eq(AvStream.id, streamId), eq(AvStream.type, AvStreamType.AUDIO), eq(MediaOriginal.media_id, media.id)))
            .limit(1);
        if (!stream) throw new MediaEditError(404, "Audio track not found");
        const values = {
            ...(patch.language !== undefined ? { language: patch.language } : {}),
            ...(patch.label !== undefined ? { label: patch.label } : {}),
        };
        if (Object.keys(values).length > 0) await tx.update(AvStream).set(values).where(eq(AvStream.id, streamId));
        // There is always exactly one default audio track, so it can be moved but not cleared.
        if (patch.is_default) await settleDefaultAudio(tx, media.id, streamId);
    });
}
