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

/** Stores an LRC file of a media and activates it in `client`. */
async function storeLrc(client: DbClient, lrc: string): Promise<string> {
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
    await activateFile(client, uploaded.id);
    return uploaded.id;
}

/**
 * Records the lyrics read from an original's tags as EMBEDDED lyrics (6.2), each stored as an LRC file of plain lines.
 * The first becomes the default when the media has no default lyrics yet.
 */
export async function insertEmbeddedLyrics(
    client: DbClient,
    media: { id: string; post_id: string | null },
    originalId: string,
    lyrics: EmbeddedLyrics[],
): Promise<void> {
    if (lyrics.length === 0) return;
    const [existingDefault] = await client
        .select({ id: MediaLyrics.id })
        .from(MediaLyrics)
        .where(and(eq(MediaLyrics.media_id, media.id), eq(MediaLyrics.is_default, true)))
        .limit(1);
    for (const [index, item] of lyrics.entries()) {
        const id = uuidv7();
        const lrcFileId = await storeLrc(client, `${item.text}\n`);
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
