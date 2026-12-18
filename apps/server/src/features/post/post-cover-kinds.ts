/**
 * The `post_cover` kinds of `download` and `preview` (docs/job_queue.md "Subject kinds"): the cover an import names for
 * a post (docs/content_model.zh-Hans.md "3.7 Post 封面"), rendered at the media sizes with the media recipe, so Board
 * cards and the detail header show it as they show a media. What it shares with inline images is in
 * post-image-kinds.ts.
 */
import { PostCover, PostCoverPreview } from "@/db/schema";
import { Aspect } from "@/infra/queue/pipelines";
import { MEDIA_RECIPE_VERSION, PREVIEW_PROFILES } from "@/lib/utils/preview_profiles";
import { postImageKinds, type FailedPostImage } from "./post-image-kinds";

/** A post has one cover at most, so its post names it. */
const nameFailedCovers = async (rows: readonly FailedPostImage[]) =>
    rows.map((row) => ({
        subjectKind: "post_cover" as const,
        subjectId: row.subjectId,
        label: null,
        error: row.error ?? "",
        time: row.time,
        ...(row.kind === undefined ? {} : { kind: row.kind }),
        post: { id: row.postId, url: row.postUrl || null, title: row.postTitle || null },
    }));

export const { download: postCoverDownloadKind, preview: postCoverPreviewKind } = postImageKinds({
    table: PostCover,
    previewTable: PostCoverPreview,
    previewSubject: PostCoverPreview.post_cover_id,
    sourceAspect: Aspect.POST_COVER_SOURCE,
    contentAspect: Aspect.POST_COVER_CONTENT,
    profiles: PREVIEW_PROFILES,
    recipeVersion: MEDIA_RECIPE_VERSION,
    name: nameFailedCovers,
});
