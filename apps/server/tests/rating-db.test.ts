import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";

import mediaRouter from "@/api/media";
import postRouter from "@/api/post";
import { EntityType, ExternalApiToken, JobQueue, Library, Media, MediaType, Post, Rating, User } from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { batchDeleteMedia, trashMedia } from "@/features/media/lifecycle";
import { batchDeletePost, restorePost, trashPost } from "@/features/post/lifecycle";
import { db } from "@/global/db";

/**
 * Ratings (docs/content_model.zh-Hans.md, 5.4): each user's own 1–5 stars on a post or media item, behind the same
 * access check as every read, kept in the trash and cleared on permanent delete. Run with RUN_DB_TESTS=1 and DB_URL
 * pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("ratings", () => {
    const users: { id: string; token: string; libraryId: string }[] = [];

    const call = (router: typeof postRouter, token: string, path: string, init: { method?: string; body?: unknown } = {}) =>
        router.request(path, {
            method: init.method ?? (init.body === undefined ? "GET" : "POST"),
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
    const rate = (router: typeof postRouter, token: string, id: string, value: unknown) =>
        call(router, token, `/${id}/rating`, { method: "POST", body: { value } });
    const clear = (router: typeof postRouter, token: string, id: string) => call(router, token, `/${id}/rating/delete`, { method: "POST" });
    const data = async (response: Response) => ((await response.json()) as { data: any }).data;

    const newPost = async (libraryId: string, mediaCount = 1) => {
        const [post] = await db
            .insert(Post)
            .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: mediaCount, library_id: libraryId })
            .returning({ id: Post.id });
        const mediaIds: string[] = [];
        for (let sort_order = 0; sort_order < mediaCount; sort_order++) {
            mediaIds.push(await newMedia(libraryId, post!.id, sort_order));
        }
        return { postId: post!.id, mediaIds };
    };
    const newMedia = async (libraryId: string, postId: string | null = null, sort_order = 0) => {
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
    const storedRatings = (targetId: string) => db.select().from(Rating).where(eq(Rating.target_id, targetId));

    beforeAll(async () => {
        for (const name of ["rater", "stranger"]) {
            const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name }).returning();
            const [library] = await db.insert(Library).values({ name, description: "", owner_id: user!.id }).returning();
            const { rawToken } = await ApiTokenService.generateToken(user!.id, name);
            users.push({ id: user!.id, token: rawToken, libraryId: library!.id });
        }
    });

    afterAll(async () => {
        const userIds = users.map((user) => user.id);
        const libraryIds = users.map((user) => user.libraryId);
        await db.delete(Rating).where(inArray(Rating.user_id, userIds));
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(ExternalApiToken).where(inArray(ExternalApiToken.owner_id, userIds));
        await db.delete(User).where(inArray(User.id, userIds));
    });

    test("a post is rated, rated again and cleared, and its detail and list show the rating", async () => {
        const [rater] = users;
        const { postId } = await newPost(rater!.libraryId);

        expect((await data(await call(postRouter, rater!.token, `/detail/${postId}`))).rating).toBeNull();

        const set = await rate(postRouter, rater!.token, postId, 4);
        expect(set.status).toBe(200);
        expect(await data(set)).toEqual({ rating: 4 });
        expect((await rate(postRouter, rater!.token, postId, 2)).status).toBe(200);

        expect((await data(await call(postRouter, rater!.token, `/detail/${postId}`))).rating).toBe(2);
        const list = await data(await call(postRouter, rater!.token, `/list?library_id=${rater!.libraryId}`));
        expect(list.list.find((post: { id: string }) => post.id === postId).rating).toBe(2);

        expect(await data(await clear(postRouter, rater!.token, postId))).toEqual({ rating: null });
        expect(await storedRatings(postId)).toEqual([]);
    });

    test("values outside 1–5 are refused", async () => {
        const [rater] = users;
        const { postId } = await newPost(rater!.libraryId);
        for (const value of [0, 6, 2.5, "3", null]) {
            expect((await rate(postRouter, rater!.token, postId, value)).status).toBe(400);
        }
        expect(await storedRatings(postId)).toEqual([]);
    });

    test("a post or media the caller cannot reach cannot be rated", async () => {
        const [rater, stranger] = users;
        const { postId, mediaIds } = await newPost(rater!.libraryId);

        expect((await rate(postRouter, stranger!.token, postId, 5)).status).toBe(404);
        expect((await rate(mediaRouter, stranger!.token, mediaIds[0]!, 5)).status).toBe(404);
        expect((await clear(postRouter, stranger!.token, postId)).status).toBe(404);
        expect(await storedRatings(postId)).toEqual([]);
        expect(await storedRatings(mediaIds[0]!)).toEqual([]);
    });

    test("each user sees only their own rating", async () => {
        const [rater, stranger] = users;
        const { postId } = await newPost(rater!.libraryId);
        // A rating another user left (from back when they could reach the library) stays theirs alone.
        await db.insert(Rating).values({ user_id: stranger!.id, target_type: EntityType.POST, target_id: postId, value: 1 });
        await rate(postRouter, rater!.token, postId, 5);

        expect((await data(await call(postRouter, rater!.token, `/detail/${postId}`))).rating).toBe(5);
        await clear(postRouter, rater!.token, postId);
        expect((await storedRatings(postId)).map((row) => [row.user_id, row.value])).toEqual([[stranger!.id, 1]]);
    });

    test("media are rated on their own, and the post's media list carries each media's rating", async () => {
        const [rater] = users;
        const { postId, mediaIds } = await newPost(rater!.libraryId, 2);

        expect((await rate(mediaRouter, rater!.token, mediaIds[1]!, 3)).status).toBe(200);
        expect((await data(await call(mediaRouter, rater!.token, `/detail/${mediaIds[1]}`))).rating).toBe(3);
        expect((await data(await call(postRouter, rater!.token, `/detail/${postId}`))).rating).toBeNull();

        const media = await data(await call(postRouter, rater!.token, `/${postId}/media`));
        expect(media.list.map((item: { id: string; rating: number | null }) => [item.id, item.rating])).toEqual([
            [mediaIds[0], null],
            [mediaIds[1], 3],
        ]);
    });

    test("lists filter by the lowest rating", async () => {
        const [rater, stranger] = users;
        const [library] = await db.insert(Library).values({ name: "filter", description: "", owner_id: rater!.id }).returning();
        const libraryId = library!.id;
        users.push({ id: rater!.id, token: rater!.token, libraryId });
        const posts = await Promise.all([1, 2, 3].map(() => newPost(libraryId)));
        await rate(postRouter, rater!.token, posts[0]!.postId, 2);
        await rate(postRouter, rater!.token, posts[1]!.postId, 4);
        await rate(mediaRouter, rater!.token, posts[2]!.mediaIds[0]!, 5);
        // Another user's high rating does not count for the caller.
        await db.insert(Rating).values({ user_id: stranger!.id, target_type: EntityType.POST, target_id: posts[2]!.postId, value: 5 });

        const postIds = async (min: number) =>
            (await data(await call(postRouter, rater!.token, `/list?library_id=${libraryId}&min_rating=${min}`))).list.map(
                (post: { id: string }) => post.id,
            );
        expect(await postIds(3)).toEqual([posts[1]!.postId]);
        expect((await postIds(1)).sort()).toEqual([posts[0]!.postId, posts[1]!.postId].sort());

        const media = await data(await call(mediaRouter, rater!.token, `/list?library_id=${libraryId}&min_rating=5`));
        expect(media.list.map((item: { id: string; rating: number }) => [item.id, item.rating])).toEqual([[posts[2]!.mediaIds[0], 5]]);
        expect((await call(postRouter, rater!.token, `/list?library_id=${libraryId}&min_rating=6`)).status).toBe(400);
    });

    test("lists sort stably by the caller's rating with unrated items last", async () => {
        const [rater, stranger] = users;
        const [library] = await db.insert(Library).values({ name: "sort-rating", description: "", owner_id: rater!.id }).returning();
        const libraryId = library!.id;
        users.push({ id: rater!.id, token: rater!.token, libraryId });

        const posts = await Promise.all(Array.from({ length: 11 }, () => newPost(libraryId)));
        const baseInstant = Temporal.Instant.from("2026-01-01T00:00:00Z");
        for (let i = 0; i < posts.length; i++) {
            // Posts 0 and 1 share a timestamp to verify deterministic id DESC tie-breaking.
            const createTime = baseInstant.add({ seconds: i <= 1 ? 0 : i });
            await db.update(Post).set({ create_time: createTime }).where(eq(Post.id, posts[i]!.postId));
            await db.update(Media).set({ create_time: createTime }).where(eq(Media.id, posts[i]!.mediaIds[0]!));
        }

        // Two posts share rating 4 and the same create_time; tie-breaking must be deterministic by id DESC.
        await rate(postRouter, rater!.token, posts[0]!.postId, 4);
        await rate(postRouter, rater!.token, posts[1]!.postId, 4);
        await rate(postRouter, rater!.token, posts[2]!.postId, 5);
        await rate(postRouter, rater!.token, posts[3]!.postId, 1);
        // Stranger's rating on an unrated post must not pull it out of the unrated tail.
        await db.insert(Rating).values({ user_id: stranger!.id, target_type: EntityType.POST, target_id: posts[4]!.postId, value: 5 });

        const tiedIdsDesc = [posts[0]!.postId, posts[1]!.postId].sort((a, b) => (a > b ? -1 : 1));
        const unratedPostIds = posts
            .slice(4)
            .map((p) => p.postId)
            .reverse();

        const descPage1 = await data(
            await call(postRouter, rater!.token, `/list?library_id=${libraryId}&sort_by=rating&sort_order=desc&page=1&count=10`),
        );
        const descPage2 = await data(
            await call(postRouter, rater!.token, `/list?library_id=${libraryId}&sort_by=rating&sort_order=desc&page=2&count=10`),
        );
        const descIds = [...descPage1.list, ...descPage2.list].map((item: { id: string }) => item.id);
        expect(descIds).toEqual([posts[2]!.postId, ...tiedIdsDesc, posts[3]!.postId, ...unratedPostIds]);

        const ascList = await data(
            await call(postRouter, rater!.token, `/list?library_id=${libraryId}&sort_by=rating&sort_order=asc&count=20`),
        );
        expect(ascList.list.map((item: { id: string }) => item.id)).toEqual([
            posts[3]!.postId,
            ...tiedIdsDesc,
            posts[2]!.postId,
            ...unratedPostIds,
        ]);

        await rate(mediaRouter, rater!.token, posts[0]!.mediaIds[0]!, 3);
        await rate(mediaRouter, rater!.token, posts[1]!.mediaIds[0]!, 3);
        await rate(mediaRouter, rater!.token, posts[2]!.mediaIds[0]!, 5);
        await rate(mediaRouter, rater!.token, posts[3]!.mediaIds[0]!, 2);
        await db.insert(Rating).values({
            user_id: stranger!.id,
            target_type: EntityType.MEDIA,
            target_id: posts[4]!.mediaIds[0]!,
            value: 5,
        });

        const tiedMediaDesc = [posts[0]!.mediaIds[0]!, posts[1]!.mediaIds[0]!].sort((a, b) => (a > b ? -1 : 1));
        const unratedMediaIds = posts
            .slice(4)
            .map((p) => p.mediaIds[0]!)
            .reverse();

        const mediaAsc = await data(
            await call(mediaRouter, rater!.token, `/list?library_id=${libraryId}&sort_by=rating&sort_order=asc&count=20`),
        );
        expect(mediaAsc.list.map((item: { id: string }) => item.id)).toEqual([
            posts[3]!.mediaIds[0]!,
            ...tiedMediaDesc,
            posts[2]!.mediaIds[0]!,
            ...unratedMediaIds,
        ]);
    });

    test("the trash keeps ratings but takes no new ones; restoring brings them back", async () => {
        const [rater] = users;
        const { postId, mediaIds } = await newPost(rater!.libraryId);
        await rate(postRouter, rater!.token, postId, 4);
        await rate(mediaRouter, rater!.token, mediaIds[0]!, 2);
        await trashPost(postId);

        expect((await rate(postRouter, rater!.token, postId, 5)).status).toBe(404);
        expect((await rate(mediaRouter, rater!.token, mediaIds[0]!, 5)).status).toBe(404);
        expect((await data(await call(postRouter, rater!.token, `/detail/${postId}`))).rating).toBe(4);

        await restorePost(postId);
        expect((await data(await call(mediaRouter, rater!.token, `/detail/${mediaIds[0]}`))).rating).toBe(2);
    });

    test("deleting for good clears every user's ratings of the post and its media", async () => {
        const [rater, stranger] = users;
        const { postId, mediaIds } = await newPost(rater!.libraryId, 2);
        const alone = await newMedia(rater!.libraryId);
        await rate(postRouter, rater!.token, postId, 4);
        await rate(mediaRouter, rater!.token, mediaIds[0]!, 2);
        await rate(mediaRouter, rater!.token, alone, 5);
        await db.insert(Rating).values({ user_id: stranger!.id, target_type: EntityType.MEDIA, target_id: mediaIds[1]!, value: 1 });

        await trashPost(postId);
        await trashMedia(alone);
        await batchDeletePost([postId]);
        await batchDeleteMedia([alone]);

        const left = await db
            .select()
            .from(Rating)
            .where(and(inArray(Rating.target_id, [postId, ...mediaIds, alone])));
        expect(left).toEqual([]);
    });
});
