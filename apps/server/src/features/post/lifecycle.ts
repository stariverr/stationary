import { and, asc, eq, inArray, isNull, isNotNull } from "drizzle-orm";
import { releaseMediaAssets } from "@/features/media/release";
import { db, type Transaction } from "@/global/db";
import { DeleteStatus, EntityType, Media, MediaTag, Post, PostTag } from "@/db/schema";
import { deleteMediaAiData } from "@/features/ai/cleanup";
import { lockPosts, refreshPostSyncStatus } from "@/features/media/composition";
import { markRestored } from "@/features/media/restored";
import { renumberPostMedia } from "@/features/media/sort-order";
import { deleteNotes } from "@/features/note/note-service";
import { deleteRatings } from "@/features/rating/rating-service";
import { deletePostImages } from "./post-images";
import { contextReachedFrom, contextWithoutAnchor, deletePostRefs } from "./refs";

export async function trashPost(postId: string) {
    const recycleTime = Temporal.Now.instant();

    return db.transaction(async (tx) => {
        await lockPosts(tx, { postIds: [postId] });
        const [post] = await tx
            .select({
                id: Post.id,
                delete_status: Post.delete_status,
                recycle_time: Post.recycle_time,
            })
            .from(Post)
            .where(eq(Post.id, postId))
            .limit(1);

        if (!post || post.delete_status !== DeleteStatus.ACTIVE || post.recycle_time) {
            return { postUpdated: 0, mediaUpdated: 0 };
        }

        const updatedPost = await tx
            .update(Post)
            .set({ recycle_time: recycleTime, update_time: recycleTime })
            .where(and(eq(Post.id, postId), eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time)))
            .returning({ id: Post.id });

        if (updatedPost.length === 0) {
            return { postUpdated: 0, mediaUpdated: 0 };
        }

        const updatedMedia = await tx
            .update(Media)
            .set({ recycle_time: recycleTime, update_time: recycleTime })
            .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
            .returning({ id: Media.id });

        return {
            postUpdated: updatedPost.length,
            mediaUpdated: updatedMedia.length,
        };
    });
}

export async function batchRestorePost(postIds: string[]): Promise<{
    postUpdated: number;
    mediaUpdated: number;
}> {
    const uniqueIds = Array.from(new Set(postIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
        return { postUpdated: 0, mediaUpdated: 0 };
    }

    const CHUNK_SIZE = 500;
    let totalPostUpdated = 0;
    let totalMediaUpdated = 0;

    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
        const now = Temporal.Now.instant();

        const result = await db.transaction(async (tx) => {
            await lockPosts(tx, { postIds: chunk });
            const validPosts = await tx
                .select({ id: Post.id, recycle_time: Post.recycle_time })
                .from(Post)
                .where(and(inArray(Post.id, chunk), eq(Post.delete_status, DeleteStatus.ACTIVE), isNotNull(Post.recycle_time)));

            if (validPosts.length === 0) {
                return { postUpdated: 0, mediaUpdated: 0 };
            }

            const validPostIds = validPosts.map((p) => p.id);

            const restoredPosts = await tx
                .update(Post)
                .set({ recycle_time: null, update_time: now })
                .where(inArray(Post.id, validPostIds))
                .returning({ id: Post.id });

            const restoredMedias = await tx
                .update(Media)
                .set({ recycle_time: null, update_time: now })
                .where(
                    and(inArray(Media.post_id, validPostIds), eq(Media.delete_status, DeleteStatus.ACTIVE), isNotNull(Media.recycle_time)),
                )
                .returning({ id: Media.id });
            await markRestored(tx, { postIds: validPostIds, mediaIds: restoredMedias.map((media) => media.id) });

            // The post's media and their count are derived again from the rows it comes back with, which also
            // repairs a post whose media were changed while it was in the trash.
            const activeMedias = await tx
                .select({ id: Media.id, post_id: Media.post_id })
                .from(Media)
                .where(and(inArray(Media.post_id, validPostIds), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
                .orderBy(asc(Media.sort_order), asc(Media.id));
            for (const postId of validPostIds) {
                const ids = activeMedias.filter((media) => media.post_id === postId).map((media) => media.id);
                await renumberPostMedia(tx, postId, ids);
                await tx.update(Post).set({ media_count: ids.length }).where(eq(Post.id, postId));
            }
            // The status was left alone while the post was in the trash.
            await refreshPostSyncStatus(tx, validPostIds, now);

            return {
                postUpdated: restoredPosts.length,
                mediaUpdated: restoredMedias.length,
            };
        });

        totalPostUpdated += result.postUpdated;
        totalMediaUpdated += result.mediaUpdated;
    }

    return {
        postUpdated: totalPostUpdated,
        mediaUpdated: totalMediaUpdated,
    };
}

export async function restorePost(postId: string) {
    return batchRestorePost([postId]);
}

export async function batchDeletePost(postIds: string[]): Promise<{
    postUpdated: number;
    mediaUpdated: number;
    fileUpdated: number;
}> {
    const uniqueIds = Array.from(new Set(postIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
        return { postUpdated: 0, mediaUpdated: 0, fileUpdated: 0 };
    }

    const CHUNK_SIZE = 500;
    let totalPostUpdated = 0;
    let totalMediaUpdated = 0;
    let totalFileUpdated = 0;

    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
        const deleteTime = Temporal.Now.instant();

        const result = await db.transaction(async (tx) => {
            await lockPosts(tx, { postIds: chunk });
            // Only posts in the trash are deleted for good.
            const validPosts = await tx
                .select({ id: Post.id })
                .from(Post)
                .where(and(inArray(Post.id, chunk), eq(Post.delete_status, DeleteStatus.ACTIVE), isNotNull(Post.recycle_time)));

            if (validPosts.length === 0) {
                return { postUpdated: 0, mediaUpdated: 0, fileUpdated: 0 };
            }

            const validPostIds = validPosts.map((p) => p.id);
            // Found while the posts and their references are still there; checked once they are gone.
            const mayLoseAnchor = await contextReachedFrom(tx, validPostIds);
            const deleted = await deletePostsTx(tx, validPostIds, deleteTime);

            // Context posts no saved post reaches any more go with it (docs/content_model.zh-Hans.md "4.3 生命周期").
            // Deleting them cannot orphan more: whatever an anchor reached through them, it reached them first.
            const orphans = await contextWithoutAnchor(tx, mayLoseAnchor);
            if (orphans.length > 0) {
                await lockPosts(tx, { postIds: orphans });
                const cleaned = await deletePostsTx(tx, orphans, deleteTime);
                deleted.postUpdated += cleaned.postUpdated;
                deleted.mediaUpdated += cleaned.mediaUpdated;
                deleted.fileUpdated += cleaned.fileUpdated;
            }
            return deleted;
        });

        totalPostUpdated += result.postUpdated;
        totalMediaUpdated += result.mediaUpdated;
        totalFileUpdated += result.fileUpdated;
    }

    return {
        postUpdated: totalPostUpdated,
        mediaUpdated: totalMediaUpdated,
        fileUpdated: totalFileUpdated,
    };
}

/**
 * Deletes the posts for good with their media, their images (POST_IMAGES: inline images and cover), tags, ratings,
 * notes and references; the caller holds their locks. Files are soft deleted for the purge.
 */
export async function deletePostsTx(tx: Transaction, postIds: string[], deleteTime: Temporal.Instant) {
    const childMedias = await tx
        .select({ id: Media.id })
        .from(Media)
        .where(and(inArray(Media.post_id, postIds), eq(Media.delete_status, DeleteStatus.ACTIVE)));

    const mediaIds = childMedias.map((m) => m.id);

    await tx.delete(PostTag).where(inArray(PostTag.post_id, postIds));
    if (mediaIds.length > 0) {
        await tx.delete(MediaTag).where(inArray(MediaTag.media_id, mediaIds));
    }
    await deleteRatings(tx, EntityType.POST, postIds);
    await deleteRatings(tx, EntityType.MEDIA, mediaIds);
    await deleteNotes(tx, EntityType.POST, postIds);
    await deleteNotes(tx, EntityType.MEDIA, mediaIds);
    await deletePostRefs(tx, postIds);
    await deletePostImages(tx, postIds);

    const updatedPosts = await tx
        .update(Post)
        .set({ delete_status: DeleteStatus.DELETED, delete_time: deleteTime, update_time: deleteTime })
        .where(inArray(Post.id, postIds))
        .returning({ id: Post.id });

    let mediaUpdated = 0;
    let fileUpdated = 0;
    if (mediaIds.length > 0) {
        const updatedMedias = await tx
            .update(Media)
            .set({ delete_status: DeleteStatus.DELETED, delete_time: deleteTime, update_time: deleteTime })
            .where(inArray(Media.id, mediaIds))
            .returning({ id: Media.id });
        mediaUpdated = updatedMedias.length;
        await deleteMediaAiData(tx, mediaIds);
        fileUpdated = await releaseMediaAssets(tx, mediaIds);
    }

    return { postUpdated: updatedPosts.length, mediaUpdated, fileUpdated };
}

export async function deletePost(postId: string) {
    return batchDeletePost([postId]);
}
