import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { PostDetailResponseBodySchema, PostListItemSchema } from "@/types/post";

describe('PostCard cover (docs/content_model.zh-Hans.md "4.4 展示规则")', () => {
    test("shows the post's own cover before its first media, and the quoted post's media only after both", async () => {
        const card = await Bun.file("app/components/PostCard.vue").text();
        const cover = card.indexOf('v-if="coverUrl"');
        const coverPending = card.indexOf('v-else-if="post.cover"');
        const quote = card.indexOf("v-else-if=\"post.type === 'TEXT' && quoteCoverUrl\"");
        const media = card.indexOf("v-else-if=\"post.type === 'MULTI_MEDIA'");

        expect(cover).toBeGreaterThan(-1);
        expect(cover).toBeLessThan(coverPending);
        expect(coverPending).toBeLessThan(quote);
        expect(quote).toBeLessThan(media);
        expect(card).toContain("previewThumbnailUrl(post.cover?.previews)");
        expect(card).toContain('previewSrcset(post.cover?.previews) ?? undefined"');
    });

    test("a summary carries the cover with its state and previews, or null when the post has none", () => {
        const summary = {
            id: "post-1",
            library_id: "library-1",
            kind: "ARTICLE",
            title: "A column",
            excerpt: "First paragraph.",
            source: "ZHIHU",
            author_name: "a",
            media: [],
            type: "TEXT",
            error_kind: null,
            rating: null,
            quote_cover: null,
            reply_to: null,
        };
        const previews = { small: { url: "https://cdn.test/s.avif", width: 360, height: 180 }, medium: null, large: null };
        const cover = { status: "COMPLETED" as const, width: 2000, height: 1000, previews };
        expect(v.parse(PostListItemSchema, { ...summary, cover }).cover).toEqual(cover);
        expect(v.parse(PostListItemSchema, { ...summary, cover: null }).cover).toBeNull();

        // The detail is the summary as it is with more fields: the same cover parses to the same value.
        const detail = {
            ...summary,
            cover,
            tags: [],
            author_avatar_url: null,
            create_time: null,
            published_time: null,
            sync_status: "COMPLETED",
            description: "",
            format: "TEXT",
            inline_images: {},
            eid: "e1",
            url: null,
            author_external_id: null,
            media_count: 0,
        };
        expect(v.parse(PostDetailResponseBodySchema, detail).cover).toEqual(v.parse(PostListItemSchema, detail).cover);
    });

    test("every field of the summary schema is in the detail schema, with the same schema", () => {
        for (const [key, schema] of Object.entries(PostListItemSchema.entries)) {
            expect(PostDetailResponseBodySchema.entries).toHaveProperty(key);
            expect((PostDetailResponseBodySchema.entries as Record<string, unknown>)[key]).toBe(schema);
        }
    });

    test("a text card shows the summary's plain-text excerpt, never the Markdown description", async () => {
        const card = await Bun.file("app/components/PostCard.vue").text();
        expect(card).toContain("post.excerpt || post.title");
        expect(card).not.toContain("post.description");
        const quote = await Bun.file("app/components/PostQuoteCard.vue").text();
        expect(quote).toContain("quoted.excerpt || quoted.title");
        expect(quote).not.toContain("quoted.description");
    });
});
