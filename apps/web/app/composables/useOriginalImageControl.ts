import { computed, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import { useLayoutStore } from "@/stores/layout";
import { formatBytes } from "@/utils/media";
import type { ImageOriginalState } from "@/utils/image-display";

/**
 * Coordinates the "View original" button state and per-item original request across stage and lightbox viewers.
 */
export function useOriginalImageControl(
    mediaId: MaybeRefOrGetter<string | null | undefined>,
    originalSize: MaybeRefOrGetter<number | null | undefined>,
) {
    const layoutStore = useLayoutStore();
    const originalRequested = ref(false);
    const originalState = ref<ImageOriginalState>("none");

    watch(
        () => toValue(mediaId),
        () => {
            originalRequested.value = false;
            originalState.value = "none";
        },
    );

    const requestOriginal = () => {
        originalRequested.value = true;
    };

    const handleOriginalStateChange = (state: ImageOriginalState) => {
        originalState.value = state;
    };

    const showOriginalButton = computed(
        () => layoutStore.imageDisplayMode !== "original" && (originalState.value === "preview" || originalState.value === "loading"),
    );

    const isOriginalLoading = computed(() => originalState.value === "loading");
    const formattedOriginalSize = computed(() => {
        const size = toValue(originalSize);
        return size && size > 0 ? formatBytes(size, 1) : null;
    });

    return {
        originalRequested,
        originalState,
        showOriginalButton,
        isOriginalLoading,
        formattedOriginalSize,
        requestOriginal,
        handleOriginalStateChange,
    };
}
