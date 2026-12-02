import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, inArray } from "drizzle-orm";

import { DeleteStatus, JobQueue, Library, Media, MediaType, Post } from "@/db/schema";
import { deleteMedia, restoreMedia } from "@/features/media/lifecycle";
import { createPost } from "@/features/post/create-post";
import { restorePost, trashPost } from "@/features/post/lifecycle";
import { PostService, PostServiceError } from "@/features/post/post-service";
import { TrashService } from "@/features/trash/trash-service";
import { db } from "@/global/db";

/**
 * Writes that change which media a post has lock the post first, and the trash only acts on media that are in it on
 * their own. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;

const ownerId = crypto.randomUUID();
let libraryId = crypto.randomUUID();

afterEach(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
    await db.delete(Media).where(eq(Media.library_id, libraryId));
    await db.delete(Post).where(eq(Post.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    libraryId = crypto.randomUUID();
});

async function library() {
    const [row] = await db
        .insert(Library)
        .values({ id: libraryId, name: "test", description: "", owner_id: ownerId })
        .onConflictDoUpdate({ target: Library.id, set: { name: "test" } })
        .returning();
    return row!;
}

function mediaRow(postId: string | null, sort_order = 0) {
    return {
        eid: crypto.randomUUID(),
        post_id: postId,
        library_id: libraryId,
        sort_order,
        title: "",
        description: "",
        type: MediaType.IMAGE,
    };
}

/** A post with `size` media, in sort order. */
async function postWith(size: number) {
    await library();
    const [post] = await db
        .insert(Post)
        .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: size, library_id: libraryId })
        .returning({ id: Post.id });
    if (size === 0) return { postId: post!.id, ids: [] };
    const media = await db
        .insert(Media)
        .values(Array.from({ length: size }, (_, index) => mediaRow(post!.id, index)))
        .returning({ id: Media.id });
    return { postId: post!.id, ids: media.map((row) => row.id) };
}

async function independentMedia() {
    await library();
    const [media] = await db.insert(Media).values(mediaRow(null)).returning({ id: Media.id });
    return media!.id;
}

async function mediaOf(postId: string) {
    return db
        .select({ id: Media.id, sort_order: Media.sort_order, recycle_time: Media.recycle_time, delete_status: Media.delete_status })
        .from(Media)
        .where(eq(Media.post_id, postId))
        .orderBy(asc(Media.sort_order));
}

async function mediaCount(postId: string) {
    const [post] = await db.select({ media_count: Post.media_count }).from(Post).where(eq(Post.id, postId));
    return post!.media_count;
}

describe("trash and media of posts", () => {
    databaseTest("restoring a media of a post in the trash does nothing", async () => {
        const { postId, ids } = await postWith(2);
        const [a] = ids as [string, string];
        expect(await trashPost(postId)).toEqual({ postUpdated: 1, mediaUpdated: 2 });

        expect(await TrashService.batchRestore({ library: await library(), mediaIds: [a] })).toEqual({
            restored_posts: 0,
            restored_media: 0,
        });
        expect(await restoreMedia(a)).toEqual({ mediaUpdated: 0 });
        expect((await mediaOf(postId)).every((media) => media.recycle_time !== null)).toBe(true);
    });

    databaseTest("deleting a media of a post in the trash does nothing, and the post comes back whole", async () => {
        const { postId, ids } = await postWith(3);
        const [a, b] = ids as [string, string, string];
        await trashPost(postId);

        expect(await TrashService.batchDelete({ libraryId, mediaIds: [a] })).toEqual({ deleted_posts: 0, deleted_media: 0 });
        expect(await deleteMedia(b)).toEqual({ mediaUpdated: 0, fileUpdated: 0 });
        expect(await TrashService.emptyTrash(libraryId)).toEqual({ deleted_posts: 1, deleted_media: 0 });
        expect((await mediaOf(postId)).map((media) => media.delete_status)).toEqual([
            DeleteStatus.DELETED,
            DeleteStatus.DELETED,
            DeleteStatus.DELETED,
        ]);
    });

    databaseTest("restoring a post derives its media count and orders again", async () => {
        const { postId, ids } = await postWith(3);
        const [a, b, c] = ids as [string, string, string];
        await trashPost(postId);
        // What an earlier delete of a media of the trashed post left: the count at 0 and a gap in the orders.
        await db.update(Media).set({ delete_status: DeleteStatus.DELETED, delete_time: Temporal.Now.instant() }).where(eq(Media.id, b));
        await db.update(Post).set({ media_count: 0 }).where(eq(Post.id, postId));

        expect(await restorePost(postId)).toEqual({ postUpdated: 1, mediaUpdated: 2 });
        const live = (await mediaOf(postId)).filter((media) => media.delete_status === DeleteStatus.ACTIVE);
        expect(live.map((media) => [media.id, media.sort_order])).toEqual([
            [a, 0],
            [c, 1],
        ]);
        expect(await mediaCount(postId)).toBe(2);
    });

    databaseTest("the trash restores and deletes media that are in it on their own", async () => {
        const restored = await independentMedia();
        const deleted = await independentMedia();
        await db
            .update(Media)
            .set({ recycle_time: Temporal.Now.instant() })
            .where(inArray(Media.id, [restored, deleted]));

        expect(await TrashService.batchRestore({ library: await library(), mediaIds: [restored] })).toMatchObject({ restored_media: 1 });
        expect(await TrashService.batchDelete({ libraryId, mediaIds: [deleted] })).toMatchObject({ deleted_media: 1 });
    });
});

describe("binding media", () => {
    databaseTest("two posts binding the same media at once: one of them gets it", async () => {
        const first = await postWith(0);
        const second = await postWith(0);
        const mediaId = await independentMedia();

        const results = await Promise.allSettled([
            PostService.bindMedia(first.postId, libraryId, [mediaId]),
            PostService.bindMedia(second.postId, libraryId, [mediaId]),
        ]);
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
        expect(rejected).toHaveLength(1);
        expect(rejected[0]!.reason).toBeInstanceOf(PostServiceError);

        const [media] = await db.select({ post_id: Media.post_id }).from(Media).where(eq(Media.id, mediaId));
        const winner = media!.post_id === first.postId ? first.postId : second.postId;
        const loser = winner === first.postId ? second.postId : first.postId;
        expect(await mediaCount(winner)).toBe(1);
        expect(await mediaCount(loser)).toBe(0);
    });
});

describe("creating a post", () => {
    databaseTest("reports the media it binds, whose search documents now include the post", async () => {
        const mediaId = await independentMedia();

        const { postId } = await createPost(
            { library_id: libraryId, title: "post", description: "", tag_ids: [], media_items: [{ kind: "existing", media_id: mediaId }] },
            { ownerId },
        );

        const [media] = await db.select({ post_id: Media.post_id }).from(Media).where(eq(Media.id, mediaId));
        expect(media!.post_id).toBe(postId);
        const queued = await db
            .select({ pipeline: JobQueue.pipeline })
            .from(JobQueue)
            .where(and(eq(JobQueue.subject_id, mediaId), eq(JobQueue.pipeline, "ai.index")));
        expect(queued).toHaveLength(1);
    });
});
