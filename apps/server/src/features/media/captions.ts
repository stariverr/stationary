/**
 * Captions of audio and video media (docs/media_refactor.zh-Hans.md, 3.8). A FILE caption keeps the uploaded or
 * imported file and its WebVTT conversion; clients only ever get the WebVTT.
 */
import { and, eq, inArray, ne, type SQL } from "drizzle-orm";
import { AssetOrigin, MediaCaption, SourceErrorKind, SyncStatus } from "@/db/schema";
import type { DbClient } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { ProbeRejectedError, type EmbeddedCaption } from "./probe";
import { activateFile, softDeleteFiles, uploadNewFile } from "./storage";

const CONVERT_TIMEOUT_MS = 120_000;

export interface CaptionDeclaration {
    language?: string | null;
    label?: string | null;
    is_default?: boolean | null;
}

/** Converts a subtitle file (SRT, ASS, WebVTT...) in storage to WebVTT. A file ffmpeg cannot read is rejected. */
export async function convertToVtt(file: { bucket: string; path: string }): Promise<Uint8Array> {
    const url = await s3.getPresignedUrl(file.path, { bucket: file.bucket, expiresInSeconds: 3600 });
    const process = Bun.spawn(["ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-i", url, "-map", "0:s:0", "-f", "webvtt", "pipe:1"], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: CONVERT_TIMEOUT_MS,
    });
    const [stdout, stderr, code] = await Promise.all([
        new Response(process.stdout).bytes(),
        new Response(process.stderr).text(),
        process.exited,
    ]);
    if (process.signalCode) throw new Error("Caption conversion timed out");
    if (code !== 0 || stdout.byteLength === 0) {
        throw new ProbeRejectedError(`The caption could not be converted to WebVTT: ${stderr.trim().slice(0, 500) || `exit ${code}`}`);
    }
    return stdout;
}

/** An embedded caption whose WebVTT is uploaded, or why it could not be extracted. */
export type UploadedEmbeddedCaption = { stream_index: number; vttFileId: string } | { stream_index: number; error: string };

/**
 * Uploads the WebVTT of a caption, outside any transaction, and returns its file, left UPLOADED: the transaction that
 * references it activates it, and orphan cleanup reclaims it when none does.
 */
export async function uploadVtt(vtt: Uint8Array): Promise<string> {
    const uploaded = await uploadNewFile({
        data: vtt,
        bucket: env.S3_BUCKET,
        mimeType: "text/vtt",
        extension: "vtt",
        size: vtt.byteLength,
    });
    return uploaded.id;
}

/** Uploads the WebVTT of each extracted caption (see `uploadVtt`); a stream that could not be extracted keeps its error. */
export async function uploadEmbeddedCaptions(captions: EmbeddedCaption[]): Promise<UploadedEmbeddedCaption[]> {
    return Promise.all(
        captions.map(async (caption) =>
            "vtt" in caption ? { stream_index: caption.stream_index, vttFileId: await uploadVtt(caption.vtt) } : caption,
        ),
    );
}

/** Makes `captionId` the only default caption of its media. */
export async function makeDefaultCaption(client: DbClient, mediaId: string, captionId: string): Promise<void> {
    await client
        .update(MediaCaption)
        .set({ is_default: false })
        .where(and(eq(MediaCaption.media_id, mediaId), ne(MediaCaption.id, captionId), eq(MediaCaption.is_default, true)));
    await client.update(MediaCaption).set({ is_default: true }).where(eq(MediaCaption.id, captionId));
}

/** Inserts a caption the user uploaded, already converted, and activates its uploaded WebVTT. */
export async function insertUploadedCaption(
    client: DbClient,
    mediaId: string,
    files: { sourceFileId: string; vttFileId: string },
    declared: CaptionDeclaration,
): Promise<string> {
    await activateFile(client, files.vttFileId);
    const [caption] = await client
        .insert(MediaCaption)
        .values({
            media_id: mediaId,
            origin: AssetOrigin.FILE,
            language: declared.language ?? null,
            label: declared.label ?? null,
            source_file_id: files.sourceFileId,
            vtt_file_id: files.vttFileId,
            status: SyncStatus.COMPLETED,
        })
        .returning({ id: MediaCaption.id });
    if (declared.is_default) await makeDefaultCaption(client, mediaId, caption!.id);
    return caption!.id;
}

/**
 * Records the text subtitle streams of a probed original as EMBEDDED captions (6.2): each uploaded WebVTT is activated
 * and the caption points at its stream; a stream that could not be extracted is recorded as FAILED. A stream marked
 * default becomes the default caption only when the media has none yet.
 */
export async function insertEmbeddedCaptions(
    client: DbClient,
    media: { id: string; post_id: string | null },
    streams: { id: string; stream_index: number; language: string | null; label: string | null; is_default: boolean }[],
    captions: UploadedEmbeddedCaption[],
): Promise<void> {
    for (const extracted of captions) {
        const stream = streams.find((item) => item.stream_index === extracted.stream_index);
        if (!stream) continue;
        const completed = "vttFileId" in extracted;
        const vttFileId = completed ? (await activateFile(client, extracted.vttFileId)).id : null;
        const [caption] = await client
            .insert(MediaCaption)
            .values({
                media_id: media.id,
                origin: AssetOrigin.EMBEDDED,
                language: stream.language,
                label: stream.label,
                source_stream_id: stream.id,
                vtt_file_id: vttFileId,
                status: completed ? SyncStatus.COMPLETED : SyncStatus.FAILED,
                last_error: completed ? null : extracted.error,
                error_kind: completed ? null : SourceErrorKind.UNREADABLE,
            })
            .returning({ id: MediaCaption.id });
        if (completed && stream.is_default) {
            const [existing] = await client
                .select({ id: MediaCaption.id })
                .from(MediaCaption)
                .where(and(eq(MediaCaption.media_id, media.id), eq(MediaCaption.is_default, true)))
                .limit(1);
            if (!existing) await makeDefaultCaption(client, media.id, caption!.id);
        }
    }
}

/** Deletes captions with their files, which are marked deleted. Returns the deleted caption ids. */
async function deleteCaptionsWhere(client: DbClient, condition: SQL): Promise<string[]> {
    const captions = await client
        .delete(MediaCaption)
        .where(condition)
        .returning({ id: MediaCaption.id, vtt: MediaCaption.vtt_file_id, source: MediaCaption.source_file_id });
    const fileIds = captions.flatMap((caption) => [caption.vtt, caption.source]).filter((id): id is string => Boolean(id));
    await softDeleteFiles(client, fileIds);
    return captions.map((caption) => caption.id);
}

/** Deletes captions of one media by id. */
export async function deleteCaptions(client: DbClient, mediaId: string, captionIds: readonly string[]): Promise<string[]> {
    if (captionIds.length === 0) return [];
    return deleteCaptionsWhere(client, and(eq(MediaCaption.media_id, mediaId), inArray(MediaCaption.id, [...captionIds]))!);
}

/** Deletes the captions of media being deleted. */
export async function deleteMediaCaptions(client: DbClient, mediaIds: readonly string[]): Promise<void> {
    if (mediaIds.length === 0) return;
    await deleteCaptionsWhere(client, inArray(MediaCaption.media_id, [...mediaIds]));
}
