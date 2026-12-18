import { and, eq, inArray, or } from "drizzle-orm";
import { DeleteStatus, Media } from "@/db/schema";
import { ownersOfSubjects, reportSubjects, subjectsOf } from "@/features/ingest/download-kinds";
import { retrySources } from "@/features/ingest/download-pipeline";
import { lockPosts } from "@/features/media/composition";
import { canReachItems, type LibraryAuth } from "@/features/library/access";
import { restartableTransaction } from "@/global/db";
import type { SubjectKind } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { RetrySyncError } from "./errors";
import type { RetrySyncInput } from "./schema";

/** Kinds of `download` whose rows belong to a post directly, each counted on its own. */
const POST_IMAGE_KINDS = new Set<SubjectKind>(["inline_image", "post_cover"]);

export async function retrySync(input: RetrySyncInput, auth: LibraryAuth) {
    if (!(await canReachItems(input.post_ids ?? [], input.media_ids ?? [], auth))) {
        throw new RetrySyncError("One or more items were not found");
    }

    // Retrying a post retries all of its media, its inline images and its cover: their source rows that failed for a
    // retryable reason go back to PENDING and download again. A source the platform refused or that cannot be read
    // stays failed until it changes, so the count is of the media and post images that actually had something to retry.
    return restartableTransaction(async (tx) => {
        await lockPosts(tx, { postIds: input.post_ids, mediaIds: input.media_ids });
        const mediaFilters = [
            ...(input.post_ids?.length ? [inArray(Media.post_id, input.post_ids)] : []),
            ...(input.media_ids?.length ? [inArray(Media.id, input.media_ids)] : []),
        ];
        const media = await tx
            .select({ id: Media.id })
            .from(Media)
            .where(and(or(...mediaFilters), eq(Media.delete_status, DeleteStatus.ACTIVE)));

        const subjects = await subjectsOf(tx, { postIds: input.post_ids ?? [], mediaIds: media.map((row) => row.id) }, "all");
        const retried = await retrySources(tx, subjects, false);
        await reportSubjects(tx, retried, Priority.CHANGE);
        const { mediaIds = [] } = await ownersOfSubjects(tx, retried);
        const images = retried.filter((subject) => POST_IMAGE_KINDS.has(subject.subjectKind));
        return { retriedCount: mediaIds.length + images.length };
    });
}
