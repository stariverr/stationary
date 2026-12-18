/**
 * Every table of images a post owns directly, in the order their kinds are declared (docs/job_queue.md "Subject kinds").
 * The `download` and `preview` kinds of these tables come from this list, and so does every lifecycle of their post:
 * hard delete, moving to another library, copying and the daily sweep of orphans. A table added here is reached by all
 * of them; the delete registry's contract test fails for a table of post images left out
 * (docs/delete_engine.zh-Hans.md "2.3 防漏守卫（契约测试）").
 */
import type { DbClient, Transaction } from "@/global/db";
import { inlineImages } from "./inline-image-kinds";
import { postCovers } from "./post-cover-kinds";
import type { PostImageKindName, PostImages } from "./post-image-kinds";

export const POST_IMAGES: readonly PostImages[] = [inlineImages, postCovers];

/** One kind of every table of post images, by its subject kind, for the registries of `download` and `preview`. */
export function postImageKindsOf<K extends "download" | "preview">(pipeline: K): Record<PostImageKindName, PostImages[K]> {
    return Object.fromEntries(POST_IMAGES.map((images) => [images.subjectKind, images[pipeline]])) as Record<
        PostImageKindName,
        PostImages[K]
    >;
}

/** Deletes every image of posts deleted for good, with their previews; their files are soft deleted. */
export async function deletePostImages(client: DbClient, postIds: readonly string[]): Promise<void> {
    for (const images of POST_IMAGES) await images.deleteOfPosts(client, postIds);
}

/** Points the images of posts that moved at their new library; the caller relocates their queued work. */
export async function movePostImages(client: DbClient, postIds: readonly string[], libraryId: string): Promise<void> {
    for (const images of POST_IMAGES) await images.moveToLibrary(client, postIds, libraryId);
}

/** Copies the images of posts into their copies, for `download` to copy their files once `.source` is reported. */
export async function copyPostImages(tx: Transaction, copies: ReadonlyMap<string, string>, libraryId: string): Promise<void> {
    for (const images of POST_IMAGES) await images.copyToPosts(tx, copies, libraryId);
}
