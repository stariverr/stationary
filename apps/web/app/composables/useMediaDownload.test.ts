import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolveOriginalUrl } from "./useMediaDownload";

describe("resolveOriginalUrl", () => {
    test("returns null for empty values", () => {
        expect(resolveOriginalUrl(null, "https://example.com")).toBeNull();
        expect(resolveOriginalUrl(undefined, "https://example.com")).toBeNull();
        expect(resolveOriginalUrl("", "https://example.com")).toBeNull();
    });

    test("resolves relative paths against the origin and keeps absolute URLs", () => {
        expect(resolveOriginalUrl("/cdn/media/photo.jpg", "https://library.example")).toBe("https://library.example/cdn/media/photo.jpg");
        expect(resolveOriginalUrl("https://cdn.example/photo.jpg?token=1", "https://library.example")).toBe(
            "https://cdn.example/photo.jpg?token=1",
        );
    });
});

describe("media download, desktop context menu, and immersive fullscreen", () => {
    test("MediaContextMenu exposes download, open in new tab, and copy link without touch long-press", async () => {
        const contextMenu = await Bun.file("app/components/MediaContextMenu.vue").text();
        expect(contextMenu).toContain("useMediaDownload");
        expect(contextMenu).toContain("post_detail.download_original");
        expect(contextMenu).toContain("post_detail.viewer.open_original");
        expect(contextMenu).toContain("common.copy_link");
        expect(contextMenu).toContain('event.pointerType !== "mouse"');
        expect(contextMenu).toContain(':disabled="triggerDisabled"');
    });

    test("PostDetail restores immersive fullscreen mode, keeps the header menu, and wires MediaContextMenu", async () => {
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();
        expect(postDetail).toContain("isMediaOnly");
        expect(postDetail).toContain("enterMediaOnly");
        expect(postDetail).toContain("leaveMediaOnly");
        expect(postDetail).toContain('@click-media="handleMediaClick"');
        expect(postDetail).toContain("<Maximize2");
        expect(postDetail).toContain("<Minimize2");
        expect(postDetail).toContain("<MediaContextMenu");
        expect(postDetail).toContain('<DropdownMenu v-if="currentOriginal">');
        expect(postDetail).toContain("useMediaDownload");
    });

    test("MediaLightbox provides a visible toolbar download button and desktop MediaContextMenu", async () => {
        const lightbox = await Bun.file("app/components/MediaLightbox.vue").text();
        expect(lightbox).toContain("<MediaContextMenu");
        expect(lightbox).toContain("downloadCurrentMedia");
        expect(lightbox).toContain("post_detail.download_original");
        expect(lightbox).toContain("useMediaDownload");
        expect(lightbox).toContain("select-none pointer-events-none");
    });

    test("MediaEditor delegates original downloads to useMediaDownload", async () => {
        const editor = await Bun.file("app/components/MediaEditor.vue").text();
        expect(editor).toContain("useMediaDownload");
    });

    test("ships all required i18n keys across all 12 locales", async () => {
        const requiredKeys = [
            "common.more",
            "common.copy_link",
            "post_detail.download_original",
            "post_detail.media_fullscreen",
            "post_detail.exit_fullscreen",
            "post_detail.viewer.open_original",
            "post_detail.viewer.download",
            "post_detail.toasts.download_failed",
            "post_detail.toasts.copy_media_link_success",
            "post_detail.toasts.copy_media_link_failed",
        ];
        const files = readdirSync("i18n/locales").filter((file) => file.endsWith(".json"));
        expect(files).toHaveLength(12);

        for (const file of files) {
            const locale = JSON.parse(await Bun.file(`i18n/locales/${file}`).text()) as Record<string, unknown>;
            for (const keyPath of requiredKeys) {
                const value = keyPath.split(".").reduce<unknown>((cur, part) => {
                    if (cur && typeof cur === "object") return (cur as Record<string, unknown>)[part];
                    return undefined;
                }, locale);
                expect(typeof value, `${file} missing ${keyPath}`).toBe("string");
                expect((value as string).length, `${file} empty ${keyPath}`).toBeGreaterThan(0);
            }
        }
    });
});
