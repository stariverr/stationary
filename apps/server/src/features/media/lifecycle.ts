import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { releaseMediaAssets } from "@/features/media/release";
import { db } from "@/global/db";
import { DeleteStatus, File, Media, MediaTag, Post } from "@/db/schema";
import { deleteMediaAiData } from "@/features/ai/cleanup";
import { lockPosts, refreshPostSyncStatus } from "@/features/media/composition";
import { markRestored } from "@/features/media/restored";
import { renumberPostMedia } from "@/features/media/sort-order";

export async function trashMedia(mediaId: string) {
    const recycleTime = Temporal.Now.instant();

    return db.transaction(async (tx) => {
        const postIds = await lockPosts(tx, { mediaIds: [mediaId] });
        const [media] = await tx
            .select({
                id: Media.id,
                post_id: Media.post_id,
                delete_status: Media.delete_status,
                recycle_time: Media.recycle_time,
            })
            .from(Media)
            .where(eq(Media.id, mediaId))
            .limit(1);

        if (!media || media.delete_status !== DeleteStatus.ACTIVE || media.recycle_time) {
            return { mediaUpdated: 0 };
        }

        const updatedMedia = await tx
            .update(Media)
            .set({
                recycle_time: recycleTime,
                post_id: null,
                sort_order: 0,
                update_time: recycleTime,
            })
            .where(and(eq(Media.id, mediaId), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
            .returning({ id: Media.id });

        if (updatedMedia.length === 0) {
            return { mediaUpdated: 0 };
        }

        if (media.post_id) {
            const remainingMedia = await tx
                .select({ id: Media.id })
                .from(Media)
                .where(and(eq(Media.post_id, media.post_id), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)))
                .orderBy(Media.sort_order);
            await renumberPostMedia(
                tx,
                media.post_id,
                remainingMedia.map((row) => row.id),
            );

            await tx.update(Post).set({ media_count: remainingMedia.length, update_time: recycleTime }).where(eq(Post.id, media.post_id));
        }
        await refreshPostSyncStatus(tx, postIds, recycleTime);

        return { mediaUpdated: updatedMedia.length };
    });
}

export async function batchRestoreMedia(mediaIds: string[]): Promise<{ mediaUpdated: number }> {
    const uniqueIds = Array.from(new Set(mediaIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
        return { mediaUpdated: 0 };
    }

    const CHUNK_SIZE = 500;
    let totalMediaUpdated = 0;

    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
        const now = Temporal.Now.instant();

        const updated = await db.transaction(async (tx) => {
            const restored = await tx
                .update(Media)
                .set({ recycle_time: null, update_time: now })
                .where(and(inArray(Media.id, chunk), eq(Media.delete_status, DeleteStatus.ACTIVE), isNotNull(Media.recycle_time)))
                .returning({ id: Media.id });
            await markRestored(
                tx,
                restored.map((media) => media.id),
            );
            return restored;
        });

        totalMediaUpdated += updated.length;
    }

    return { mediaUpdated: totalMediaUpdated };
}

export async function restoreMedia(mediaId: string) {
    return batchRestoreMedia([mediaId]);
}

export async function batchDeleteMedia(mediaIds: string[]): Promise<{ mediaUpdated: number; fileUpdated: number }> {
    const uniqueIds = Array.from(new Set(mediaIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
        return { mediaUpdated: 0, fileUpdated: 0 };
    }

    const CHUNK_SIZE = 500;
    let totalMediaUpdated = 0;
    let totalFileUpdated = 0;

    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
        const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
        const deleteTime = Temporal.Now.instant();

        const result = await db.transaction(async (tx) => {
            const postIds = await lockPosts(tx, { mediaIds: chunk });
            const activeMedia = await tx
                .select({ id: Media.id, post_id: Media.post_id })
                .from(Media)
                .where(and(inArray(Media.id, chunk), eq(Media.delete_status, DeleteStatus.ACTIVE)));

            if (activeMedia.length === 0) {
                return { mediaUpdated: 0, fileUpdated: 0 };
            }

            const validMediaIds = activeMedia.map((m) => m.id);

            await tx.delete(MediaTag).where(inArray(MediaTag.media_id, validMediaIds));

            const updatedMedia = await tx
                .update(Media)
                .set({ delete_status: DeleteStatus.DELETED, delete_time: deleteTime, update_time: deleteTime })
                .where(inArray(Media.id, validMediaIds))
                .returning({ id: Media.id });

            await deleteMediaAiData(tx, validMediaIds);
            const fileUpdated = await releaseMediaAssets(tx, validMediaIds);

            for (const postId of postIds) {
                // Every active row of the post holds a place in media_post_sort_unique, recycled ones included.
                const remaining = await tx
                    .select({ id: Media.id, recycle_time: Media.recycle_time })
                    .from(Media)
                    .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)))
                    .orderBy(Media.sort_order);
                await renumberPostMedia(
                    tx,
                    postId,
                    remaining.map((row) => row.id),
                );
                await tx
                    .update(Post)
                    .set({ media_count: remaining.filter((row) => row.recycle_time === null).length, update_time: deleteTime })
                    .where(eq(Post.id, postId));
            }
            await refreshPostSyncStatus(tx, postIds, deleteTime);

            return { mediaUpdated: updatedMedia.length, fileUpdated };
        });

        totalMediaUpdated += result.mediaUpdated;
        totalFileUpdated += result.fileUpdated;
    }

    return { mediaUpdated: totalMediaUpdated, fileUpdated: totalFileUpdated };
}

export async function deleteMedia(mediaId: string) {
    return batchDeleteMedia([mediaId]);
}
