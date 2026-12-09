import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { File as DbFile, FileStatus } from "@/db/schema";
import { db, type DbClient } from "@/global/db";
import { s3 } from "@/global/s3";
import { normalizeFileExtension } from "@/lib/utils/file";

export type FileRow = typeof DbFile.$inferSelect;

/** Thrown when activating an uploaded file finds it missing or no longer in UPLOADED (e.g. claimed for cleanup). */
export class FileActivationError extends Error {
    constructor(public readonly fileId: string) {
        super(`File ${fileId} cannot be activated`);
        this.name = "FileActivationError";
    }
}

/** Immutable v3 object key derived solely from the File row id, sharded by its random tail hex digits. */
export function fileKey(id: string, ext: string): string {
    const cleanExt = normalizeFileExtension(ext) || "bin";
    return `v3/f/${id.slice(-2)}/${id}.${cleanExt}`;
}

/** Creates a PENDING File row with an immutable v3 key before any object write starts. */
export async function createPendingFile(
    client: DbClient,
    options: {
        bucket: string;
        mimeType: string;
        extension: string;
        size?: number | null;
        hash?: string | null;
    },
): Promise<FileRow> {
    const id = uuidv7();
    const extension = normalizeFileExtension(options.extension) || "bin";
    const path = fileKey(id, extension);
    const [file] = await client
        .insert(DbFile)
        .values({
            id,
            path,
            bucket: options.bucket,
            mime_type: options.mimeType,
            extension,
            size: options.size ?? null,
            hash: options.hash ?? null,
            status: FileStatus.PENDING,
        })
        .returning();
    return file!;
}

/** Marks a PENDING File row as UPLOADED once the S3 object is confirmed to exist. Returns null if not PENDING. */
export async function markFileUploaded(
    client: DbClient,
    fileId: string,
    patch?: { size?: number | null; mimeType?: string; extension?: string },
): Promise<FileRow | null> {
    const [file] = await client
        .update(DbFile)
        .set({
            status: FileStatus.UPLOADED,
            ...(patch?.size !== undefined ? { size: patch.size } : {}),
            ...(patch?.mimeType !== undefined ? { mime_type: patch.mimeType } : {}),
            ...(patch?.extension !== undefined ? { extension: normalizeFileExtension(patch.extension) || "bin" } : {}),
        })
        .where(and(eq(DbFile.id, fileId), eq(DbFile.status, FileStatus.PENDING)))
        .returning();
    return file ?? null;
}

/** Transitions an UPLOADED File row to ACTIVE inside the referencing business transaction; throws if not UPLOADED. */
export async function activateFile(tx: DbClient, fileId: string): Promise<FileRow> {
    const [file] = await tx
        .update(DbFile)
        .set({ status: FileStatus.ACTIVE })
        .where(and(eq(DbFile.id, fileId), eq(DbFile.status, FileStatus.UPLOADED)))
        .returning();
    if (!file) throw new FileActivationError(fileId);
    return file;
}

/** Marks active files as DELETED for delayed S3 purge; non-active files are left untouched. */
export async function softDeleteFiles(
    client: DbClient,
    fileIds: readonly (string | null | undefined)[],
    deleteTime: Temporal.Instant = Temporal.Now.instant(),
): Promise<void> {
    const ids = [...new Set(fileIds.filter((id): id is string => Boolean(id)))];
    if (ids.length === 0) return;
    await client
        .update(DbFile)
        .set({ status: FileStatus.DELETED, delete_time: deleteTime })
        .where(and(inArray(DbFile.id, ids), eq(DbFile.status, FileStatus.ACTIVE)));
}

/**
 * Registers a PENDING row outside any caller transaction, writes the object to S3, and transitions it to UPLOADED.
 * Callers must call `activateFile(tx, file.id)` in the transaction that attaches a business reference.
 */
export async function uploadNewFile(options: {
    data: Uint8Array | ReadableStream | Blob;
    bucket: string;
    mimeType: string;
    extension: string;
    contentType?: string;
    size?: number | null;
    signal?: AbortSignal;
}): Promise<FileRow> {
    const pending = await createPendingFile(db, {
        bucket: options.bucket,
        mimeType: options.mimeType,
        extension: options.extension,
        size: options.size ?? null,
    });
    await s3.write(pending.path, options.data, {
        bucket: options.bucket,
        type: options.contentType ?? options.mimeType,
        contentLength: options.size ?? undefined,
        signal: options.signal,
    });
    options.signal?.throwIfAborted();
    const uploaded = await markFileUploaded(db, pending.id);
    if (!uploaded) throw new Error(`File ${pending.id} left PENDING before upload finished`);
    return uploaded;
}

/** Registers a PENDING row, copies an existing S3 object to its new immutable v3 key, and marks it UPLOADED. */
export async function copyToNewFile(options: {
    sourcePath: string;
    bucket: string;
    mimeType: string;
    extension: string;
    size?: number | null;
    signal?: AbortSignal;
}): Promise<FileRow> {
    const pending = await createPendingFile(db, {
        bucket: options.bucket,
        mimeType: options.mimeType,
        extension: options.extension,
        size: options.size ?? null,
    });
    await s3.copy(options.sourcePath, pending.path, { bucket: options.bucket, signal: options.signal });
    options.signal?.throwIfAborted();
    const uploaded = await markFileUploaded(db, pending.id);
    if (!uploaded) throw new Error(`File ${pending.id} left PENDING before copy finished`);
    return uploaded;
}
