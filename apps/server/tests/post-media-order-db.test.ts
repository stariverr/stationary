import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, inArray } from "drizzle-orm";
import * as v from "valibot";

import { DeleteStatus, JobQueue, Library, Media, MediaOriginal, MediaType, Post, PostSource } from "@/db/schema";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema } from "@/features/ingest/schema";
import { batchDeleteMedia, trashMedia } from "@/features/media/lifecycle";
import { PostService } from "@/features/post/post-service";
import { db } from "@/global/db";

/**
 * Every path that renumbers a post's media keeps `media_post_sort_unique` satisfied and the orders contiguous.
 * Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;

let libraryId = crypto.randomUUID();

afterEach(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    const media = await db.select({ id: Media.id }).from(Media).where(eq(Media.library_id, libraryId));
    const mediaIds = media.map((row) => row.id);
    const posts = await db.select({ id: Post.id }).from(Post).where(eq(Post.library_id, libraryId));
    if (mediaIds.length > 0) await db.delete(MediaOriginal).where(inArray(MediaOriginal.media_id, mediaIds));
    await db.delete(JobQueue).where(inArray(JobQueue.subject_id, [...mediaIds, ...posts.map((post) => post.id), libraryId]));
    await db.delete(Media).where(eq(Media.library_id, libraryId));
    await db.delete(Post).where(eq(Post.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    libraryId = crypto.randomUUID();
});

async function createLibrary() {
    await db.insert(Library).values({ id: libraryId, name: "test", description: "", owner_id: crypto.randomUUID() }).onConflictDoNothing();
}

/** A post with `size` media, returned in sort order. */
async function postWith(size: number) {
    await createLibrary();
    const [post] = await db
        .insert(Post)
        .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: size, library_id: libraryId })
        .returning({ id: Post.id });
    const media = await db
        .insert(Media)
        .values(
            Array.from({ length: size }, (_, sort_order) => ({
                eid: crypto.randomUUID(),
                post_id: post!.id,
                library_id: libraryId,
                sort_order,
                title: "",
                description: "",
                type: MediaType.IMAGE,
            })),
        )
        .returning({ id: Media.id });
    return { postId: post!.id, ids: media.map((row) => row.id) };
}

/** The post's active media ids by sort order, after checking the orders run 0, 1, 2… */
async function orderOf(postId: string) {
    const rows = await db
        .select({ id: Media.id, sort_order: Media.sort_order })
        .from(Media)
        .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)))
        .orderBy(asc(Media.sort_order));
    expect(rows.map((row) => row.sort_order)).toEqual(rows.map((_, index) => index));
    return rows.map((row) => row.id);
}

describe("post media order", () => {
    databaseTest("reordering swaps two neighbours", async () => {
        const { postId, ids } = await postWith(3);
        const [a, b, c] = ids as [string, string, string];

        expect(await PostService.reorderMedia(postId, [b, a, c])).toEqual({ success: true });
        expect(await orderOf(postId)).toEqual([b, a, c]);
    });

    databaseTest("reordering moves the last media to the front", async () => {
        const { postId, ids } = await postWith(4);
        const [a, b, c, d] = ids as [string, string, string, string];

        expect(await PostService.reorderMedia(postId, [d, a, b, c])).toEqual({ success: true });
        expect(await orderOf(postId)).toEqual([d, a, b, c]);
    });

    databaseTest("unbinding the first media closes the gap", async () => {
        const { postId, ids } = await postWith(3);
        const [a, b, c] = ids as [string, string, string];

        expect(await PostService.unbindMedia(postId, a)).toMatchObject({ success: true });
        expect(await orderOf(postId)).toEqual([b, c]);
        const [unbound] = await db.select().from(Media).where(eq(Media.id, a));
        expect(unbound).toMatchObject({ post_id: null, sort_order: 0 });
    });

    databaseTest("recycling a middle media closes the gap", async () => {
        const { postId, ids } = await postWith(3);
        const [a, b, c] = ids as [string, string, string];

        expect(await trashMedia(b)).toEqual({ mediaUpdated: 1 });
        expect(await orderOf(postId)).toEqual([a, c]);
    });

    databaseTest("deleting media keeps the remaining orders contiguous", async () => {
        const { postId, ids } = await postWith(5);
        const [a, b, c, d, e] = ids as [string, string, string, string, string];

        expect(await batchDeleteMedia([a, c])).toMatchObject({ mediaUpdated: 2 });
        expect(await orderOf(postId)).toEqual([b, d, e]);
        const [post] = await db.select({ media_count: Post.media_count }).from(Post).where(eq(Post.id, postId));
        expect(post!.media_count).toBe(3);
    });

    databaseTest("a re-import reorders the media it already has", async () => {
        await createLibrary();
        const importPost = (eids: string[]) =>
            db.transaction((tx) =>
                saveIngestMetadata(
                    v.parse(PostItemSchema, {
                        title: "post",
                        external_id: "order-post",
                        author: {},
                        platform: PostSource.XHS,
                        media: eids.map((eid) => ({
                            external_id: eid,
                            type: MediaType.IMAGE,
                            originals: [{ source_key: eid, kind: "IMAGE", url: `https://cdn.example/${eid}.jpg` }],
                        })),
                    }),
                    libraryId,
                    tx,
                ),
            );

        const first = await importPost(["m1", "m2", "m3"]);
        expect(await orderOf(first.postId)).toEqual(first.mediaIds);

        // Reversed, with a new media in front.
        const second = await importPost(["m0", "m3", "m2", "m1"]);
        expect(second.mediaIds.slice(1)).toEqual([...first.mediaIds].reverse());
        expect(await orderOf(first.postId)).toEqual(second.mediaIds);
    });
});
