import { and, eq } from "drizzle-orm";
import { DraftFile, DraftFileStatus } from "@/db/schema";
import { softDeleteFiles } from "@/features/media/storage";
import type { Transaction } from "@/global/db";
import { TaggedError } from "better-result";
import { Code } from "@/lib/code";

export class DraftFileUnavailableError extends TaggedError("DraftFileUnavailableError")<{
    draftFileId: string;
    message?: string;
}> {
    get code(): Code {
        return Code.INVALID_PARAMETER;
    }
    get httpStatus(): number {
        return 400;
    }
}

export async function consumeDraftFile(tx: Transaction, draftFileId: string, libraryId: string): Promise<string> {
    const [updatedDraft] = await tx
        .update(DraftFile)
        .set({
            status: DraftFileStatus.CONSUMED,
            update_time: Temporal.Now.instant(),
        })
        .where(and(eq(DraftFile.id, draftFileId), eq(DraftFile.library_id, libraryId), eq(DraftFile.status, DraftFileStatus.DRAFT)))
        .returning({ file_id: DraftFile.file_id });

    if (!updatedDraft) {
        throw new DraftFileUnavailableError({
            draftFileId,
            message: `Draft file ${draftFileId} is invalid or already consumed`,
        });
    }

    return updatedDraft.file_id;
}

export async function deleteDraftFile(tx: Transaction, draftFileId: string, libraryId: string): Promise<boolean> {
    const now = Temporal.Now.instant();
    const [updatedDraft] = await tx
        .update(DraftFile)
        .set({
            status: DraftFileStatus.DELETED,
            update_time: now,
        })
        .where(and(eq(DraftFile.id, draftFileId), eq(DraftFile.library_id, libraryId), eq(DraftFile.status, DraftFileStatus.DRAFT)))
        .returning({ file_id: DraftFile.file_id });

    if (!updatedDraft) return false;

    await softDeleteFiles(tx, [updatedDraft.file_id], now);

    return true;
}
