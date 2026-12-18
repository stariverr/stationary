import { InlineImagePreviewSize, PreviewSize } from "@/db/schema";

/** How a preview is sized and encoded. An image is never enlarged: one smaller than the bound keeps its size. */
export interface PreviewProfile {
    /**
     * What `max` bounds: the longest edge, or only the width, which leaves the height free so a long screenshot stays
     * legible.
     */
    fit: "edge" | "width";
    max: number;
    /** SVT-AV1 quality for FFmpeg; lower is better. */
    crf: number;
    /** AVIF quality for ImageMagick; higher is better. */
    quality: number;
}

/** Bump when the rendered media previews change; every one rendered with an older recipe is rendered again. */
export const MEDIA_RECIPE_VERSION = 2;

export const PREVIEW_PROFILES: Record<PreviewSize, PreviewProfile> = {
    [PreviewSize.SMALL]: { fit: "edge", max: 360, crf: 35, quality: 50 },
    [PreviewSize.MEDIUM]: { fit: "edge", max: 720, crf: 28, quality: 60 },
    [PreviewSize.LARGE]: { fit: "edge", max: 1440, crf: 22, quality: 75 },
};

/**
 * Bump when the rendered inline image previews change; only those are rendered again, never a media's
 * (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图").
 */
export const INLINE_IMAGE_RECIPE_VERSION = 1;

/**
 * Inline images are read in the flow of a long text and often hold screenshots of text and tables, so READING bounds
 * only the width and encodes at a higher quality than LARGE.
 */
export const INLINE_IMAGE_PROFILES: Record<InlineImagePreviewSize, PreviewProfile> = {
    [InlineImagePreviewSize.READING]: { fit: "width", max: 1440, crf: 18, quality: 85 },
};
