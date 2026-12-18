import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { PostListItemSchema } from "@/types/post";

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
        expect(card).toContain("previewThumbnailUrl(post.cover)");
        expect(card).toContain('previewSrcset(post.cover) ?? undefined"');
    });

    test("a summary carries the cover's previews, or null when the post has none", () => {
        const summary = {
            id: "post-1",
            library_id: "library-1",
            title: "A column",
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
        expect(v.parse(PostListItemSchema, { ...summary, cover: previews }).cover).toEqual(previews);
        expect(v.parse(PostListItemSchema, { ...summary, cover: null }).cover).toBeNull();
    });
});
