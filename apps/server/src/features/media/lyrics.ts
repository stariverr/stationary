/**
 * Lyrics of audio and video media (docs/media_refactor.zh-Hans.md, 3.9), served as LRC. Only EMBEDDED lyrics exist so
 * far: the unsynced lyrics in an original's tags, written as LRC without timestamps.
 */
import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { AssetOrigin, LyricsTiming, MediaLyrics, SyncStatus } from "@/db/schema";
import type { DbClient } from "@/global/db";
import { env } from "@/global/env";
import type { EmbeddedLyrics } from "./probe";
import { activateFile, softDeleteFiles, uploadNewFile } from "./storage";

/** Lyrics read from a tag whose LRC file is uploaded. */
export type UploadedEmbeddedLyrics = Omit<EmbeddedLyrics, "text"> & { lrcFileId: string };

/**
 * Uploads an LRC file, outside any transaction, and returns its file, left UPLOADED: the transaction that references
 * it activates it, and orphan cleanup reclaims it when none does.
 */
async function uploadLrc(lrc: string): Promise<string> {
    const bytes = new TextEncoder().encode(lrc);
    // The charset matters: clients that decode by Content-Type would read UTF-8 as Latin-1 without it.
    const uploaded = await uploadNewFile({
        data: bytes,
        bucket: env.S3_BUCKET,
        mimeType: "text/plain",
        contentType: "text/plain; charset=utf-8",
        extension: "lrc",
        size: bytes.byteLength,
    });
    return uploaded.id;
}

/** Uploads the lyrics read from an original's tags, each as an LRC file of plain lines (see `uploadLrc`). */
export async function uploadEmbeddedLyrics(lyrics: EmbeddedLyrics[]): Promise<UploadedEmbeddedLyrics[]> {
    return Promise.all(lyrics.map(async ({ text, ...item }) => ({ ...item, lrcFileId: await uploadLrc(`${text}\n`) })));
}

/**
 * Records the lyrics read from an original's tags as EMBEDDED lyrics (6.2), activating their uploaded LRC files. The
 * first becomes the default when the media has no default lyrics yet.
 */
export async function insertEmbeddedLyrics(
    client: DbClient,
    media: { id: string; post_id: string | null },
    originalId: string,
    lyrics: UploadedEmbeddedLyrics[],
): Promise<void> {
    if (lyrics.length === 0) return;
    const [existingDefault] = await client
        .select({ id: MediaLyrics.id })
        .from(MediaLyrics)
        .where(and(eq(MediaLyrics.media_id, media.id), eq(MediaLyrics.is_default, true)))
        .limit(1);
    for (const [index, item] of lyrics.entries()) {
        const id = uuidv7();
        const lrcFileId = (await activateFile(client, item.lrcFileId)).id;
        await client.insert(MediaLyrics).values({
            id,
            media_id: media.id,
            origin: AssetOrigin.EMBEDDED,
            language: item.language,
            label: item.label,
            is_default: !existingDefault && index === 0,
            timing: LyricsTiming.NONE,
            lrc_file_id: lrcFileId,
            original_id: originalId,
            status: SyncStatus.COMPLETED,
        });
    }
}

/** Deletes the lyrics read from the given originals; their files are marked deleted. */
export async function deleteEmbeddedLyrics(client: DbClient, originalIds: readonly string[]): Promise<void> {
    if (originalIds.length === 0) return;
    const lyrics = await client
        .delete(MediaLyrics)
        .where(inArray(MediaLyrics.original_id, [...originalIds]))
        .returning({ lrc: MediaLyrics.lrc_file_id });
    await softDeleteFiles(
        client,
        lyrics.map((item) => item.lrc),
    );
}
