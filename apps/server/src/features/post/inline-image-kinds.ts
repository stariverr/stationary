/**
 * The `inline_image` table (docs/job_queue.md "Subject kinds"): the images a post's Markdown description shows inline
 * (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"), rendered at the READING size with their own recipe.
 * What they share with the post's cover is in post-image-kinds.ts.
 */
import { inArray } from "drizzle-orm";
import { InlineImage, InlineImagePreview, Post, PostFormat } from "@/db/schema";
import { db } from "@/global/db";
import { Aspect } from "@/infra/queue/pipelines";
import type { PipelineFailure } from "@/infra/queue/types";
import { inlineImageRefs } from "@/lib/markdown/body";
import { INLINE_IMAGE_PROFILES, INLINE_IMAGE_RECIPE_VERSION } from "@/lib/utils/preview_profiles";
import { postImageKinds, type FailedPostImage } from "./post-image-kinds";

/** The `eid`s a description references; a TEXT description shows no images. */
export async function bodyImageRefs(description: string, format: PostFormat): Promise<Set<string>> {
    return new Set(format === PostFormat.MARKDOWN ? await inlineImageRefs(description) : []);
}

/**
 * Names failed images for the jobs page by their post and their place in its description, read from the description
 * once per post: rows exist only for the images it references, in the order it first does.
 */
async function nameFailedImages(rows: readonly FailedPostImage[]): Promise<PipelineFailure[]> {
    const postIds = [...new Set(rows.map((row) => row.postId))];
    const posts =
        postIds.length === 0
            ? []
            : await db
                  .select({ id: Post.id, description: Post.description, format: Post.format })
                  .from(Post)
                  .where(inArray(Post.id, postIds));
    const order = new Map<string, string[]>();
    for (const post of posts) order.set(post.id, [...(await bodyImageRefs(post.description, post.format))]);
    return rows.map((row) => {
        const position = (order.get(row.postId) ?? []).indexOf(row.eid) + 1;
        return {
            subjectKind: "inline_image",
            subjectId: row.subjectId,
            label: null,
            error: row.error ?? "",
            time: row.time,
            ...(row.kind === undefined ? {} : { kind: row.kind }),
            inlineImage: { id: row.subjectId, position: position > 0 ? position : null },
            post: { id: row.postId, url: row.postUrl || null, title: row.postTitle || null },
        };
    });
}

export const inlineImages = postImageKinds({
    subjectKind: "inline_image",
    table: InlineImage,
    previewTable: InlineImagePreview,
    previewSubject: InlineImagePreview.inline_image_id,
    sourceAspect: Aspect.INLINE_IMAGE_SOURCE,
    contentAspect: Aspect.INLINE_IMAGE_CONTENT,
    profiles: INLINE_IMAGE_PROFILES,
    recipeVersion: INLINE_IMAGE_RECIPE_VERSION,
    name: nameFailedImages,
});
