import { db } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import type { PostItemData } from "./schema";
import { saveIngestMetadata } from "./persistence";
import { reportSources } from "./download-kinds";

export interface IngestPostCommand {
    postData: PostItemData;
    targetLibraryId: string;
}

export const IngestPipeline = {
    /** Saves one post's metadata and reports its media sources and metadata as changed, which queues their downloads and search documents. */
    async processPostIngest(command: IngestPostCommand): Promise<{ postId: string }> {
        try {
            return await ingestOnce(command);
        } catch (cause) {
            // Two syncs may create the same post at once, such as replies that each bring the root of their
            // conversation as context. The library lock is shared, so the later insert fails on the unique index once the
            // earlier one commits; run again, and it finds the post and updates it.
            if (!isPostIdentityConflict(cause)) throw cause;
            return await ingestOnce(command);
        }
    },
};

function isPostIdentityConflict(error: unknown): boolean {
    for (let current = error; current instanceof Error; current = current.cause) {
        const pg = current as Error & { code?: string; constraint?: string };
        if (pg.code === "23505" && pg.constraint === "post_library_source_eid_active_unique") return true;
    }
    return false;
}

async function ingestOnce({ postData, targetLibraryId }: IngestPostCommand): Promise<{ postId: string }> {
    return await db.transaction(async (tx) => {
        const saved = await saveIngestMetadata(postData, targetLibraryId, tx);
        if (saved.mediaIds.length > 0) {
            await reportSources(tx, { mediaIds: saved.mediaIds }, Priority.CHANGE);
            // The post's metadata describes its media in search.
            await markChanged(tx, Aspect.MEDIA_META, saved.mediaIds, Priority.CHANGE);
        }
        return { postId: saved.postId };
    });
}
