import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import postRouter from "@/api/v1/post";
import { PostFormat, PostKind } from "@/db/schema";
import { PostItemSchema } from "@/features/ingest/schema";
import { inlineImageEid, inlineImageRefs } from "@stationary/markdown";

const post = (extra: Record<string, unknown> = {}) => ({
    title: "answer",
    external_id: "answer:2000",
    author: { name: "a" },
    platform: "ZHIHU",
    media: [],
    ...extra,
});
const image = (externalId: string, url: unknown = `https://pic1.zhimg.com/${externalId}.jpg`) => ({ external_id: externalId, url });
const markdown = (extra: Record<string, unknown> = {}) =>
    post({ format: "MARKDOWN", description: "![a](inline:v2-abc)", inline_images: [image("v2-abc")], ...extra });
const issues = (input: unknown) => v.safeParse(PostItemSchema, input).issues?.map((issue) => issue.message) ?? [];

describe("post sync kind, format and inline images", () => {
    test("a post that sends none of them is a plain-text POST whose inline images stay as they are", () => {
        const parsed = v.parse(PostItemSchema, post({ platform: "X" }));
        expect(parsed.kind).toBe(PostKind.POST);
        expect(parsed.format).toBe(PostFormat.TEXT);
        expect(parsed.inline_images).toBeUndefined();
    });

    test("a Markdown answer takes its inline images, each url read as a list", () => {
        const parsed = v.parse(
            PostItemSchema,
            markdown({ kind: "ANSWER", inline_images: [image("v2-abc", ["https://a.test/1.jpg", "https://b.test/1.jpg"])] }),
        );
        expect(parsed.kind).toBe(PostKind.ANSWER);
        expect(parsed.inline_images).toEqual([{ external_id: "v2-abc", urls: ["https://a.test/1.jpg", "https://b.test/1.jpg"] }]);
    });

    test("inline images of a TEXT description are rejected, whether TEXT is sent or left out", () => {
        expect(issues(markdown({ format: "TEXT" }))).toEqual(["Post answer:2000: inline_images needs format MARKDOWN"]);
        expect(issues(markdown({ format: undefined }))).toEqual(["Post answer:2000: inline_images needs format MARKDOWN"]);
    });

    test("null inline images are rejected", () => {
        expect(v.safeParse(PostItemSchema, markdown({ inline_images: null })).success).toBe(false);
    });

    test("an external_id outside the allowed characters is rejected", () => {
        for (const bad of ["", "a b", "a(b)", "a]b", "a\\b", "a/b", "a%20", " a", "图"]) {
            expect(v.safeParse(PostItemSchema, markdown({ inline_images: [image(bad)] })).success).toBe(false);
        }
        expect(v.safeParse(PostItemSchema, markdown({ inline_images: [image("Az09-._~")] })).success).toBe(true);
    });

    test("an external_id listed twice, an unknown kind or format, or a url that is not http(s) is rejected", () => {
        expect(issues(markdown({ inline_images: [image("x"), image("x")] }))).toEqual([
            "Post answer:2000: inline_images[].external_id must be unique within the post",
        ]);
        expect(v.safeParse(PostItemSchema, markdown({ kind: "PIN" })).success).toBe(false);
        expect(v.safeParse(PostItemSchema, markdown({ format: "HTML" })).success).toBe(false);
        expect(v.safeParse(PostItemSchema, markdown({ inline_images: [image("x", "data:image/png;base64,AAAA")] })).success).toBe(false);
    });

    test("the sync endpoint answers a violation with 400", async () => {
        const response = await postRouter.request("/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ library_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3", posts: [markdown({ format: "TEXT" })] }),
        });
        expect(response.status).toBe(400);
        expect(((await response.json()) as { message: string }).message).toBe("Post answer:2000: inline_images needs format MARKDOWN");
    });
});

describe("inline image references in a description", () => {
    test("each referenced image counts once, in the order it first appears", async () => {
        expect(await inlineImageRefs("![a](inline:b) text ![a again](inline:a) ![b again](inline:b)")).toEqual(["b", "a"]);
    });

    test("images in code spans and code blocks are code", async () => {
        const body = ["`![a](inline:span)`", "```\n![a](inline:fenced)\n```", "    ![a](inline:indented)", "![a](inline:real)"].join(
            "\n\n",
        );
        expect(await inlineImageRefs(body)).toEqual(["real"]);
    });

    test("images inside lists, quotes, tables and links count; reference definitions resolve", async () => {
        const body =
            "- ![a](inline:list)\n\n> ![a](inline:quote)\n\n| h |\n| - |\n| ![a](inline:table) |\n\n[![a](inline:link)](https://a.test)\n\n![a][r]\n\n[r]: inline:refdef";
        expect(await inlineImageRefs(body)).toEqual(["list", "quote", "table", "link", "refdef"]);
    });

    test("raw HTML, other destinations and ids outside the allowed characters are not inline images", async () => {
        const body =
            '<img src="inline:html"> ![a](https://a.test/x.jpg) ![a](<inline:a b>) ![a](inline:%41) ![a](INLINE:upper) ![a](inline:)';
        expect(await inlineImageRefs(body)).toEqual([]);
    });

    test("inlineImageEid reads only inline:<eid>", () => {
        expect(inlineImageEid("inline:v2-abc")).toBe("v2-abc");
        expect(inlineImageEid("inline:a b")).toBeNull();
        expect(inlineImageEid("https://a.test")).toBeNull();
        expect(inlineImageEid(undefined)).toBeNull();
    });
});
