import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import type { MediaPreviews } from "@/types/post";
import { isPreviewUrl, largestPreview, resolveOriginalImageUrl, shouldUpgradeToOriginalOnZoom } from "./image-display";

const samplePreviews: MediaPreviews = {
    small: { url: "/files/small.avif", width: 360, height: 270 },
    medium: { url: "/files/medium.avif", width: 720, height: 540 },
    large: { url: "/files/large.avif", width: 1440, height: 1080 },
};

describe("image display helpers", () => {
    test("largestPreview picks large, falling back to medium then small", () => {
        expect(largestPreview(samplePreviews)?.url).toBe("/files/large.avif");
        expect(largestPreview({ ...samplePreviews, large: null })?.url).toBe("/files/medium.avif");
        expect(largestPreview({ small: samplePreviews.small, medium: null, large: null })?.url).toBe("/files/small.avif");
        expect(largestPreview({ small: null, medium: null, large: null })).toBeNull();
        expect(largestPreview(null)).toBeNull();
    });

    test("resolveOriginalImageUrl suppresses seeded preview URLs and preserves distinct originals", () => {
        expect(isPreviewUrl("/files/large.avif", samplePreviews)).toBe(true);
        expect(isPreviewUrl("/files/medium.avif", samplePreviews)).toBe(true);
        expect(isPreviewUrl("/files/small.avif", samplePreviews)).toBe(true);
        expect(isPreviewUrl("/files/original.heic", samplePreviews)).toBe(false);

        expect(resolveOriginalImageUrl("/files/large.avif", samplePreviews)).toBe("");
        expect(resolveOriginalImageUrl("/files/original.heic", samplePreviews)).toBe("/files/original.heic");
        expect(resolveOriginalImageUrl("/files/original.heic", { small: null, medium: null, large: null })).toBe("/files/original.heic");
        expect(resolveOriginalImageUrl(null, samplePreviews)).toBe("");
    });

    test("shouldUpgradeToOriginalOnZoom keeps zoom=1 on preview even when container exceeds preview size", () => {
        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1,
                containerSize: { width: 2560, height: 1440 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
            }),
        ).toBe(false);

        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1.05,
                containerSize: { width: 2560, height: 1440 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
            }),
        ).toBe(false);

        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1.15,
                containerSize: { width: 2560, height: 1440 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
            }),
        ).toBe(true);
    });

    test("shouldUpgradeToOriginalOnZoom triggers only when zoomed beyond preview pixel dimensions", () => {
        // Container 900x700 fits 1440x1080 at scale 0.625 -> threshold zoom is 1 / 0.625 = 1.6.
        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1.5,
                containerSize: { width: 900, height: 700 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
            }),
        ).toBe(false);

        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1.65,
                containerSize: { width: 900, height: 700 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
            }),
        ).toBe(true);

        // When natural dimensions are not yet known, zoom past preview still upgrades.
        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1.65,
                containerSize: { width: 900, height: 700 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: null,
            }),
        ).toBe(true);

        // When the original is no larger than the preview, zooming does not trigger an original fetch.
        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 3,
                containerSize: { width: 900, height: 700 },
                previewSize: { width: 800, height: 600 },
                naturalSize: { width: 800, height: 600 },
            }),
        ).toBe(false);
    });

    test("shouldUpgradeToOriginalOnZoom accounts for 90-degree rotation", () => {
        // 1440x1080 rotated 90deg becomes 1080x1440, fitting 800x720 at scale 720 / 1440 = 0.5 -> threshold 2.0.
        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 1.9,
                containerSize: { width: 800, height: 720 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
                rotation: 90,
            }),
        ).toBe(false);

        expect(
            shouldUpgradeToOriginalOnZoom({
                zoom: 2.05,
                containerSize: { width: 800, height: 720 },
                previewSize: { width: 1440, height: 1080 },
                naturalSize: { width: 4000, height: 3000 },
                rotation: 90,
            }),
        ).toBe(true);
    });
});

describe("preview-first image viewer and settings wiring", () => {
    test("UniversalMediaViewer, PostDetail, MediaLightbox, and general settings wire preview-first loading", async () => {
        const viewer = await Bun.file("app/components/UniversalMediaViewer.vue").text();
        const livePhoto = await Bun.file("app/components/LivePhotoPlayer.vue").text();
        const postDetail = await Bun.file("app/components/PostDetail.vue").text();
        const lightbox = await Bun.file("app/components/MediaLightbox.vue").text();
        const originalControl = await Bun.file("app/components/OriginalImageControl.vue").text();
        const settings = await Bun.file("app/pages/settings/general.vue").text();
        const layoutStore = await Bun.file("app/stores/layout.ts").text();

        expect(viewer).toContain("shouldUpgradeToOriginalOnZoom");
        expect(viewer).toContain("useProgressiveImageLayers");
        expect(viewer).toContain("useLayoutStore");
        expect(livePhoto).toContain("useProgressiveImageLayers");

        expect(postDetail).toContain("useOriginalImageControl");
        expect(postDetail).toContain("<OriginalImageControl");
        expect(lightbox).toContain("<UniversalMediaViewer");
        expect(lightbox).toContain("useOriginalImageControl");
        expect(lightbox).toContain("<OriginalImageControl");
        expect(originalControl).toContain("post_detail.viewer.view_original");
        expect(originalControl).toContain("post_detail.viewer.loading_original");
        expect(originalControl).not.toContain("<Check");
        expect(originalControl).not.toContain("original_badge");

        expect(layoutStore).toContain("stationary-image-display-mode");
        expect(settings).toContain("settings.general.image_display");
    });

    test("ships all STA-180 i18n keys across all 12 locales", async () => {
        const requiredKeys = [
            "settings.general.image_display",
            "settings.general.image_display_desc",
            "settings.general.image_display_preview",
            "settings.general.image_display_original",
            "post_detail.viewer.view_original",
            "post_detail.viewer.loading_original",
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
