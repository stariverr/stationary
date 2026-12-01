import { ref, watch, type Ref } from "vue";
import { refDebounced } from "@vueuse/core";

/**
 * Buffers text input locally with `refDebounced` before writing back to a URL-backed ref,
 * and stays in sync when the URL changes from outside (browser history, clear, reset).
 */
export function useDebouncedSearch(target: Ref<string>, delay = 500) {
    const input = ref(target.value);
    const debounced = refDebounced(input, delay);

    watch(target, (value) => {
        if (input.value !== value) {
            input.value = value;
        }
    });

    watch(debounced, (value) => {
        if (value !== target.value) {
            target.value = value;
        }
    });

    const clear = () => {
        input.value = "";
        target.value = "";
    };

    return { input, clear };
}
