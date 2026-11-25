import { db } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import type { PostItemData } from "./schema";
import { saveIngestMetadata } from "./persistence";

export interface IngestProcessResult {
    postId: string;
    skipped: boolean;
}

export interface IngestPostCommand {
    postData: PostItemData;
    targetLibraryId: string;
}

export const IngestPipeline = {
    /** Saves one post's metadata and reports its media sources and metadata as changed, which queues their downloads and search documents. */
    async processPostIngest({ postData, targetLibraryId }: IngestPostCommand): Promise<IngestProcessResult> {
        const saveResult = await db.transaction(async (tx) => {
            const saved = await saveIngestMetadata(postData, targetLibraryId, tx);
            if (saved.skipUpdate) return saved;
            if (saved.mediaIds.length > 0) {
                await markChanged(tx, Aspect.MEDIA_SOURCE, saved.mediaIds, Priority.CHANGE);
                // The post's metadata describes its media in search.
                await markChanged(tx, Aspect.MEDIA_META, saved.mediaIds, Priority.CHANGE);
            }
            return saved;
        });

        return { postId: saveResult.postId, skipped: saveResult.skipUpdate };
    },
};
