import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import postRouter from "@/api/v1/post";
import { PostFormat } from "@/db/schema";
import { PostItemSchema } from "@/features/ingest/schema";

const post = (extra: Record<string, unknown> = {}) => ({
    title: "column",
    external_id: "article:3000",
    author: { name: "a" },
    platform: "ZHIHU",
    kind: "ARTICLE",
    media: [],
    ...extra,
});
const cover = (externalId: string, url: unknown = `https://picx.zhimg.com/${externalId}_720w.jpg`) => ({ external_id: externalId, url });

describe("post sync cover", () => {
    test("left out, the cover is unchanged: an old client's post parses as before", () => {
        expect(v.parse(PostItemSchema, post()).cover).toBeUndefined();
    });

    test("null means the post has no cover", () => {
        expect(v.parse(PostItemSchema, post({ cover: null })).cover).toBeNull();
    });

    test("a cover's url is read as a list, and a TEXT post may have one", () => {
        const parsed = v.parse(PostItemSchema, post({ cover: cover("v2-abc", ["https://a.test/1.jpg", "https://b.test/1.jpg"]) }));
        expect(parsed.format).toBe(PostFormat.TEXT);
        expect(parsed.cover).toEqual({ external_id: "v2-abc", urls: ["https://a.test/1.jpg", "https://b.test/1.jpg"] });
    });

    test("an external_id outside an inline image's characters, a missing url or one that is not http(s) is rejected", () => {
        for (const bad of ["", "a b", "a(b)", "a/b", " a", "图"]) {
            expect(v.safeParse(PostItemSchema, post({ cover: cover(bad) })).success).toBe(false);
        }
        expect(v.safeParse(PostItemSchema, post({ cover: cover("Az09-._~") })).success).toBe(true);
        expect(v.safeParse(PostItemSchema, post({ cover: { external_id: "x" } })).success).toBe(false);
        expect(v.safeParse(PostItemSchema, post({ cover: cover("x", "data:image/png;base64,AAAA") })).success).toBe(false);
    });

    test("the sync endpoint answers an invalid cover with 400", async () => {
        const response = await postRouter.request("/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3", posts: [post({ cover: cover("a b") })] }),
        });
        expect(response.status).toBe(400);
    });
});
