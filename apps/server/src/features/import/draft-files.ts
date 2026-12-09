import crypto from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import { DraftFile, DraftFileStatus, File as DbFile, FileStatus, Library } from "@/db/schema";
import { activateFile, createPendingFile, FileActivationError, markFileUploaded } from "@/features/media/storage";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { getExtensionByMimeType, getFileExtension, getMimeTypeByExt, isGenericMimeType, normalizeMimeType } from "@/lib/utils/file";
import { deleteDraftFile as deleteDraftFileTx } from "./draft-file";
import { reachableLibraryFilter, type LibraryAuth } from "@/features/library/access";
import { assertLibraryAccess } from "./access";
import { ImportError } from "./errors";
import type { ConfirmDraftInput, PresignDraftInput } from "./schema";

function generateUploadToken(libraryId: string, fileId: string, path: string, expiresAt: number): string {
    const data = `${libraryId}:${fileId}:${path}:${expiresAt}`;
    const hmac = crypto.createHmac("sha256", env.AUTH_SECRET);
    hmac.update(data);
    const signature = hmac.digest("hex");
    return `${expiresAt}.${signature}`;
}

function verifyUploadToken(libraryId: string, fileId: string, path: string, token: string): boolean {
    try {
        const [expiresAtStr, signature] = token.split(".");
        if (!expiresAtStr || !signature) return false;

        const expiresAt = parseInt(expiresAtStr, 10);
        const nowMs = Temporal.Now.instant().epochMilliseconds;
        if (nowMs > expiresAt) return false;

        const data = `${libraryId}:${fileId}:${path}:${expiresAt}`;
        const hmac = crypto.createHmac("sha256", env.AUTH_SECRET);
        hmac.update(data);
        const expectedSignature = hmac.digest("hex");

        const sigBuf = Buffer.from(signature, "hex");
        const expectedBuf = Buffer.from(expectedSignature, "hex");
        if (sigBuf.length !== expectedBuf.length) return false;
        return crypto.timingSafeEqual(sigBuf, expectedBuf);
    } catch {
        return false;
    }
}

export async function presignDraftUpload(input: PresignDraftInput, auth: LibraryAuth) {
    await assertLibraryAccess(input.library_id, auth);

    const ext = getFileExtension(input.fileName) || "bin";
    const mimeType = getMimeTypeByExt(ext);
    const file = await createPendingFile(db, {
        bucket: env.S3_BUCKET,
        mimeType,
        extension: ext,
        size: null,
    });

    const uploadUrl = await s3.getUploadPresignedUrl(file.path, {
        bucket: env.S3_BUCKET,
        contentType: mimeType,
        expiresInSeconds: 3600,
    });

    const expiresAt = Temporal.Now.instant().add({ hours: 1 }).epochMilliseconds;
    const uploadToken = generateUploadToken(input.library_id, file.id, file.path, expiresAt);

    return {
        url: uploadUrl,
        file_id: file.id,
        path: file.path,
        bucket: env.S3_BUCKET,
        mime_type: mimeType,
        upload_token: uploadToken,
    };
}

export async function confirmDraftUpload(input: ConfirmDraftInput, auth: LibraryAuth) {
    await assertLibraryAccess(input.library_id, auth);

    if (!verifyUploadToken(input.library_id, input.file_id, input.path, input.upload_token)) {
        throw new ImportError("INVALID_PARAMETER", "Invalid or expired upload token");
    }

    const fileExtension = getFileExtension(input.fileName) || "bin";
    const pathExtension = getFileExtension(input.path);
    const expectedMimeType = getMimeTypeByExt(fileExtension);

    if (input.bucket !== env.S3_BUCKET) {
        throw new ImportError("INVALID_PARAMETER", "Draft upload bucket does not match the presigned upload");
    }
    if (pathExtension !== fileExtension) {
        throw new ImportError("INVALID_PARAMETER", "Draft upload path does not match the selected file");
    }
    if (input.mime_type !== expectedMimeType) {
        throw new ImportError("INVALID_PARAMETER", "Draft MIME type does not match the selected file");
    }

    const [fileRow] = await db.select().from(DbFile).where(eq(DbFile.id, input.file_id)).limit(1);
    if (!fileRow || fileRow.path !== input.path || fileRow.bucket !== env.S3_BUCKET) {
        throw new ImportError("INVALID_PARAMETER", "Draft file record does not match the presigned upload");
    }
    if (fileRow.status !== FileStatus.PENDING) {
        throw new ImportError("CONFLICT", "Draft upload is already confirmed or expired");
    }

    const stat = await s3.stat(fileRow.path, { bucket: fileRow.bucket });
    if (!stat) {
        throw new ImportError("INVALID_PARAMETER", "Uploaded object does not exist in storage");
    }

    let detected: { mimeType: string; extension: string } | null = null;
    if (isGenericMimeType(fileRow.mime_type) && stat.size > 0) {
        const headerBytes = 4100;
        const header = await s3.read(fileRow.path, {
            bucket: fileRow.bucket,
            maxBytes: headerBytes,
            range: { start: 0, end: Math.min(stat.size - 1, headerBytes - 1) },
        });
        const detectedType = await fileTypeFromBuffer(header);
        if (detectedType) {
            const mimeType = normalizeMimeType(detectedType.mime);
            detected = { mimeType, extension: getExtensionByMimeType(mimeType) ?? detectedType.ext };
        }
    }

    const uploadedFile = await markFileUploaded(db, fileRow.id, {
        size: stat.size,
        ...(detected ? { mimeType: detected.mimeType, extension: detected.extension } : {}),
    });
    if (!uploadedFile) {
        throw new ImportError("CONFLICT", "Draft upload is already confirmed or expired");
    }

    try {
        return await db.transaction(async (tx) => {
            const activatedFile = await activateFile(tx, uploadedFile.id);
            const [createdDraft] = await tx
                .insert(DraftFile)
                .values({
                    file_id: activatedFile.id,
                    library_id: input.library_id,
                    owner_id: auth.ownerId,
                    original_name: input.fileName,
                    status: DraftFileStatus.DRAFT,
                })
                .returning();

            return {
                id: createdDraft!.id,
                file_id: activatedFile.id,
                name: createdDraft!.original_name,
                size: activatedFile.size ?? 0,
                mime_type: activatedFile.mime_type,
                url: buildCdnUrl(activatedFile.bucket, activatedFile.path),
                create_time: createdDraft!.create_time.toString(),
            };
        });
    } catch (error) {
        if (error instanceof FileActivationError) {
            throw new ImportError("CONFLICT", "Draft upload was claimed or already confirmed");
        }
        throw error;
    }
}

export async function listDraftFiles(libraryId: string, auth: LibraryAuth) {
    await assertLibraryAccess(libraryId, auth);

    const list = await db
        .select({ draft: DraftFile, file: DbFile })
        .from(DraftFile)
        .innerJoin(DbFile, eq(DraftFile.file_id, DbFile.id))
        .where(and(eq(DraftFile.library_id, libraryId), eq(DraftFile.status, DraftFileStatus.DRAFT), eq(DbFile.status, FileStatus.ACTIVE)))
        .orderBy(desc(DraftFile.create_time));

    return list.map((item) => ({
        id: item.draft.id,
        file_id: item.draft.file_id,
        name: item.draft.original_name,
        size: item.file.size,
        mime_type: item.file.mime_type,
        url: buildCdnUrl(item.file.bucket, item.file.path),
        create_time: item.draft.create_time.toString(),
    }));
}

export async function deleteDraftFile(draftFileId: string, auth: LibraryAuth) {
    const [row] = await db
        .select({ library_id: DraftFile.library_id })
        .from(DraftFile)
        .innerJoin(Library, eq(Library.id, DraftFile.library_id))
        .where(and(eq(DraftFile.id, draftFileId), reachableLibraryFilter(auth)))
        .limit(1);
    if (!row) {
        throw new ImportError("NOT_FOUND", "Draft file not found");
    }

    const deleted = await db.transaction((tx) => deleteDraftFileTx(tx, draftFileId, row.library_id));
    if (!deleted) {
        throw new ImportError("CONFLICT", "Draft file is already consumed or deleted");
    }

    return { success: true };
}
