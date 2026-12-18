<script setup lang="ts">
import { computed, ref, watch, onUnmounted } from "vue";
import { useResizeObserver } from "@vueuse/core";
import { Music, FileText, FileImage, ShieldAlert } from "@lucide/vue";
import MediaVideoPlayer from "./MediaVideoPlayer.vue";
import LivePhotoPlayer from "./LivePhotoPlayer.vue";
import HeicImage from "./HeicImage.vue";
import { isHeic } from "@/utils/heic-decoder";
import { mainOriginal, previewPosterUrl } from "@/utils/media";
import { largestPreview, resolveOriginalImageUrl, shouldUpgradeToOriginalOnZoom, type ImageOriginalState } from "@/utils/image-display";
import { useImageZoomPan } from "@/composables/useImageZoomPan";
import { LAYER_FADE_MS, useProgressiveImageLayers } from "@/composables/useProgressiveImageLayers";
import { useLayoutStore } from "@/stores/layout";
import type { MediaViewerItem } from "@/types/post";

type MediaItem = MediaViewerItem;

const props = withDefaults(
    defineProps<{
        media: MediaItem | null;
        isLoading?: boolean;
        interactive?: boolean;
        hideBadge?: boolean;
        zoom?: number;
        rotation?: number;
        maxZoom?: number;
        autoplay?: boolean;
        /**
         * Static stand-in for a neighbouring item: its first frame only, with no player, quality upgrade or gestures.
         * Turning it off in place makes it the full viewer without repainting what it already shows.
         */
        preview?: boolean;
        /** Overrides the device's image display preference (`preview` vs `original`) when provided. */
        preferOriginal?: boolean;
        /** Requests loading the original image for the current item on demand. */
        loadOriginal?: boolean;
    }>(),
    {
        isLoading: false,
        interactive: false,
        hideBadge: false,
        zoom: 1,
        rotation: 0,
        maxZoom: 5,
        autoplay: true,
        preview: false,
        preferOriginal: undefined,
        loadOriginal: false,
    },
);

const emit = defineEmits<{
    (e: "click-media"): void;
    (e: "zoom-change", zoom: number): void;
    /** Rendered size of the fitted image relative to its natural pixels; null while unknown. */
    (e: "fit-scale-change", scale: number | null): void;
    (e: "original-state-change", state: ImageOriginalState): void;
    (e: "update:load-original", value: boolean): void;
    (e: "play"): void;
    (e: "pause"): void;
}>();

const layoutStore = useLayoutStore();
const preferOriginal = computed(() => props.preferOriginal ?? layoutStore.imageDisplayMode === "original");

// 1. Preview images
const defaultPosterUrl = computed(() => previewPosterUrl(props.media?.previews) ?? "");
/** The preview painted first under a full image: small enough to decode at once. */
const lowResPreviewUrl = computed(() => {
    const previews = props.media?.previews;
    return previews?.medium?.url ?? previews?.small?.url ?? previews?.large?.url ?? "";
});

const isImageOrLivePhoto = computed(() => props.media?.type === "IMAGE" || props.media?.type === "LIVE_PHOTO");
const activePreview = computed(() => (isImageOrLivePhoto.value ? largestPreview(props.media?.previews) : null));
const previewUrl = computed(() => activePreview.value?.url ?? "");
const originalUrl = computed(() => (isImageOrLivePhoto.value ? resolveOriginalImageUrl(props.media?.url, props.media?.previews) : ""));
const originalMimeType = computed(() => {
    if (!props.media) return undefined;
    if (props.media.mime_type) return props.media.mime_type;
    if (props.media.url && props.media.originals?.length) {
        return mainOriginal({ url: props.media.url, originals: props.media.originals })?.mime_type ?? undefined;
    }
    return undefined;
});
const hasDistinctOriginal = computed(() =>
    Boolean(previewUrl.value && ((originalUrl.value && originalUrl.value !== previewUrl.value) || props.media?.hasDeferredOriginal)),
);

const requestedOriginalMediaId = ref<string | null>(null);
const failedOriginalMediaId = ref<string | null>(null);
const loadedLivePhotoUrl = ref("");

watch(
    () => props.loadOriginal,
    (requested) => {
        const mediaId = props.media?.id;
        if (!mediaId) return;
        if (requested) {
            failedOriginalMediaId.value = null;
            requestedOriginalMediaId.value = mediaId;
        } else if (requestedOriginalMediaId.value === mediaId) {
            requestedOriginalMediaId.value = null;
        }
    },
    { immediate: true },
);

const isOriginalRequested = computed(() =>
    Boolean(props.media?.id && (props.loadOriginal || requestedOriginalMediaId.value === props.media.id)),
);

const shouldLoadOriginal = computed(
    () =>
        !props.preview &&
        hasDistinctOriginal.value &&
        failedOriginalMediaId.value !== props.media?.id &&
        (preferOriginal.value || isOriginalRequested.value),
);

const targetImageUrl = computed(() => {
    if (!isImageOrLivePhoto.value) return "";
    if (shouldLoadOriginal.value) return originalUrl.value || previewUrl.value;
    return previewUrl.value || originalUrl.value;
});

const baseImageUrl = computed(() => {
    if (!isImageOrLivePhoto.value) return "";
    // In "Original" mode, paint the smaller preview first while the full-size image loads/decodes.
    if (shouldLoadOriginal.value) return lowResPreviewUrl.value || previewUrl.value || targetImageUrl.value;
    return targetImageUrl.value;
});

// 2. LIVE PHOTO: the image is the preview or original still, the motion is the video original it plays directly.
const livePhotoImageSrc = computed(() => {
    if (!props.media || props.media.type !== "LIVE_PHOTO") return "";
    return targetImageUrl.value || defaultPosterUrl.value;
});
const livePhotoPlaceholderSrc = computed(() => {
    if (!props.media || props.media.type !== "LIVE_PHOTO") return "";
    return baseImageUrl.value || defaultPosterUrl.value;
});

const livePhotoVideoSrc = computed(() => {
    if (!props.media || props.media.type !== "LIVE_PHOTO") return "";
    return props.media.playback?.direct_url || "";
});

// 3. IMAGE
const imageSrcUrl = computed(() => {
    if (!props.media || props.media.type !== "IMAGE") return "";
    return targetImageUrl.value || defaultPosterUrl.value;
});

const contentAssetUrl = computed(() => props.media?.url || "");

const showLoadingSpinner = ref(false);
let loadingTimer: ReturnType<typeof setTimeout> | null = null;

const clearLoadingTimer = () => {
    if (loadingTimer) {
        clearTimeout(loadingTimer);
        loadingTimer = null;
    }
};

const markOriginalFailed = (url: string) => {
    const mediaId = props.media?.id;
    if (!mediaId || url !== originalUrl.value) return;
    failedOriginalMediaId.value = mediaId;
    if (requestedOriginalMediaId.value === mediaId) requestedOriginalMediaId.value = null;
    emit("update:load-original", false);
};

const { layers, handleLayerLoaded, handleLayerShown, handleLayerError } = useProgressiveImageLayers({
    itemKey: () => (props.media?.type === "IMAGE" ? props.media.id : null),
    baseUrl: () => (props.media?.type === "IMAGE" ? baseImageUrl.value || imageSrcUrl.value : ""),
    targetUrl: () => (props.media?.type === "IMAGE" ? imageSrcUrl.value : ""),
    preview: () => props.preview,
    onLayerLoaded: (_layer, _index, image, isTopLayer) => {
        clearLoadingTimer();
        showLoadingSpinner.value = false;
        // Below the top layer sits only a lower-quality source, whose size is not the image's.
        if (isTopLayer) recordNaturalSize(image);
    },
    onLayerError: (layer) => {
        clearLoadingTimer();
        showLoadingSpinner.value = false;
        markOriginalFailed(layer.url);
    },
});

const handleLivePhotoLoaded = (url: string) => {
    loadedLivePhotoUrl.value = url;
};

const handleLivePhotoError = (url: string) => {
    markOriginalFailed(url);
};

/** The blurred backdrop keeps the preview: a full-size decode would only be blurred away. */
const backdropUrl = computed(() => {
    if (shouldLoadOriginal.value) return lowResPreviewUrl.value || previewUrl.value || originalUrl.value;
    return previewUrl.value || lowResPreviewUrl.value || originalUrl.value;
});

watch(
    () => [props.media?.id, imageSrcUrl.value, livePhotoImageSrc.value, baseImageUrl.value, props.preview],
    () => {
        clearLoadingTimer();
        showLoadingSpinner.value = false;
    },
    { immediate: true },
);

const originalState = computed<ImageOriginalState>(() => {
    if (props.preview || !isImageOrLivePhoto.value || !hasDistinctOriginal.value) return "none";
    const isLoaded =
        props.media?.type === "LIVE_PHOTO"
            ? Boolean(originalUrl.value && loadedLivePhotoUrl.value === originalUrl.value)
            : Boolean(originalUrl.value && layers.value.some((layer) => layer.url === originalUrl.value && layer.loaded));
    if (isLoaded) return "original";
    if (shouldLoadOriginal.value) return "loading";
    return "preview";
});

watch(
    [originalState, () => props.preview],
    ([state, isPreview]) => {
        if (!isPreview) emit("original-state-change", state);
    },
    { immediate: true },
);

// Fit scale: how large the contained (zoom = 1) image renders relative to its natural pixel size.
const imageContainerRef = ref<HTMLElement | null>(null);
const loadedNaturalSize = ref<{ width: number; height: number } | null>(null);
const containerSize = ref({ width: 0, height: 0 });

watch(
    () => props.media?.id,
    () => {
        loadedNaturalSize.value = null;
        loadedLivePhotoUrl.value = "";
    },
);

useResizeObserver(imageContainerRef, ([entry]) => {
    if (!entry) return;
    containerSize.value = { width: entry.contentRect.width, height: entry.contentRect.height };
});

const originalNaturalSize = computed(() => {
    const media = props.media;
    if (!media || (media.type !== "IMAGE" && media.type !== "LIVE_PHOTO")) return null;
    return media.width && media.height ? { width: media.width, height: media.height } : null;
});

const resolvedNaturalSize = computed(() => {
    const media = props.media;
    if (!media || (media.type !== "IMAGE" && media.type !== "LIVE_PHOTO")) return null;
    return originalNaturalSize.value ?? loadedNaturalSize.value;
});

const fitScale = computed(() => {
    const natural = resolvedNaturalSize.value;
    const { width, height } = containerSize.value;
    if (!natural || !width || !height) return null;
    return Math.min(width / natural.width, height / natural.height);
});

// A preview that becomes the current item reports its scale then.
watch(
    [fitScale, () => props.preview],
    ([scale, preview]) => {
        if (!preview) emit("fit-scale-change", scale);
    },
    { immediate: true },
);

const recordNaturalSize = (image: HTMLImageElement) => {
    if (image.naturalWidth && image.naturalHeight) {
        loadedNaturalSize.value = { width: image.naturalWidth, height: image.naturalHeight };
    }
};

onUnmounted(clearLoadingTimer);

const {
    scale: currentScale,
    isDragging,
    transformStyle,
} = useImageZoomPan(imageContainerRef, {
    enabled: () => props.interactive && !props.preview,
    zoom: () => props.zoom,
    maxZoom: () => props.maxZoom,
    rotation: () => props.rotation,
    containerSize,
    naturalSize: resolvedNaturalSize,
    onZoomChange: (nextZoom) => emit("zoom-change", nextZoom),
    onClick: () => emit("click-media"),
});

watch(
    [
        () => props.media?.id,
        () => props.preview,
        () => props.zoom,
        currentScale,
        containerSize,
        activePreview,
        originalNaturalSize,
        () => props.rotation,
    ],
    ([mediaId, isPreview]) => {
        if (!mediaId || isPreview || !hasDistinctOriginal.value) return;
        if (preferOriginal.value || isOriginalRequested.value || failedOriginalMediaId.value === mediaId) return;
        const preview = activePreview.value;
        if (!preview) return;
        const zoom = Math.max(props.zoom, currentScale.value);
        if (
            shouldUpgradeToOriginalOnZoom({
                zoom,
                containerSize: containerSize.value,
                previewSize: { width: preview.width, height: preview.height },
                naturalSize: originalNaturalSize.value,
                rotation: props.rotation,
            })
        ) {
            requestedOriginalMediaId.value = mediaId;
            emit("update:load-original", true);
        }
    },
    { flush: "post" },
);

const viewerCursorClass = computed(() => {
    if (!props.interactive) return "";
    if (currentScale.value > 1) {
        return isDragging.value ? "cursor-grabbing" : "cursor-grab";
    }
    return "cursor-pointer";
});
</script>

<template>
    <div
        class="dark relative flex h-full w-full items-center justify-center bg-black text-foreground select-none"
        :class="viewerCursorClass"
    >
        <!-- Floating Glassmorphism Loading Indicator (Only shown after 200ms delay for slow loads when no image is visible) -->
        <div
            v-if="(isLoading && !layers.length) || showLoadingSpinner"
            class="absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-xs z-30 pointer-events-none transition-opacity duration-300"
        >
            <div
                class="flex items-center gap-2.5 px-4 py-2 rounded-full bg-popover/85 border text-popover-foreground shadow-2xl backdrop-blur-xl"
            >
                <div class="w-4 h-4 rounded-full border-2 border-info/30 border-t-info animate-spin shrink-0"></div>
                <span class="text-xs font-semibold text-foreground">{{ $t("post_detail.viewer.loading") }}</span>
            </div>
        </div>

        <!-- No Media Selected / Empty State -->
        <div v-if="!media" class="text-muted-foreground flex flex-col items-center gap-2 p-8">
            <FileImage class="w-12 h-12 text-muted-foreground/70" />
            <p class="text-sm font-medium">{{ $t("post_detail.viewer.empty") }}</p>
        </div>

        <!-- Content Players (Rendered whenever media exists so <img> tags mount & trigger @load) -->
        <div v-else :key="media.id" class="w-full h-full flex items-center justify-center overflow-hidden">
            <!-- 1. VIDEO -->
            <template v-if="media.type === 'VIDEO'">
                <div class="w-full h-full max-w-full max-h-full flex items-center justify-center p-0">
                    <!-- Until its playback arrives (a seeded list item) a video shows its poster -->
                    <img
                        v-if="preview || (!media.playback && defaultPosterUrl)"
                        :src="defaultPosterUrl || undefined"
                        class="h-full w-full object-contain select-none pointer-events-none"
                        draggable="false"
                        alt=""
                    />
                    <MediaVideoPlayer
                        v-else-if="media.playback"
                        :poster="defaultPosterUrl"
                        :playback="media.playback"
                        :width="media.width ?? undefined"
                        :height="media.height ?? undefined"
                        :autoplay="props.autoplay"
                        @play="emit('play')"
                        @pause="emit('pause')"
                        class="w-full h-full"
                    />
                    <div v-else class="text-muted-foreground flex flex-col items-center gap-2">
                        <ShieldAlert class="w-10 h-10 text-destructive" />
                        <p class="text-xs">{{ $t("post_detail.viewer.video_missing") }}</p>
                    </div>
                </div>
            </template>

            <!-- 2. LIVE PHOTO -->
            <template v-else-if="media.type === 'LIVE_PHOTO'">
                <div
                    ref="imageContainerRef"
                    class="w-full h-full flex items-center justify-center relative overflow-hidden touch-none"
                    @dragstart.prevent
                >
                    <!-- Ambient Blur Backdrop -->
                    <template v-if="backdropUrl || livePhotoImageSrc">
                        <HeicImage
                            v-if="isHeic(backdropUrl || livePhotoImageSrc)"
                            :src="(backdropUrl || livePhotoImageSrc)!"
                            no-spinner
                            class="absolute inset-0 w-full h-full object-cover filter blur-3xl opacity-25 scale-110 pointer-events-none select-none"
                            aria-hidden="true"
                        />
                        <img
                            v-else
                            :src="(backdropUrl || livePhotoImageSrc)!"
                            class="absolute inset-0 w-full h-full object-cover filter blur-3xl opacity-25 scale-110 pointer-events-none select-none"
                            aria-hidden="true"
                        />
                    </template>
                    <LivePhotoPlayer
                        :item-key="media.id"
                        :src="livePhotoImageSrc"
                        :placeholder="livePhotoPlaceholderSrc"
                        :mime-type="targetImageUrl === originalUrl ? originalMimeType : undefined"
                        :live-src="preview ? '' : livePhotoVideoSrc"
                        :hide-badge="props.hideBadge"
                        badge-position="top-left-below-header"
                        :width="media.width ?? undefined"
                        :height="media.height ?? undefined"
                        class="relative z-10 w-full h-full max-w-full max-h-full object-contain"
                        :style="transformStyle"
                        @load="handleLivePhotoLoaded"
                        @error="handleLivePhotoError"
                    />
                </div>
            </template>

            <!-- 3. IMAGE -->
            <template v-else-if="media.type === 'IMAGE'">
                <div
                    ref="imageContainerRef"
                    class="w-full h-full flex items-center justify-center relative overflow-hidden touch-none"
                    @dragstart.prevent
                >
                    <!-- Ambient Blur Backdrop -->
                    <HeicImage
                        v-if="backdropUrl"
                        :src="backdropUrl"
                        no-spinner
                        class="absolute inset-0 w-full h-full object-cover filter blur-3xl opacity-25 scale-110 pointer-events-none select-none"
                        aria-hidden="true"
                    />
                    <div
                        v-if="!layers.length && !isLoading"
                        class="relative z-10 flex flex-col items-center justify-center gap-2 p-8 text-muted-foreground"
                    >
                        <FileImage class="h-12 w-12 text-muted-foreground/70" aria-hidden="true" />
                        <p class="text-sm font-medium">{{ $t("post_detail.reading.inline_image_unavailable") }}</p>
                    </div>
                    <!-- Image layers, lowest quality first; HeicImage passes other formats straight to <img> -->
                    <HeicImage
                        v-for="(layer, index) in layers"
                        :key="layer.url"
                        :src="layer.url"
                        :mime-type="layer.url === originalUrl ? originalMimeType : undefined"
                        no-spinner
                        :alt="index === 0 ? media.title || $t('post_detail.viewer.preview') : ''"
                        :aria-hidden="index > 0 || undefined"
                        class="absolute inset-0 z-10 w-full h-full object-contain select-none pointer-events-none"
                        :class="index === 0 || layer.loaded ? 'opacity-100' : 'opacity-0'"
                        :style="{
                            ...transformStyle,
                            transition: `opacity ${LAYER_FADE_MS}ms ease-out`,
                        }"
                        @load="handleLayerLoaded(layer, $event)"
                        @transitionend="handleLayerShown(layer, $event)"
                        @error="handleLayerError(layer)"
                        draggable="false"
                    />
                </div>
            </template>

            <!-- 4. AUDIO -->
            <template v-else-if="media.type === 'AUDIO'">
                <div class="flex flex-col items-center justify-center p-8 bg-card border rounded-2xl w-full max-w-md gap-4 shadow-2xl mx-4">
                    <div class="w-16 h-16 rounded-full tone-indigo-500 bg-tone/12 flex items-center justify-center">
                        <Music class="w-8 h-8" />
                    </div>
                    <div class="text-center">
                        <h3 class="max-w-xs truncate text-sm font-semibold text-foreground">
                            {{ media.title || $t("post_detail.viewer.untitled_audio") }}
                        </h3>
                        <p class="mt-0.5 text-xs font-medium text-muted-foreground">
                            {{ $t("post_detail.viewer.audio_asset") }}
                        </p>
                    </div>
                    <audio v-if="contentAssetUrl" :src="contentAssetUrl" controls class="w-full mt-2 accent-primary outline-none" />
                </div>
            </template>

            <!-- 5. PDF -->
            <template v-else-if="media.type === 'PDF'">
                <div class="flex flex-col items-center justify-center p-8 bg-card border rounded-2xl w-full max-w-md gap-4 shadow-2xl mx-4">
                    <div class="w-16 h-16 rounded-full tone-red-500 bg-tone/12 flex items-center justify-center">
                        <FileText class="w-8 h-8" />
                    </div>
                    <div class="text-center">
                        <h3 class="max-w-xs truncate text-sm font-semibold text-foreground">
                            {{ media.title || $t("post_detail.viewer.untitled_pdf") }}
                        </h3>
                        <p class="mt-0.5 text-xs font-medium text-muted-foreground">
                            {{ $t("post_detail.viewer.pdf_document") }}
                        </p>
                    </div>
                    <a
                        v-if="contentAssetUrl"
                        :href="contentAssetUrl"
                        target="_blank"
                        class="px-4 py-2 bg-primary hover:bg-primary/90 transition-colors text-primary-foreground font-medium text-xs rounded-lg shadow-sm"
                    >
                        {{ $t("post_detail.viewer.open_pdf") }}
                    </a>
                </div>
            </template>
        </div>
    </div>
</template>
