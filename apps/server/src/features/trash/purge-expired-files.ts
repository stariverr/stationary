import { NoSuchKey, NotFound } from "@aws-sdk/client-s3";
import { and, asc, eq, inArray, lt, or } from "drizzle-orm";
import { File as DbFile, FileStatus } from "@/db/schema";
import { db } from "@/global/db";
import { s3 } from "@/global/s3";
import { getErrorMessage } from "@/lib/utils/error";

const RETENTION_HOURS = 30 * 24;
const ORPHAN_HOURS = 24;
const PURGING_RETRY_HOURS = 1;
const BATCH_SIZE = 500;
const S3_DELETE_CONCURRENCY = 8;

export interface PurgeExpiredFilesResult {
    purgedCount: number;
    failedCount: number;
    errors: Array<{ fileId: string; error: string }>;
}

function isNotFoundS3Error(err: unknown): boolean {
    if (err instanceof NotFound || err instanceof NoSuchKey) return true;
    if (typeof err !== "object" || err === null) return false;
    const record = err as { name?: unknown; Code?: unknown; $metadata?: { httpStatusCode?: unknown } };
    return (
        record.name === "NotFound" || record.name === "NoSuchKey" || record.Code === "NoSuchKey" || record.$metadata?.httpStatusCode === 404
    );
}

/**
 * Atomically claims expired DELETED files, stale PENDING/UPLOADED orphans, and stuck PURGING retries as PURGING,
 * deletes their S3 objects with bounded concurrency, and deletes rows still in PURGING.
 */
export async function purgeExpiredFiles(): Promise<PurgeExpiredFilesResult> {
    let purgedCount = 0;
    let failedCount = 0;
    const errors: PurgeExpiredFilesResult["errors"] = [];

    while (true) {
        const now = Temporal.Now.instant();
        const deletedCutoff = now.subtract({ hours: RETENTION_HOURS });
        const orphanCutoff = now.subtract({ hours: ORPHAN_HOURS });
        const retryCutoff = now.subtract({ hours: PURGING_RETRY_HOURS });

        const claimIds = db
            .select({ id: DbFile.id })
            .from(DbFile)
            .where(
                or(
                    and(eq(DbFile.status, FileStatus.DELETED), lt(DbFile.delete_time, deletedCutoff)),
                    and(inArray(DbFile.status, [FileStatus.PENDING, FileStatus.UPLOADED]), lt(DbFile.create_time, orphanCutoff)),
                    and(eq(DbFile.status, FileStatus.PURGING), lt(DbFile.delete_time, retryCutoff)),
                ),
            )
            .orderBy(asc(DbFile.id))
            .limit(BATCH_SIZE)
            .for("update", { skipLocked: true });

        const claimed = await db
            .update(DbFile)
            .set({ status: FileStatus.PURGING, delete_time: now })
            .where(inArray(DbFile.id, claimIds))
            .returning({ id: DbFile.id, path: DbFile.path, bucket: DbFile.bucket });

        if (claimed.length === 0) break;

        let nextIndex = 0;
        const workerCount = Math.min(S3_DELETE_CONCURRENCY, claimed.length);
        await Promise.all(
            Array.from({ length: workerCount }, async () => {
                while (nextIndex < claimed.length) {
                    const file = claimed[nextIndex++]!;
                    try {
                        try {
                            await s3.delete(file.path, { bucket: file.bucket });
                        } catch (s3Err: unknown) {
                            if (!isNotFoundS3Error(s3Err)) {
                                throw s3Err;
                            }
                        }

                        const deleted = await db
                            .delete(DbFile)
                            .where(and(eq(DbFile.id, file.id), eq(DbFile.status, FileStatus.PURGING)))
                            .returning({ id: DbFile.id });
                        if (deleted.length > 0) purgedCount++;
                    } catch (e: unknown) {
                        failedCount++;
                        errors.push({ fileId: file.id, error: getErrorMessage(e) });
                    }
                }
            }),
        );
    }

    return { purgedCount, failedCount, errors };
}
