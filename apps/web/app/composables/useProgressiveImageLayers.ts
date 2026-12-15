import { ref, toValue, watch, type MaybeRefOrGetter } from "vue";

export interface ImageLayer {
    url: string;
    loaded: boolean;
}

export const LAYER_FADE_MS = 350;

/**
 * Progressive image layers: a base layer paints at once and higher-quality sources fade in above it.
 *
 * Each layer keeps one URL for its whole life, keyed by it, so the element showing an image never changes source and
 * never decodes it again. Once a layer has faded in, the layers under it are dropped on `transitionend`.
 */
export function useProgressiveImageLayers(options: {
    itemKey: MaybeRefOrGetter<string | null | undefined>;
    baseUrl: MaybeRefOrGetter<string>;
    targetUrl: MaybeRefOrGetter<string>;
    preview?: MaybeRefOrGetter<boolean>;
    onLayerLoaded?: (layer: ImageLayer, index: number, image: HTMLImageElement, isTopLayer: boolean) => void;
    onLayerError?: (layer: ImageLayer) => void;
}) {
    const layers = ref<ImageLayer[]>([]);

    watch(
        () => [toValue(options.itemKey), toValue(options.baseUrl), toValue(options.targetUrl), Boolean(toValue(options.preview))] as const,
        ([newKey, baseUrl, targetUrl, isPreview], oldValues) => {
            const oldKey = oldValues?.[0];
            if (!newKey || !baseUrl) {
                layers.value = [];
                return;
            }

            if (newKey !== oldKey || !layers.value.length) {
                layers.value = [{ url: baseUrl, loaded: false }];
                if (targetUrl && targetUrl !== baseUrl && !isPreview) {
                    layers.value.push({ url: targetUrl, loaded: false });
                }
            } else if (!isPreview && targetUrl && !layers.value.some((layer) => layer.url === targetUrl)) {
                const shown = Math.max(
                    0,
                    layers.value.findLastIndex((layer) => layer.loaded),
                );
                layers.value = [...layers.value.slice(0, shown + 1), { url: targetUrl, loaded: false }];
            }
        },
        { immediate: true },
    );

    const handleLayerLoaded = async (layer: ImageLayer, event: Event) => {
        const image = event.target;
        if (!(image instanceof HTMLImageElement)) return;
        // Fade in only once the bitmap is ready, so the fade never starts on an undecoded image.
        await image.decode().catch(() => {});
        const index = layers.value.indexOf(layer);
        if (index < 0) return;
        layer.loaded = true;
        options.onLayerLoaded?.(layer, index, image, index === layers.value.length - 1);
    };

    const handleLayerShown = (layer: ImageLayer, event: TransitionEvent) => {
        if (event.propertyName !== "opacity" || !layer.loaded) return;
        const index = layers.value.indexOf(layer);
        if (index > 0) layers.value = layers.value.slice(index);
    };

    const handleLayerError = (layer: ImageLayer) => {
        const index = layers.value.indexOf(layer);
        if (index > 0) layers.value = layers.value.filter((item) => item !== layer);
        options.onLayerError?.(layer);
    };

    return {
        layers,
        handleLayerLoaded,
        handleLayerShown,
        handleLayerError,
    };
}
