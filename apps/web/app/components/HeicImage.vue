<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch, useAttrs } from "vue";
import { isHeic, supportsHeicNatively, decodeHeicToBlobUrl, releaseHeicBlobUrl } from "@/utils/heic-decoder";

const props = defineProps<{
    src: string;
    alt?: string;
    srcset?: string;
    sizes?: string;
    mimeType?: string;
    noSpinner?: boolean;
    /** A quick low-res image (e.g. the cover) to show until `src` is ready, instead of nothing. */
    placeholder?: string;
}>();

const emit = defineEmits<{
    (e: "load", event: Event): void;
    (e: "error", error: unknown): void;
}>();

const attrs = useAttrs();

const TRANSPARENT_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * What the <img> shows. A HEIC outside Safari is decoded to a blob URL first, and until it is ready the previous image
 * stays up, so a source change (a low-res cover upgrading to the original) never blanks the element. Before the first
 * decode the placeholder stands in, or a transparent pixel instead of a broken-image icon. Only the browser can tell
 * whether a HEIC needs decoding, so the server and the hydrating client both start a HEIC on the stand-in.
 */
const displaySrc = ref(isHeic(props.src, props.mimeType) ? props.placeholder || TRANSPARENT_PIXEL : props.src);
/** Whether the <img> shows a stand-in rather than an image of `src`. */
const isStandIn = () =>
    displaySrc.value === TRANSPARENT_PIXEL || (displaySrc.value === props.placeholder && props.placeholder !== props.src);
const isLoading = ref(false);
const error = ref<string | null>(null);
const nativeFailed = ref(false);

let activeController: AbortController | null = null;
let acquiredSrc: string | null = null;

const abortActiveDecode = () => {
    if (!activeController) return;
    activeController.abort();
    activeController = null;
};

const releaseAcquired = () => {
    if (!acquiredSrc) return;
    releaseHeicBlobUrl(acquiredSrc);
    acquiredSrc = null;
};

const performDecode = async (url: string) => {
    abortActiveDecode();
    const controller = new AbortController();
    activeController = controller;

    isLoading.value = true;
    error.value = null;

    try {
        const blobUrl = await decodeHeicToBlobUrl(url, controller.signal);
        // A newer source may have arrived or the component may have unmounted right as the decode resolved.
        if (controller.signal.aborted || url !== props.src) {
            releaseHeicBlobUrl(url);
            return;
        }
        const previousSrc = acquiredSrc;
        acquiredSrc = url;
        displaySrc.value = blobUrl;
        if (previousSrc) {
            releaseHeicBlobUrl(previousSrc);
        }
    } catch (err: unknown) {
        if (controller.signal.aborted || url !== props.src) return;
        console.error("HEIC WASM decode error:", err);
        error.value = err instanceof Error ? err.message : "Decode failed";
        emit("error", err);
    } finally {
        if (activeController === controller) {
            activeController = null;
        }
        if (url === props.src) isLoading.value = false;
    }
};

const show = (src: string, mimeType: string | undefined) => {
    nativeFailed.value = false;
    error.value = null;

    if (isHeic(src, mimeType) && !supportsHeicNatively()) {
        // Non-Safari browsers (Chrome, Edge, Firefox) decode via libheif-js WASM
        performDecode(src);
    } else {
        // Safari decodes HEIC natively; other formats need no decoding
        abortActiveDecode();
        displaySrc.value = src;
        releaseAcquired();
        isLoading.value = false;
    }
};

watch([() => props.src, () => props.mimeType], ([src, mimeType]) => show(src, mimeType));
onMounted(() => {
    if (isHeic(props.src, props.mimeType)) show(props.src, props.mimeType);
});
onBeforeUnmount(() => {
    abortActiveDecode();
    releaseAcquired();
});

const handleImgLoad = (event: Event) => {
    if (isStandIn()) return;
    emit("load", event);
};

const handleImgError = (event: Event) => {
    // If native Safari HEIC rendering fails (e.g. S3 missing image/heic content-type),
    // silently fallback to WASM libheif-js decoding
    if (isHeic(props.src, props.mimeType) && supportsHeicNatively() && !nativeFailed.value && displaySrc.value === props.src) {
        console.warn("Safari native HEIC rendering failed; silently falling back to libheif-js WASM:", props.src);
        nativeFailed.value = true;
        performDecode(props.src);
        return;
    }

    emit("error", event);
};
</script>

<template>
    <div
        v-if="isLoading && !props.noSpinner && displaySrc === TRANSPARENT_PIXEL"
        class="flex items-center justify-center w-full h-full min-h-[100px]"
    >
        <slot name="loading">
            <div class="flex flex-col items-center gap-2 text-muted-foreground">
                <svg class="animate-spin h-5 w-5" fill="none" viewBox="0 0 24 24">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                    <path
                        class="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                    ></path>
                </svg>
                <span class="text-xs">Decoding HEIC...</span>
            </div>
        </slot>
    </div>
    <div
        v-else-if="error && !props.noSpinner"
        class="flex flex-col items-center justify-center w-full h-full min-h-[100px] bg-red-500/10 text-red-500 p-4 border border-red-500/20 rounded-lg"
    >
        <slot name="error" :message="error">
            <span class="text-xs font-medium">{{ error }}</span>
        </slot>
    </div>
    <img
        v-else
        v-bind="attrs"
        :src="displaySrc"
        :alt="props.alt"
        :srcset="displaySrc === props.src ? props.srcset : undefined"
        :sizes="displaySrc === props.src ? props.sizes : undefined"
        @load="handleImgLoad"
        @error="handleImgError"
    />
</template>
