import { describe, expect, test } from "bun:test";

describe("PostDetail header focus switch layout", () => {
    test("keeps the media stage free of a bottom filmstrip or floating info button", async () => {
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();

        expect(postDetail).not.toContain("<!-- Docked Stage Filmstrip");
        expect(postDetail).not.toContain("toggleMediaPage");
        expect(postDetail).not.toContain("<MediaEditorDialog");
    });

    test("keeps the inspector media switcher and management browser without a redundant anchor strip", async () => {
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();
        const mediaInspector = await Bun.file("app/components/MediaInspector.vue").text();

        expect(postDetail).not.toContain("<Tabs");
        expect(postDetail).not.toContain("post_detail.inspector.current_media");
        expect(postDetail).toContain("<!-- Horizontal media cards -->");
        expect(postDetail).toContain("isManagingMedia");
        expect(postDetail).toContain("post_detail.focus_post");
        expect(postDetail).toContain("post_detail.focus_media");
        expect(postDetail).toContain("post_detail.manage_media");
        expect(postDetail).toContain("common.done");
        expect(postDetail).toContain("<PostMediaBrowser");
        expect(postDetail).toContain("<MediaInspector");
        expect(postDetail).toContain("openMediaInspector");
        expect(mediaInspector).not.toContain("<Tabs");
        expect(mediaInspector).toContain("<Collapsible");
        expect(mediaInspector).toContain("<MediaEditor");
        expect(mediaInspector).toContain("<MediaAiPanel");
        expect(mediaInspector).toContain("<TagEditor");
        expect(mediaInspector).toContain("<RatingControl");
    });

    test("shares MediaInspector with MediaLightbox", async () => {
        const lightbox = await Bun.file("app/components/MediaLightbox.vue").text();

        expect(lightbox).toContain("<MediaInspector");
        expect(lightbox).toContain("show-post");
    });

    test("defines all new i18n keys in both en-US and zh-Hans", async () => {
        const en = JSON.parse(await Bun.file("i18n/locales/en-US.json").text());
        const zh = JSON.parse(await Bun.file("i18n/locales/zh-Hans.json").text());

        for (const locale of [en, zh]) {
            expect(typeof locale.common.details).toBe("string");
            expect(typeof locale.common.done).toBe("string");
            expect(typeof locale.common.duration).toBe("string");
            expect(typeof locale.post_detail.inspector_focus).toBe("string");
            expect(typeof locale.post_detail.focus_post).toBe("string");
            expect(typeof locale.post_detail.focus_media).toBe("string");
            expect(typeof locale.post_detail.inspect_media).toBe("string");
            expect(typeof locale.post_detail.manage_media).toBe("string");
        }
    });

    test("prefetches media details and avoids bare loading flashes when switching to media focus", async () => {
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();
        const mediaInspector = await Bun.file("app/components/MediaInspector.vue").text();
        const mediaEditor = await Bun.file("app/components/MediaEditor.vue").text();
        const mediaBrowser = await Bun.file("app/components/PostMediaBrowser.vue").text();
        const ratings = await Bun.file("app/queries/ratings.ts").text();

        expect(ratings).toContain("usePrefetchMediaDetail");
        expect(ratings).toContain("placeholderData");
        expect(ratings).toContain("staleTime");

        expect(postDetail).toContain("usePrefetchMediaDetail");
        expect(postDetail).toContain('@pointerenter="prefetchMediaDetail');
        expect(postDetail).toContain('@pointerdown="prefetchMediaDetail');

        expect(mediaInspector).toContain("useDelayedLoading");
        expect(mediaInspector).not.toContain('v-if="detailQuery.isLoading.value"');

        expect(mediaEditor).toContain("useMediaDetailQuery");
        expect(mediaEditor).toContain("useDelayedLoading");

        expect(mediaBrowser).toContain('v-if="isLoading && list.length === 0"');
    });

    test("omits missing post authors instead of rendering Unknown or a dangling separator", async () => {
        const postsQuery = await Bun.file("app/queries/posts.ts").text();
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();
        const postCard = await Bun.file("app/components/PostCard.vue").text();
        const postDetailInfo = await Bun.file("app/components/PostDetailInfo.vue").text();
        const mediaInspector = await Bun.file("app/components/MediaInspector.vue").text();

        expect(postsQuery).not.toContain('|| "Unknown"');
        expect(postsQuery).toContain("author: apiPost.author_name || null");
        expect(postsQuery).toContain("author: detail.author_name || null");

        expect(postDetail.match(/v-if="selectedPost\.author"/g)).toHaveLength(2);
        expect(postDetail).toContain(":alt=\"selectedPost.author || $t('post_detail.reading.unknown_author')\"");

        expect(postCard).toContain('v-if="post.author || post.author_avatar_url"');
        expect(postCard).not.toContain('post.author || "U"');

        expect(postDetailInfo).toContain('v-if="post.author || post.author_avatar_url"');
        expect(mediaInspector).toContain('v-if="postQuery.data.value.author || postQuery.data.value.author_avatar_url"');
    });
});
