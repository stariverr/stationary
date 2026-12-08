import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { SyncPostsSchema, MAX_SYNC_POSTS } from "@/features/ingest/schema";

const post = (index: number) => ({
    title: `Post ${index}`,
    description: "",
    external_id: `post-${index}`,
    tags: [],
    author: { name: "Author", external_id: "author-1" },
    platform: "XHS",
    media: [],
});

const task = (count: number) => ({
    library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3",
    posts: Array.from({ length: count }, (_, index) => post(index)),
});

describe("POST /api/v1/post/sync post limit", () => {
    test("accepts a batch at the limit", () => {
        expect(v.safeParse(SyncPostsSchema, task(MAX_SYNC_POSTS)).success).toBe(true);
    });

    test("rejects a batch over the limit", () => {
        const result = v.safeParse(SyncPostsSchema, task(MAX_SYNC_POSTS + 1));

        expect(result.success).toBe(false);
        expect(result.issues?.[0]?.message).toBe(`A sync request carries at most ${MAX_SYNC_POSTS} posts`);
    });
});
