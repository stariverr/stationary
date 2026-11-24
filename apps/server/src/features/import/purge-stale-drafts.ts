import { and, asc, eq, gt, lt } from "drizzle-orm";
import { DraftFile, DraftFileStatus, File as DbFile } from "@/db/schema";
import { db } from "@/global/db";
import { s3 } from "@/global/s3";
import { getErrorMessage } from "@/lib/utils/error";

const STALE_HOURS = 2;
const BATCH_SIZE = 500;

export interface PurgeStaleDraftsResult {
    purgedCount: number;
    failedCount: number;
    errors: Array<{ draftId: string; error: string }>;
}

/** Deletes PENDING uploads that were never confirmed, with their objects and file rows. */
export async function purgeStaleDrafts(): Promise<PurgeStaleDraftsResult> {
    const cutoff = Temporal.Now.instant().subtract({ hours: STALE_HOURS });

    let purgedCount = 0;
    let failedCount = 0;
    const errors: PurgeStaleDraftsResult["errors"] = [];
    // Walk by id so a draft that fails stays behind for the next run instead of being refetched forever.
    let lastId: string | undefined;

    while (true) {
        const staleDrafts = await db
            .select({
                draftId: DraftFile.id,
                fileId: DbFile.id,
                filePath: DbFile.path,
                fileBucket: DbFile.bucket,
            })
            .from(DraftFile)
            .innerJoin(DbFile, eq(DraftFile.file_id, DbFile.id))
            .where(
                and(
                    eq(DraftFile.status, DraftFileStatus.PENDING),
                    lt(DraftFile.create_time, cutoff),
                    lastId ? gt(DraftFile.id, lastId) : undefined,
                ),
            )
            .orderBy(asc(DraftFile.id))
            .limit(BATCH_SIZE);

        if (staleDrafts.length === 0) break;

        for (const draft of staleDrafts) {
            try {
                try {
                    await s3.delete(draft.filePath, { bucket: draft.fileBucket });
                } catch (s3Err: any) {
                    if (s3Err.name !== "NotFound" && s3Err.name !== "NoSuchKey") {
                        throw s3Err;
                    }
                }

                await db.transaction(async (tx) => {
                    await tx.delete(DraftFile).where(eq(DraftFile.id, draft.draftId));
                    await tx.delete(DbFile).where(eq(DbFile.id, draft.fileId));
                });
                purgedCount++;
            } catch (e) {
                failedCount++;
                errors.push({ draftId: draft.draftId, error: getErrorMessage(e) });
            }
        }

        lastId = staleDrafts[staleDrafts.length - 1]!.draftId;
    }

    return { purgedCount, failedCount, errors };
}
