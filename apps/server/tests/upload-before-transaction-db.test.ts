import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, inArray, notInArray } from "drizzle-orm";
import {
    AssetOrigin,
    AvFile,
    AvStream,
    DraftFile,
    DraftFileStatus,
    File as DbFile,
    FileStatus,
    JobQueue,
    Library,
    Media,
    MediaCaption,
    MediaLyrics,
    MediaOriginal,
    MediaType,
    SyncStatus,
} from "@/db/schema";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { createMediaFromDraft, prepareDrafts } from "@/features/media/create-from-draft";
import { activateFile, createPendingFile, markFileUploaded } from "@/features/media/storage";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { Priority } from "@/infra/queue/policy";
import type { ReconcileContext } from "@/infra/queue/types";

/**
 * Objects are uploaded before the transaction that references them, which only activates their File rows; a rolled
 * back transaction leaves them UPLOADED for orphan cleanup and no File ACTIVE. A local HTTP server stands in for both
 * the download source and S3, so ffprobe and ffmpeg read real files. Run with RUN_DB_TESTS=1 and DB_URL pointing at a
 * disposable instance.
 */
const runDbTests = process.env.RUN_DB_TESTS === "1";

const SRT = "1\n00:00:00,000 --> 00:00:00,900\nHello\n";
const objects = new Map<string, Uint8Array>();
let server: ReturnType<typeof Bun.serve> | undefined;
let workDir = "";
let song = new Uint8Array();
const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;

/** Every S3 write, with the number of database transactions open while it ran. */
const writes: { key: string; openTransactions: number }[] = [];
let openTransactions = 0;
const spies: { mockRestore(): void }[] = [];

const base = () => `http://127.0.0.1:${server!.port}`;

beforeAll(async () => {
    if (!runDbTests) return;
    env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8"];
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const path = decodeURIComponent(new URL(request.url).pathname);
            if (path === "/source/caption.srt") return new Response(SRT, { headers: { "Content-Type": "application/x-subrip" } });
            const object = path.startsWith("/s3/") ? objects.get(path.slice("/s3/".length)) : undefined;
            return object ? new Response(object) : new Response("not found", { status: 404 });
        },
    });

    // An audio file with a text subtitle stream and lyrics in its tags, so its probe extracts a caption and lyrics.
    workDir = await mkdtemp(join(tmpdir(), "upload-before-tx-"));
    await Bun.write(join(workDir, "caption.srt"), SRT);
    const songPath = join(workDir, "song.mkv");
    const ffmpeg = Bun.spawnSync([
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-i",
        join(workDir, "caption.srt"),
        "-map",
        "0:a",
        "-map",
        "1:s",
        "-c:a",
        "flac",
        "-c:s",
        "srt",
        "-metadata",
        "LYRICS=First line\nSecond line",
        songPath,
    ]);
    if (ffmpeg.exitCode !== 0) throw new Error(`ffmpeg failed: ${ffmpeg.stderr.toString()}`);
    song = await Bun.file(songPath).bytes();

    spies.push(
        spyOn(s3, "write").mockImplementation(async (key, data) => {
            writes.push({ key, openTransactions });
            objects.set(key, await new Response(data).bytes());
        }),
        spyOn(s3, "getPresignedUrl").mockImplementation(async (key) => `${base()}/s3/${key}`),
    );
    const transaction = db.transaction.bind(db);
    spies.push(
        spyOn(db, "transaction").mockImplementation(((callback: Parameters<typeof db.transaction>[0], config) =>
            transaction(async (tx) => {
                openTransactions++;
                try {
                    return await callback(tx);
                } finally {
                    openTransactions--;
                }
            }, config)) as typeof db.transaction),
    );
});

afterAll(async () => {
    for (const spy of spies) spy.mockRestore();
    env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
    server?.stop(true);
    if (workDir) await rm(workDir, { recursive: true, force: true });
});

let libraryId = crypto.randomUUID();
let existingFileIds: string[] = [];

beforeAll(async () => {
    if (!runDbTests) return;
    existingFileIds = (await db.select({ id: DbFile.id }).from(DbFile)).map((file) => file.id);
});

afterEach(async () => {
    if (!runDbTests) return;
    const media = db.select({ id: Media.id }).from(Media).where(eq(Media.library_id, libraryId));
    await db.delete(MediaCaption).where(inArray(MediaCaption.media_id, media));
    await db.delete(MediaLyrics).where(inArray(MediaLyrics.media_id, media));
    const originals = await db.delete(MediaOriginal).where(inArray(MediaOriginal.media_id, media)).returning();
    const fileIds = originals.flatMap((original) => (original.file_id ? [original.file_id] : []));
    if (fileIds.length > 0) {
        const avFiles = await db.delete(AvFile).where(inArray(AvFile.file_id, fileIds)).returning({ id: AvFile.id });
        if (avFiles.length > 0)
            await db.delete(AvStream).where(
                inArray(
                    AvStream.av_file_id,
                    avFiles.map((file) => file.id),
                ),
            );
    }
    await db.delete(Media).where(eq(Media.library_id, libraryId));
    await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
    await db.delete(DraftFile).where(eq(DraftFile.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    await db.delete(DbFile).where(newFiles());
    writes.length = 0;
    libraryId = crypto.randomUUID();
});

const newFiles = () => (existingFileIds.length > 0 ? notInArray(DbFile.id, existingFileIds) : undefined);
const filesAfter = (fileIds: readonly string[]) =>
    db
        .select()
        .from(DbFile)
        .where(inArray(DbFile.id, [...fileIds]));

async function insertLibrary() {
    await db.insert(Library).values({ id: libraryId, name: "test", description: "", owner_id: crypto.randomUUID() });
}

/** Stores `bytes` as an ACTIVE file behind a draft of the library. */
async function insertDraft(name: string, bytes: Uint8Array, mimeType: string, extension: string): Promise<string> {
    const pending = await createPendingFile(db, { bucket: env.S3_BUCKET, mimeType, extension, size: bytes.byteLength });
    objects.set(pending.path, bytes);
    await markFileUploaded(db, pending.id);
    await activateFile(db, pending.id);
    const [draft] = await db
        .insert(DraftFile)
        .values({ file_id: pending.id, library_id: libraryId, owner_id: crypto.randomUUID(), original_name: name })
        .returning({ id: DraftFile.id });
    return draft!.id;
}

describe.skipIf(!runDbTests)("S3 uploads before the transaction (DB)", () => {
    async function captionDownload(fence: ReconcileContext["fence"]) {
        await insertLibrary();
        const [media] = await db
            .insert(Media)
            .values({
                library_id: libraryId,
                eid: `caption-${crypto.randomUUID()}`,
                title: "",
                description: "",
                type: MediaType.VIDEO,
                sort_order: 0,
            })
            .returning({ id: Media.id });
        const [caption] = await db
            .insert(MediaCaption)
            .values({
                media_id: media!.id,
                origin: AssetOrigin.FILE,
                source_urls: [`${base()}/source/caption.srt`],
                source_key: "caption",
                status: SyncStatus.PENDING,
            })
            .returning({ id: MediaCaption.id });
        await downloadPipeline.reconcile({
            subjectKind: "media_caption",
            subjectId: caption!.id,
            libraryId,
            space: null,
            priority: Priority.CHANGE,
            signal: new AbortController().signal,
            fence,
        });
        const [after] = await db.select().from(MediaCaption).where(eq(MediaCaption.id, caption!.id));
        const files = await db.select().from(DbFile).where(newFiles());
        return { caption: after!, files };
    }

    test("a downloaded caption uploads its source and WebVTT before the transaction that activates them", async () => {
        const { caption, files } = await captionDownload(async () => {});

        expect(writes).toHaveLength(2);
        expect(writes.every((write) => write.openTransactions === 0)).toBe(true);
        expect(caption.status).toBe(SyncStatus.COMPLETED);
        expect(files.map((file) => file.status)).toEqual([FileStatus.ACTIVE, FileStatus.ACTIVE]);
        expect(files.map((file) => file.id).sort()).toEqual([caption.source_file_id!, caption.vtt_file_id!].sort());
        const vtt = files.find((file) => file.id === caption.vtt_file_id)!;
        expect(new TextDecoder().decode(objects.get(vtt.path))).toContain("WEBVTT");
    });

    test("a rolled back caption download leaves its uploaded files UPLOADED and none ACTIVE", async () => {
        let fences = 0;
        // The first fence marks the source as downloading; the second runs in the transaction that completes it.
        const { caption, files } = await captionDownload(async () => {
            if (++fences === 2) throw new Error("fenced out");
        });

        expect(writes).toHaveLength(2);
        expect(writes.every((write) => write.openTransactions === 0)).toBe(true);
        expect(caption.status).not.toBe(SyncStatus.COMPLETED);
        expect(caption.source_file_id).toBeNull();
        expect(caption.vtt_file_id).toBeNull();
        expect(files).toHaveLength(2);
        expect(files.map((file) => file.status)).toEqual([FileStatus.UPLOADED, FileStatus.UPLOADED]);
    });

    test("a draft uploads its WebVTT, embedded captions and lyrics before the transaction; a rollback leaves them UPLOADED", async () => {
        await insertLibrary();
        const songDraft = await insertDraft("song.mkv", song, "video/x-matroska", "mkv");
        const captionDraft = await insertDraft("caption.srt", new TextEncoder().encode(SRT), "application/x-subrip", "srt");

        const [prepared] = await prepareDrafts(libraryId, [
            {
                title: "song",
                description: "",
                type: MediaType.AUDIO,
                tag_ids: [],
                originals: [songDraft],
                cover: null,
                captions: [{ draft_file_id: captionDraft, language: "en", label: null, is_default: true }],
            },
        ]);
        // The uploaded caption's WebVTT, the embedded caption's WebVTT and the lyrics' LRC.
        expect(writes).toHaveLength(3);
        expect(writes.every((write) => write.openTransactions === 0)).toBe(true);
        const uploadedIds = (await db.select({ id: DbFile.id, path: DbFile.path }).from(DbFile).where(newFiles()))
            .filter((file) => writes.some((write) => write.key === file.path))
            .map((file) => file.id);
        expect(uploadedIds).toHaveLength(3);

        await expect(
            db.transaction(async (tx) => {
                await createMediaFromDraft({ tx, libraryId, prepared: prepared!, sortOrder: 0, now: Temporal.Now.instant() });
                throw new Error("rolled back");
            }),
        ).rejects.toThrow("rolled back");

        expect((await filesAfter(uploadedIds)).map((file) => file.status)).toEqual([
            FileStatus.UPLOADED,
            FileStatus.UPLOADED,
            FileStatus.UPLOADED,
        ]);
        expect(await db.select().from(Media).where(eq(Media.id, prepared!.mediaId))).toHaveLength(0);
        const drafts = await db.select({ status: DraftFile.status }).from(DraftFile).where(eq(DraftFile.library_id, libraryId));
        expect(drafts.map((draft) => draft.status)).toEqual([DraftFileStatus.DRAFT, DraftFileStatus.DRAFT]);

        // The same uploads are taken by a transaction that commits.
        await db.transaction((tx) =>
            createMediaFromDraft({ tx, libraryId, prepared: prepared!, sortOrder: 0, now: Temporal.Now.instant() }),
        );
        expect(writes).toHaveLength(3);
        expect((await filesAfter(uploadedIds)).map((file) => file.status)).toEqual([
            FileStatus.ACTIVE,
            FileStatus.ACTIVE,
            FileStatus.ACTIVE,
        ]);
        const captions = await db.select().from(MediaCaption).where(eq(MediaCaption.media_id, prepared!.mediaId));
        expect(captions.map((caption) => caption.origin).sort()).toEqual([AssetOrigin.EMBEDDED, AssetOrigin.FILE]);
        expect(captions.every((caption) => caption.status === SyncStatus.COMPLETED)).toBe(true);
        const lyrics = await db.select().from(MediaLyrics).where(eq(MediaLyrics.media_id, prepared!.mediaId));
        expect(lyrics).toHaveLength(1);
        expect(uploadedIds).toContain(lyrics[0]!.lrc_file_id!);
    });
});
