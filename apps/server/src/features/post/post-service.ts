import { and, count, eq, isNull, inArray } from "drizzle-orm";
import { db, Transaction } from "@/global/db";
import { DeleteStatus, Media, Post, POST_EDITABLE_FIELDS, PostTag, Tag, TagSource } from "@/db/schema";
import { lockPosts, refreshPostSyncStatus } from "@/features/media/composition";
import { markMediaMetaChanged, markPostMetaChanged } from "@/features/media/meta-changes";
import { renumberPostMedia } from "@/features/media/sort-order";
import { changedFields, withValues } from "@/features/media/ownership";
import { setPostBody, type PostRowWrite } from "./post-body";

export type PostServiceErrorKind = "NOT_FOUND" | "INVALID_PARAMETER";

export class PostServiceError extends Error {
    constructor(
        public readonly kind: PostServiceErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "PostServiceError";
    }
}

/**
 * Transactional helper to replace post tags.
 * Computes a diff of existing vs new tags to minimize database operations,
 * deleting only removed associations and inserting only new ones. Kept links keep their source; new ones are the user's.
 *
 * @param tx - The active database transaction
 * @param postId - ID of the target post
 * @param libraryId - ID of the parent library
 * @param tagIds - List of new tag IDs to associate
 */
export async function replacePostTagsTx(tx: Transaction, postId: string, libraryId: string, tagIds: string[]) {
    const [post] = await tx
        .select({ id: Post.id, library_id: Post.library_id, delete_status: Post.delete_status })
        .from(Post)
        .where(eq(Post.id, postId))
        .limit(1);
    if (!post || post.delete_status !== DeleteStatus.ACTIVE || post.library_id !== libraryId) {
        throw new PostServiceError("INVALID_PARAMETER", "Post does not belong to the supplied active library");
    }

    const newIds = new Set(tagIds);
    if (newIds.size > 0) {
        const validTags = await tx
            .select({ id: Tag.id })
            .from(Tag)
            .where(and(eq(Tag.library_id, libraryId), inArray(Tag.id, [...newIds])));
        if (validTags.length !== newIds.size) {
            throw new PostServiceError("INVALID_PARAMETER", "One or more tags do not belong to the post library");
        }
    }

    // 1. Fetch current tag associations for the post
    const existing = await tx.select({ tag_id: PostTag.tag_id }).from(PostTag).where(eq(PostTag.post_id, postId));
    const existingIds = new Set(existing.map((r) => r.tag_id));

    // 2. Identify associations to remove and to add
    const toDelete = Array.from(existingIds.difference(newIds));
    const toInsert = Array.from(newIds.difference(existingIds));

    // 3. Perform batch deletions for removed tags
    if (toDelete.length > 0) {
        await tx.delete(PostTag).where(and(eq(PostTag.post_id, postId), inArray(PostTag.tag_id, toDelete)));
    }

    // 4. Perform batch insertions for new tags
    if (toInsert.length > 0) {
        await tx.insert(PostTag).values(
            toInsert.map((tagId) => ({
                post_id: postId,
                tag_id: tagId,
                source: TagSource.USER,
            })),
        );
    }
    if (toDelete.length > 0 || toInsert.length > 0) await markPostMetaChanged(tx, [postId]);
}

/**
 * Service to handle business logic for Posts.
 */
export const PostService = {
    /**
     * Updates post details such as title, description, published time, and URL.
     *
     * @param id - The ID of the post to update
     * @param fields - Partial set of fields to update
     * @returns The updated post record
     */
    async updateInfo(
        id: string,
        fields: {
            title?: string;
            description?: string;
            published_time?: Temporal.Instant | null;
            url?: string | null;
        },
    ) {
        const updateFields: Partial<PostRowWrite> = {
            update_time: Temporal.Now.instant(),
        };
        if (fields.title !== undefined) updateFields.title = fields.title;
        if (fields.published_time !== undefined) updateFields.published_time = fields.published_time;
        if (fields.url !== undefined) updateFields.url = fields.url;

        return db.transaction(async (tx) => {
            const active = and(eq(Post.id, id), eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time));
            const [current] = await tx.select().from(Post).where(active).for("update");
            if (!current) {
                throw new PostServiceError("NOT_FOUND", "Post not found or is in recycle bin");
            }
            // What the edit changes is the user's from now on: imports leave it (docs/ingest.md "The sync never undoes the user's fixes").
            const edited = changedFields(current, fields, POST_EDITABLE_FIELDS);
            await tx
                .update(Post)
                .set({ ...updateFields, user_edited_fields: withValues(Post.user_edited_fields, edited) })
                .where(active);
            // The body keeps its format. An image the edit stops referencing is dropped: the user removed it on purpose.
            if (edited.includes("description")) {
                await setPostBody(tx, current, { description: fields.description!, format: current.format });
            }
            await markPostMetaChanged(tx, [id]);
            const [saved] = await tx.select().from(Post).where(eq(Post.id, id));
            return saved!;
        });
    },

    /**
     * Wraps the tag replacement helper inside a database transaction.
     * Fast-fails outside transaction if no changes are needed.
     *
     * @param id - The ID of the post
     * @param libraryId - The ID of the library the post belongs to
     * @param tagIds - List of tag IDs to assign
     * @returns The resolved list of tag IDs
     */
    async replaceTags(id: string, libraryId: string, tagIds: string[]) {
        if (tagIds.length === 0) {
            const existingCount = await db
                .select({ count: count() })
                .from(PostTag)
                .where(eq(PostTag.post_id, id))
                .then((res) => res[0]?.count ?? 0);
            if (existingCount === 0) return [];
        }

        return db.transaction(async (tx) => {
            await replacePostTagsTx(tx, id, libraryId, tagIds);
            return tagIds;
        });
    },

    /**
     * Attaches media items to a post.
     * Performs boundary checks to verify that the media items exist, are active,
     * belong to the correct library, and are not already attached to another post.
     * Calculates the sorting order to append them at the end.
     *
     * @param postId - ID of the target post
     * @param libraryId - ID of the parent library
     * @param mediaIds - List of media IDs to attach
     * @returns An object indicating success, number of attached items, and new total media count, or an error message
     */
    async bindMedia(postId: string, libraryId: string, mediaIds: string[]) {
        return db.transaction(async (tx) => {
            await lockPosts(tx, { postIds: [postId] });
            const [post] = await tx
                .select({ id: Post.id })
                .from(Post)
                .where(
                    and(
                        eq(Post.id, postId),
                        eq(Post.library_id, libraryId),
                        eq(Post.delete_status, DeleteStatus.ACTIVE),
                        isNull(Post.recycle_time),
                    ),
                )
                .limit(1);
            if (!post) throw new PostServiceError("NOT_FOUND", "Post not found or does not belong to the library");

            // Deduplicate input media IDs to avoid redundant processing
            const uniqueMediaIds = Array.from(new Set(mediaIds));

            // Fetch target media items that are
            // 1. Active
            // 2. Not in the recycle bin
            // 3. Belonging to the same library
            // The rows are locked, after the post, so a concurrent bind to another post cannot take them between
            // this check and the update below: it waits, then sees them bound here.
            const targetMedias = await tx
                .select({
                    id: Media.id,
                    post_id: Media.post_id,
                    library_id: Media.library_id,
                    delete_status: Media.delete_status,
                    recycle_time: Media.recycle_time,
                })
                .from(Media)
                .where(
                    and(
                        eq(Media.library_id, libraryId),
                        eq(Media.delete_status, DeleteStatus.ACTIVE),
                        inArray(Media.id, uniqueMediaIds),
                        isNull(Media.recycle_time),
                    ),
                )
                .for("update");

            // Validate that all requested media items were found
            if (targetMedias.length !== uniqueMediaIds.length) {
                throw new PostServiceError("INVALID_PARAMETER", "Some media items do not exist or are in the recycle bin");
            }

            // Ensure access control rules and single-association rules are respected
            for (const media of targetMedias) {
                if (media.post_id !== null && media.post_id !== postId) {
                    throw new PostServiceError(
                        "INVALID_PARAMETER",
                        `Media item ${media.id} is not isolated media, please unattach it from other post`,
                    );
                }
            }

            // Fetch current active media items already attached to the post to determine current sorting boundaries
            const currentActiveMedias = await tx
                .select({
                    id: Media.id,
                    sort_order: Media.sort_order,
                })
                .from(Media)
                .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
                .orderBy(Media.sort_order);

            // Compute the maximum sort order to append new items cleanly at the end
            let maxSortOrder = -1;
            for (const cam of currentActiveMedias) {
                if (cam.sort_order > maxSortOrder) {
                    maxSortOrder = cam.sort_order;
                }
            }

            // Attach new media items and update their sorting orders
            const attachedIds: string[] = [];
            for (const mediaId of uniqueMediaIds) {
                const isAlreadyAttached = currentActiveMedias.some((cam) => cam.id === mediaId);
                if (!isAlreadyAttached) {
                    maxSortOrder++;
                    await tx
                        .update(Media)
                        .set({
                            post_id: postId,
                            sort_order: maxSortOrder,
                            update_time: Temporal.Now.instant(),
                        })
                        .where(eq(Media.id, mediaId));
                    attachedIds.push(mediaId);
                }
            }
            // The post's title, description and tags now describe these media too.
            await markMediaMetaChanged(tx, attachedIds);

            // Recalculate total active media count for the post
            const totalActiveCount = await tx
                .select({ count: count() })
                .from(Media)
                .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
                .then((rows) => rows[0].count);

            // Sync the media count back to the post metadata
            await tx
                .update(Post)
                .set({
                    media_count: totalActiveCount,
                    update_time: Temporal.Now.instant(),
                })
                .where(eq(Post.id, postId));
            await refreshPostSyncStatus(tx, [postId]);

            return { success: true, attached: attachedIds.length, total: totalActiveCount };
        });
    },

    /**
     * Reorders the media items associated with a post using FOR UPDATE row locking and a single bulk UPDATE statement (CASE WHEN).
     *
     * @param postId - ID of the target post
     * @param mediaIds - Ordered list of media IDs representing the new order
     * @returns An object indicating success, or an error message
     */
    async reorderMedia(postId: string, mediaIds: string[]) {
        return db.transaction(async (tx) => {
            await lockPosts(tx, { postIds: [postId] });
            const [post] = await tx
                .select({ id: Post.id })
                .from(Post)
                .where(and(eq(Post.id, postId), eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time)));

            if (!post) {
                throw new PostServiceError("NOT_FOUND", "Post not found or is in recycle bin");
            }

            const uniqueMediaIds = Array.from(new Set(mediaIds));

            // Fetch currently active media items attached to the post
            const currentActiveMedias = await tx
                .select({ id: Media.id })
                .from(Media)
                .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)));

            const activeIdsSet = new Set(currentActiveMedias.map((m) => m.id));

            // Verify that the count matches
            if (uniqueMediaIds.length !== currentActiveMedias.length) {
                throw new PostServiceError("INVALID_PARAMETER", "Provided media list length does not match active post media list length");
            }

            // Verify that all provided media IDs belong to this post
            for (const mediaId of uniqueMediaIds) {
                if (!activeIdsSet.has(mediaId)) {
                    throw new PostServiceError("INVALID_PARAMETER", `Media item ${mediaId} is not active or does not belong to this post`);
                }
            }

            await renumberPostMedia(tx, postId, uniqueMediaIds);

            return { success: true };
        });
    },

    /**
     * Unbind a media item from a post
     * Resets the media item's post association, re-indexes the remaining media items
     * in a single bulk UPDATE query to keep sort order contiguous, and updates the post's cached media count.
     *
     * @param postId - ID of the post
     * @param mediaId - ID of the media item to remove
     * @returns An object indicating success and the new remaining media count, or an error message
     */
    async unbindMedia(postId: string, mediaId: string) {
        return db.transaction(async (tx) => {
            await lockPosts(tx, { postIds: [postId] });
            const [post] = await tx
                .select({ id: Post.id })
                .from(Post)
                .where(and(eq(Post.id, postId), eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time)));

            if (!post) {
                throw new PostServiceError("NOT_FOUND", "Post not found or is in recycle bin");
            }

            // Fetch target media item details
            const mediaRows = await tx
                .select({
                    id: Media.id,
                    post_id: Media.post_id,
                    library_id: Media.library_id,
                    delete_status: Media.delete_status,
                    recycle_time: Media.recycle_time,
                })
                .from(Media)
                .where(eq(Media.id, mediaId))
                .limit(1);

            const media = mediaRows[0];
            if (!media || media.delete_status !== DeleteStatus.ACTIVE || media.recycle_time !== null) {
                throw new PostServiceError("INVALID_PARAMETER", "Media item not found or is in recycle bin");
            }

            if (media.post_id !== postId) {
                throw new PostServiceError("INVALID_PARAMETER", "Media item is not associated with this post");
            }

            // Reset post association and sort order
            await tx
                .update(Media)
                .set({
                    post_id: null,
                    sort_order: 0,
                    update_time: Temporal.Now.instant(),
                })
                .where(eq(Media.id, mediaId));
            await markMediaMetaChanged(tx, [mediaId]);

            // Fetch the remaining media items still associated with the post
            const remainingMedias = await tx
                .select({ id: Media.id })
                .from(Media)
                .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
                .orderBy(Media.sort_order);

            await renumberPostMedia(
                tx,
                postId,
                remainingMedias.map((m) => m.id),
            );

            // Sync the updated count back to the post metadata
            await tx
                .update(Post)
                .set({
                    media_count: remainingMedias.length,
                    update_time: Temporal.Now.instant(),
                })
                .where(eq(Post.id, postId));
            await refreshPostSyncStatus(tx, [postId]);

            return { success: true, remaining: remainingMedias.length };
        });
    },
};
