import { onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from "vue";

const DEFAULT_LOADING_DELAY_MS = 150;

/**
 * Delays flipping a loading flag to true so fast responses (<150ms) render without a spinner or skeleton flash.
 */
export function useDelayedLoading(loading: MaybeRefOrGetter<boolean>, delayMs = DEFAULT_LOADING_DELAY_MS): Ref<boolean> {
    const visible = ref(false);
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
    };

    watch(
        () => toValue(loading),
        (isLoading) => {
            clearTimer();
            if (!isLoading) {
                visible.value = false;
                return;
            }
            if (import.meta.server) return;
            timer = setTimeout(() => {
                visible.value = true;
                timer = null;
            }, delayMs);
        },
        { immediate: true },
    );

    onScopeDispose(clearTimer);

    return visible;
}
