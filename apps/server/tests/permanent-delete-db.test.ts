import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import mediaRouter from "@/api/media";
import postRouter from "@/api/post";
import { DeleteStatus, ExternalApiToken, JobQueue, Library, Media, MediaType, Post, User } from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { batchDeleteMedia, trashMedia } from "@/features/media/lifecycle";
import { batchDeletePost, trashPost } from "@/features/post/lifecycle";
import { db } from "@/global/db";

/**
 * Deleting for good takes only what is in the trash: a client that calls the delete endpoint where it meant to trash
 * gets 409 and loses nothing. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("permanent delete", () => {
    let userId: string;
    let libraryId: string;
    let token: string;

    const request = (router: typeof postRouter, path: string) =>
        router.request(path, { method: "POST", headers: { Authorization: `Bearer ${token}` } });

    const newPost = async (mediaCount = 1) => {
        const [post] = await db
            .insert(Post)
            .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: mediaCount, library_id: libraryId })
            .returning({ id: Post.id });
        for (let sort_order = 0; sort_order < mediaCount; sort_order++) {
            await newMedia(post!.id, sort_order);
        }
        return post!.id;
    };

    const newMedia = async (postId: string | null = null, sort_order = 0) => {
        const [media] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                post_id: postId,
                library_id: libraryId,
                sort_order,
                title: "",
                description: "",
                type: MediaType.IMAGE,
            })
            .returning({ id: Media.id });
        return media!.id;
    };

    const postRow = async (id: string) => (await db.select().from(Post).where(eq(Post.id, id)))[0]!;
    const mediaRow = async (id: string) => (await db.select().from(Media).where(eq(Media.id, id)))[0]!;

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "deleter" }).returning();
        userId = user!.id;
        const [library] = await db.insert(Library).values({ name: "delete", description: "", owner_id: userId }).returning();
        libraryId = library!.id;
        ({ rawToken: token } = await ApiTokenService.generateToken(userId, "delete"));
    });

    afterAll(async () => {
        await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
        await db.delete(Media).where(eq(Media.library_id, libraryId));
        await db.delete(Post).where(eq(Post.library_id, libraryId));
        await db.delete(Library).where(eq(Library.id, libraryId));
        await db.delete(ExternalApiToken).where(eq(ExternalApiToken.owner_id, userId));
        await db.delete(User).where(inArray(User.id, [userId]));
    });

    test("an active post is refused with 409 and left as it was", async () => {
        const postId = await newPost(2);
        const before = await postRow(postId);

        const response = await request(postRouter, `/delete/${postId}`);
        expect(response.status).toBe(409);
        expect(await postRow(postId)).toEqual(before);
        const media = await db.select().from(Media).where(eq(Media.post_id, postId));
        expect(media.map((row) => [row.delete_status, row.recycle_time])).toEqual([
            [DeleteStatus.ACTIVE, null],
            [DeleteStatus.ACTIVE, null],
        ]);
    });

    test("a post in the trash is deleted with its media", async () => {
        const postId = await newPost(2);
        await trashPost(postId);

        const response = await request(postRouter, `/delete/${postId}`);
        expect(response.status).toBe(200);
        expect((await postRow(postId)).delete_status).toBe(DeleteStatus.DELETED);
        const media = await db.select().from(Media).where(eq(Media.post_id, postId));
        expect(media.map((row) => row.delete_status)).toEqual([DeleteStatus.DELETED, DeleteStatus.DELETED]);
    });

    test("an active media, alone or in a post, is refused with 409 and left as it was", async () => {
        const alone = await newMedia();
        const postId = await newPost(1);
        const [inPost] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, postId));

        for (const id of [alone, inPost!.id]) {
            const before = await mediaRow(id);
            const response = await request(mediaRouter, `/delete/${id}`);
            expect(response.status).toBe(409);
            expect(await mediaRow(id)).toEqual(before);
        }
    });

    test("a media of a post in the trash is refused with 409: it goes with its post", async () => {
        const postId = await newPost(1);
        await trashPost(postId);
        const [media] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, postId));

        const response = await request(mediaRouter, `/delete/${media!.id}`);
        expect(response.status).toBe(409);
        expect((await mediaRow(media!.id)).delete_status).toBe(DeleteStatus.ACTIVE);
    });

    test("a media in the trash is deleted", async () => {
        const mediaId = await newMedia();
        await trashMedia(mediaId);

        const response = await request(mediaRouter, `/delete/${mediaId}`);
        expect(response.status).toBe(200);
        expect((await mediaRow(mediaId)).delete_status).toBe(DeleteStatus.DELETED);
    });

    test("the lifecycle functions pass over active items themselves", async () => {
        const postId = await newPost(1);
        const mediaId = await newMedia();

        expect(await batchDeletePost([postId])).toEqual({ postUpdated: 0, mediaUpdated: 0, fileUpdated: 0 });
        expect(await batchDeleteMedia([mediaId])).toEqual({ mediaUpdated: 0, fileUpdated: 0 });
        expect((await postRow(postId)).delete_status).toBe(DeleteStatus.ACTIVE);
        expect((await mediaRow(mediaId)).delete_status).toBe(DeleteStatus.ACTIVE);
    });
});
