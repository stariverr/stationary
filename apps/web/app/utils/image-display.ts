import type { MediaPreviews, PreviewImage } from "@/types/post";

export type ImageDisplayMode = "preview" | "original";
export type ImageOriginalState = "none" | "preview" | "loading" | "original";

export interface Dimensions {
    width: number;
    height: number;
}

const MIN_ZOOM_TO_UPGRADE = 1.1;
const ZOOM_UPGRADE_EPSILON = 1.001;

/** Returns the largest available preview image object (`large`, else `medium`, else `small`). */
export function largestPreview(previews: MediaPreviews | null | undefined): PreviewImage | null {
    return previews?.large ?? previews?.medium ?? previews?.small ?? null;
}

/** Whether `url` points to one of the media's generated preview assets rather than its original file. */
export function isPreviewUrl(url: string | null | undefined, previews: MediaPreviews | null | undefined): boolean {
    if (!url || !previews) return false;
    return url === previews.small?.url || url === previews.medium?.url || url === previews.large?.url;
}

/** Returns the media's original URL when it is distinct from its generated preview URLs, otherwise an empty string. */
export function resolveOriginalImageUrl(url: string | null | undefined, previews: MediaPreviews | null | undefined): string {
    if (!url) return "";
    return isPreviewUrl(url, previews) ? "" : url;
}

/**
 * Determines whether the current zoom level renders the image larger than the active preview's native pixels.
 * Requires an intentional zoom gesture (`zoom >= 1.1`) so fit-to-screen opens and tiny pinch jitters stay on preview.
 */
export function shouldUpgradeToOriginalOnZoom(params: {
    zoom: number;
    containerSize: Dimensions;
    previewSize: Dimensions | null;
    naturalSize: Dimensions | null;
    rotation?: number;
}): boolean {
    const { zoom, containerSize, previewSize, naturalSize, rotation = 0 } = params;
    if (!Number.isFinite(zoom) || zoom < MIN_ZOOM_TO_UPGRADE) return false;
    if (!previewSize || previewSize.width <= 0 || previewSize.height <= 0) return false;
    if (containerSize.width <= 0 || containerSize.height <= 0) return false;

    if (
        naturalSize &&
        naturalSize.width > 0 &&
        naturalSize.height > 0 &&
        naturalSize.width <= previewSize.width &&
        naturalSize.height <= previewSize.height
    ) {
        return false;
    }

    const rad = (rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const previewW = previewSize.width * cos + previewSize.height * sin;
    const previewH = previewSize.width * sin + previewSize.height * cos;
    const previewFitScale = Math.min(containerSize.width / previewW, containerSize.height / previewH);
    return previewFitScale * zoom > ZOOM_UPGRADE_EPSILON;
}
