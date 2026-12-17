/**
 * Originals of a media and the facts probed from them (docs/media.md "media", "media_original", "av_file", "av_stream", "Composition", "Lifecycle").
 * Every write of an original goes through here, so the composition rules, the summary columns on `media` and the
 * single default audio track hold for uploads, imports and edits alike. Writes that report a change take the priority to
 * queue it at from their caller: `Priority.CHANGE` for a user's edit, the run's own for the download pipeline.
 */
import { and, asc, eq, exists, inArray, isNotNull, ne, sql } from "drizzle-orm";
import {
    AvFile,
    AvStream,
    AvStreamType,
    File as DbFile,
    FileStatus,
    Media,
    MediaCaption,
    MediaOriginal,
    MediaType,
    SyncStatus,
    type OriginalKind,
} from "@/db/schema";
import type { DbClient } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { NO_SOURCE_ERROR } from "./source-rows";
import { Aspect } from "@/infra/queue/pipelines";
import { insertEmbeddedCaptions, uploadEmbeddedCaptions, type UploadedEmbeddedCaption } from "./captions";
import { deleteEmbeddedLyrics, insertEmbeddedLyrics, uploadEmbeddedLyrics, type UploadedEmbeddedLyrics } from "./lyrics";
import { displaySize, isImageFile, isPdfFile, type AvProbe, type OriginalProbe } from "./probe";
import { softDeleteFiles } from "./storage";

type OriginalRow = typeof MediaOriginal.$inferSelect;
type FileRow = typeof DbFile.$inferSelect;
type AvFileRow = typeof AvFile.$inferSelect;
type AvStreamRow = typeof AvStream.$inferSelect;

export type { OriginalKind };

export interface OriginalState {
    original: OriginalRow;
    /** The active file of a completed original. */
    file: FileRow | null;
    avFile: AvFileRow | null;
    streams: AvStreamRow[];
}

/** A probe whose extracted captions and lyrics are uploaded, ready to be recorded in a transaction. */
export type UploadedProbe =
    | Exclude<OriginalProbe, { kind: "AV" }>
    | {
          kind: "AV";
          av: Omit<AvProbe, "captions" | "lyrics"> & { captions: UploadedEmbeddedCaption[]; lyrics: UploadedEmbeddedLyrics[] };
      };

/**
 * Uploads the captions and lyrics a probe extracted, outside any transaction. Their files stay UPLOADED until the
 * transaction that records the original activates them; orphan cleanup reclaims them when it never does.
 */
export async function uploadProbeFiles(probe: OriginalProbe): Promise<UploadedProbe> {
    if (probe.kind !== "AV") return probe;
    const [captions, lyrics] = await Promise.all([uploadEmbeddedCaptions(probe.av.captions), uploadEmbeddedLyrics(probe.av.lyrics)]);
    return { kind: "AV", av: { ...probe.av, captions, lyrics } };
}

export function kindOfProbe(probe: OriginalProbe | UploadedProbe): OriginalKind {
    if (probe.kind !== "AV") return probe.kind;
    return probe.av.streams.some((stream) => stream.type === AvStreamType.VIDEO) ? "VIDEO" : "AUDIO";
}

/** The kind of a probed file: `av` is what its streams make it when it has any, else its format decides. */
function kindOfFile(file: Pick<FileRow, "mime_type" | "extension">, av: "VIDEO" | "AUDIO" | null): OriginalKind | null {
    if (av) return av;
    if (isPdfFile(file)) return "PDF";
    if (isImageFile(file)) return "IMAGE";
    return null;
}

/** The kind of a completed original, or null while it is not probed. */
export function kindOfState(state: OriginalState): OriginalKind | null {
    if (!state.file) return null;
    const av = state.avFile ? (state.streams.some((stream) => stream.type === AvStreamType.VIDEO) ? "VIDEO" : "AUDIO") : null;
    return kindOfFile(state.file, av);
}

/**
 * The kind an original stands for in the composition of its media: probed once it completed, declared by the import
 * until then (docs/media.md "Composition"). Null only for a completed file of no known kind.
 */
export function kindOfOriginal(state: OriginalState): OriginalKind | null {
    return state.file ? kindOfState(state) : state.original.declared_kind;
}

/** Loads the originals of the given media with their files and probed streams, in creation order. */
export async function loadOriginalStates(client: DbClient, mediaIds: readonly string[]): Promise<Map<string, OriginalState[]>> {
    const result = new Map<string, OriginalState[]>();
    if (mediaIds.length === 0) return result;
    const rows = await client
        .select({ original: MediaOriginal, file: DbFile, avFile: AvFile })
        .from(MediaOriginal)
        .leftJoin(DbFile, and(eq(DbFile.id, MediaOriginal.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
        .leftJoin(AvFile, eq(AvFile.file_id, MediaOriginal.file_id))
        .where(inArray(MediaOriginal.media_id, [...mediaIds]))
        .orderBy(asc(MediaOriginal.create_time), asc(MediaOriginal.id));
    const avFileIds = rows.flatMap((row) => (row.avFile ? [row.avFile.id] : []));
    const streams =
        avFileIds.length === 0
            ? []
            : await client.select().from(AvStream).where(inArray(AvStream.av_file_id, avFileIds)).orderBy(asc(AvStream.stream_index));
    for (const row of rows) {
        const list = result.get(row.original.media_id) ?? [];
        list.push({
            original: row.original,
            file: row.file,
            avFile: row.avFile,
            streams: row.avFile ? streams.filter((stream) => stream.av_file_id === row.avFile!.id) : [],
        });
        result.set(row.original.media_id, list);
    }
    return result;
}

/** A completed original's active file and the kind probed from it. */
export interface OriginalFile {
    kind: OriginalKind | null;
    file: Pick<FileRow, "id" | "path" | "bucket" | "mime_type" | "extension">;
}

/** Loads the active files of the given media's completed originals with their kinds, in creation order. */
export async function loadOriginalFiles(client: DbClient, mediaIds: readonly string[]): Promise<Map<string, OriginalFile[]>> {
    const result = new Map<string, OriginalFile[]>();
    if (mediaIds.length === 0) return result;
    const videoStreams = client
        .select({ id: AvStream.id })
        .from(AvStream)
        .where(and(eq(AvStream.av_file_id, AvFile.id), eq(AvStream.type, AvStreamType.VIDEO)));
    const rows = await client
        .select({
            mediaId: MediaOriginal.media_id,
            file: { id: DbFile.id, path: DbFile.path, bucket: DbFile.bucket, mime_type: DbFile.mime_type, extension: DbFile.extension },
            av: sql<
                "VIDEO" | "AUDIO" | null
            >`case when ${AvFile.id} is null then null when ${exists(videoStreams)} then 'VIDEO' else 'AUDIO' end`,
        })
        .from(MediaOriginal)
        .innerJoin(DbFile, and(eq(DbFile.id, MediaOriginal.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
        .leftJoin(AvFile, eq(AvFile.file_id, MediaOriginal.file_id))
        .where(inArray(MediaOriginal.media_id, [...mediaIds]))
        .orderBy(asc(MediaOriginal.create_time), asc(MediaOriginal.id));
    for (const { mediaId, file, av } of rows) {
        const list = result.get(mediaId) ?? [];
        list.push({ kind: kindOfFile(file, av), file });
        result.set(mediaId, list);
    }
    return result;
}

export interface Declarations {
    language?: string | null;
    label?: string | null;
    is_default?: boolean | null;
}

/**
 * Records the probe of an original's file: stream facts, embedded text captions and tag lyrics for audio and video,
 * the displayed size for an image.
 */
async function storeProbe(
    client: DbClient,
    media: { id: string; type: MediaType },
    original: { id: string; file_id: string },
    probe: UploadedProbe,
    declared: Declarations,
): Promise<AvStreamRow[]> {
    if (probe.kind === "IMAGE" && (media.type === MediaType.IMAGE || media.type === MediaType.LIVE_PHOTO)) {
        await client.update(Media).set({ display_width: probe.width, display_height: probe.height }).where(eq(Media.id, media.id));
    }
    if (probe.kind !== "AV") return [];
    const streams = await insertAvRows(client, original.file_id, probe.av, declared);
    if (probe.av.captions.length > 0 || probe.av.lyrics.length > 0) {
        const [row] = await client.select({ id: Media.id, post_id: Media.post_id }).from(Media).where(eq(Media.id, media.id));
        if (row) {
            await insertEmbeddedCaptions(client, row, streams, probe.av.captions);
            await insertEmbeddedLyrics(client, row, original.id, probe.av.lyrics);
        }
    }
    return streams;
}

/** Inserts the `av_file` and `av_stream` rows of a probed file; declarations apply to its audio streams. */
export async function insertAvRows(
    client: DbClient,
    fileId: string,
    av: Omit<AvProbe, "captions" | "lyrics">,
    declared: Declarations = {},
): Promise<AvStreamRow[]> {
    const [avFile] = await client
        .insert(AvFile)
        .values({
            file_id: fileId,
            container: av.container,
            duration: av.duration,
            bitrate: av.bitrate,
            fragmented: av.fragmented,
            init_size: av.segmentIndex?.init_size ?? null,
            index_offset: av.segmentIndex?.index_offset ?? null,
            index_size: av.segmentIndex?.index_size ?? null,
            timescale: av.segmentIndex?.timescale ?? null,
            earliest_presentation_time: av.segmentIndex?.earliest_presentation_time ?? null,
        })
        .returning({ id: AvFile.id });
    return client
        .insert(AvStream)
        .values(
            av.streams.map((stream) => {
                const audio = stream.type === AvStreamType.AUDIO;
                return {
                    ...stream,
                    av_file_id: avFile!.id,
                    language: (audio && declared.language) || stream.language,
                    label: (audio && declared.label) || stream.label,
                    is_default: audio && declared.is_default != null ? declared.is_default : stream.is_default,
                };
            }),
        )
        .returning();
}

/**
 * Recomputes the probed summary of a media from its completed audio and video originals: the longest duration, and
 * for VIDEO the displayed size of its video stream. Image sizes are written by `storeProbe` when the image is probed.
 */
export async function refreshAvSummary(client: DbClient, media: { id: string; type: MediaType }): Promise<void> {
    if (media.type === MediaType.IMAGE || media.type === MediaType.PDF) return;
    const states = (await loadOriginalStates(client, [media.id])).get(media.id) ?? [];
    const durations = states.flatMap((state) => (state.file && state.avFile?.duration != null ? [state.avFile.duration] : []));
    const values: Partial<typeof Media.$inferInsert> = { duration: durations.length > 0 ? Math.max(...durations) : null };
    if (media.type === MediaType.VIDEO) {
        const video = states.flatMap((state) => (state.file ? state.streams : [])).find((stream) => stream.type === AvStreamType.VIDEO);
        const size = video ? displaySize({ width: video.width!, height: video.height!, rotation: video.rotation }) : null;
        values.display_width = size?.width ?? null;
        values.display_height = size?.height ?? null;
    }
    await client.update(Media).set(values).where(eq(Media.id, media.id));
}

/**
 * Keeps exactly one default audio track across all originals of a media (3.7): `preferred` wins when given, else an
 * existing default stays, else the first audio stream becomes the default.
 */
export async function settleDefaultAudio(client: DbClient, mediaId: string, preferred?: string): Promise<void> {
    const states = (await loadOriginalStates(client, [mediaId])).get(mediaId) ?? [];
    const audio = states.flatMap((state) => (state.file ? state.streams : [])).filter((stream) => stream.type === AvStreamType.AUDIO);
    if (audio.length === 0) return;
    const keep = audio.find((stream) => stream.id === preferred) ?? audio.find((stream) => stream.is_default) ?? audio[0]!;
    const ids = audio.map((stream) => stream.id);
    await client
        .update(AvStream)
        .set({ is_default: false })
        .where(and(inArray(AvStream.id, ids), ne(AvStream.id, keep.id), eq(AvStream.is_default, true)));
    if (!keep.is_default) await client.update(AvStream).set({ is_default: true }).where(eq(AvStream.id, keep.id));
}

/**
 * Completes an original with its stored and probed file. The caller has checked the composition; this records the
 * probe and refreshes the media summary. The caller, a download run, reports the content change through its fence.
 */
export async function completeOriginal(
    client: DbClient,
    media: { id: string; type: MediaType },
    originalId: string,
    fileId: string,
    probe: UploadedProbe,
): Promise<void> {
    const [original] = await client
        .update(MediaOriginal)
        .set({ file_id: fileId, copy_file_id: null, status: SyncStatus.COMPLETED, ...NO_SOURCE_ERROR, update_time: Temporal.Now.instant() })
        .where(eq(MediaOriginal.id, originalId))
        .returning();
    if (!original) return;
    const streams = await storeProbe(client, media, { id: original.id, file_id: fileId }, probe, {
        language: original.declared_language,
        label: original.declared_label,
        is_default: original.declared_default,
    });
    // A declared default takes over from whatever audio track was the default before.
    const declaredDefault = original.declared_default ? streams.find((stream) => stream.type === AvStreamType.AUDIO)?.id : undefined;
    await settleAfterOriginalChange(client, media, declaredDefault);
}

/**
 * Inserts an original the user uploaded: it is probed already, so it is complete from the start. One that replaces an
 * imported original takes over its declarations.
 */
export async function insertUploadedOriginal(
    client: DbClient,
    media: { id: string; type: MediaType },
    fileId: string,
    probe: UploadedProbe,
    priority: number,
    declared: Declarations = {},
): Promise<string> {
    const [original] = await client
        .insert(MediaOriginal)
        .values({ media_id: media.id, file_id: fileId, status: SyncStatus.COMPLETED })
        .returning({ id: MediaOriginal.id });
    const streams = await storeProbe(client, media, { id: original!.id, file_id: fileId }, probe, declared);
    const declaredDefault = declared.is_default ? streams.find((stream) => stream.type === AvStreamType.AUDIO)?.id : undefined;
    await settleAfterOriginalChange(client, media, declaredDefault);
    await markChanged(client, Aspect.MEDIA_CONTENT, [media.id], priority);
    return original!.id;
}

/** Derives what belongs to the whole media from its originals. Reporting the content change is left to the caller. */
async function settleAfterOriginalChange(client: DbClient, media: { id: string; type: MediaType }, preferredAudio?: string) {
    await refreshAvSummary(client, media);
    await settleDefaultAudio(client, media.id, preferredAudio);
}

/**
 * Deletes originals with everything that hangs off them (10): their stream rows and the captions and lyrics extracted
 * from them; their files are marked deleted. Previews follow through the content change. Returns the affected media.
 */
export async function deleteOriginals(
    client: DbClient,
    where: { ids?: readonly string[]; mediaIds?: readonly string[] },
): Promise<string[]> {
    const condition = where.ids ? inArray(MediaOriginal.id, [...where.ids]) : inArray(MediaOriginal.media_id, [...(where.mediaIds ?? [])]);
    if ((where.ids ?? where.mediaIds ?? []).length === 0) return [];
    const originals = await client.delete(MediaOriginal).where(condition).returning();
    if (originals.length === 0) return [];
    await deleteEmbeddedLyrics(
        client,
        originals.map((original) => original.id),
    );
    const fileIds = originals.map((original) => original.file_id).filter((id): id is string => Boolean(id));
    if (fileIds.length > 0) {
        const avFiles = await client.delete(AvFile).where(inArray(AvFile.file_id, fileIds)).returning({ id: AvFile.id });
        if (avFiles.length > 0) {
            const streams = await client
                .delete(AvStream)
                .where(
                    inArray(
                        AvStream.av_file_id,
                        avFiles.map((file) => file.id),
                    ),
                )
                .returning({ id: AvStream.id });
            if (streams.length > 0) {
                const captions = await client
                    .delete(MediaCaption)
                    .where(
                        and(
                            isNotNull(MediaCaption.source_stream_id),
                            inArray(
                                MediaCaption.source_stream_id,
                                streams.map((stream) => stream.id),
                            ),
                        ),
                    )
                    .returning({ vtt: MediaCaption.vtt_file_id });
                await softDeleteFiles(
                    client,
                    captions.map((caption) => caption.vtt),
                );
            }
        }
        await softDeleteFiles(client, fileIds);
    }
    return [...new Set(originals.map((original) => original.media_id))];
}

/** Deletes one original of a media the user edits, then settles the summary and default audio around the rest. */
export async function removeOriginal(
    client: DbClient,
    media: { id: string; type: MediaType },
    originalId: string,
    priority: number,
): Promise<boolean> {
    const state = ((await loadOriginalStates(client, [media.id])).get(media.id) ?? []).find((s) => s.original.id === originalId);
    if (!state) return false;
    await deleteOriginals(client, { ids: [originalId] });
    // The displayed size of an image or Live Photo comes from its image original.
    if (kindOfState(state) === "IMAGE") {
        await client.update(Media).set({ display_width: null, display_height: null }).where(eq(Media.id, media.id));
    }
    await settleAfterOriginalChange(client, media);
    await markChanged(client, Aspect.MEDIA_CONTENT, [media.id], priority);
    return true;
}
