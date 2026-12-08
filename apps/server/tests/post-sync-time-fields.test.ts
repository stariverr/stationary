import { describe, expect, test } from "bun:test";
import * as v from "valibot";

describe("post sync time fields", () => {
    test("accepts published_time for posts and media", async () => {
        const taskApi = await import("../src/features/ingest/schema");

        const parsed = v.parse(taskApi.SyncPostsSchema, {
            library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3",
            posts: [
                {
                    title: "Original timestamp",
                    description: "",
                    external_id: "post-1",
                    tags: [],
                    author: { name: "Author", external_id: "author-1" },
                    platform: "XHS",
                    published_time: "2024-01-02T03:04:05Z",
                    media: [
                        {
                            external_id: "media-1",
                            title: "Media",
                            description: "",
                            type: "IMAGE",
                            originals: [{ url: "https://example.com/image.jpg", source_key: "image", kind: "IMAGE" }],
                            published_time: "2024-01-02T03:05:06Z",
                        },
                    ],
                },
            ],
        });

        expect(parsed.posts[0].published_time?.toString()).toBe("2024-01-02T03:04:05Z");
        expect(parsed.library_id).toBe("018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3");
        expect(parsed.posts[0].media[0].published_time?.toString()).toBe("2024-01-02T03:05:06Z");
    });

    test("keeps legacy create_time input as an alias for original publish time", async () => {
        const taskApi = await import("../src/features/ingest/schema");

        const parsed = v.parse(taskApi.SyncPostsSchema, {
            library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3",
            posts: [
                {
                    title: "Legacy timestamp",
                    description: "",
                    external_id: "post-legacy",
                    tags: [],
                    author: { name: "Author", external_id: "author-1" },
                    platform: "DOUYIN",
                    create_time: "1710000000",
                    media: [
                        {
                            external_id: "media-legacy",
                            title: "",
                            description: "",
                            type: "VIDEO",
                            originals: [{ url: "https://example.com/video.mp4", source_key: "video", kind: "VIDEO" }],
                            create_time: "1710000000123",
                        },
                    ],
                },
            ],
        });

        expect(parsed.posts[0].published_time?.epochMilliseconds).toBe(1710000000000);
        expect(parsed.posts[0].media[0].published_time?.epochMilliseconds).toBe(1710000000123);
    });

    test("requires stable post and media external identities", async () => {
        const taskApi = await import("../src/features/ingest/schema");
        const result = v.safeParse(taskApi.SyncPostsSchema, {
            library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3",
            posts: [
                {
                    title: "Missing identity",
                    author: { name: "Author" },
                    platform: "XHS",
                    media: [
                        {
                            title: "Media",
                            type: "IMAGE",
                            originals: [{ url: "https://example.com/image.jpg", source_key: "image", kind: "IMAGE" }],
                        },
                    ],
                },
            ],
        });

        expect(result.success).toBe(false);
    });

    test("rejects duplicate media external identities within one post", async () => {
        const taskApi = await import("../src/features/ingest/schema");
        const result = v.safeParse(taskApi.SyncPostsSchema, {
            library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3",
            posts: [
                {
                    title: "Duplicate media",
                    external_id: "post-duplicate",
                    author: { name: "Author" },
                    platform: "XHS",
                    media: [
                        {
                            external_id: "same",
                            type: "IMAGE",
                            originals: [{ url: "https://example.com/a.jpg", source_key: "image", kind: "IMAGE" }],
                        },
                        {
                            external_id: "same",
                            type: "IMAGE",
                            originals: [{ url: "https://example.com/b.jpg", source_key: "image", kind: "IMAGE" }],
                        },
                    ],
                },
            ],
        });

        expect(result.success).toBe(false);
    });
});
