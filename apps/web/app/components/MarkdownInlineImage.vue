<script setup lang="ts">
import { computed, inject } from "vue";
import { Image as ImageIcon, ImageOff, Loader2 } from "@lucide/vue";
import type { InlineImage } from "@/types/post";
import { INLINE_IMAGE_CONTEXT_KEY } from "@/utils/markdown";

const props = withDefaults(
    defineProps<{
        eid: string;
        alt?: string;
        inlineImages?: Record<string, InlineImage> | null;
    }>(),
    {
        alt: "",
        inlineImages: undefined,
    },
);

const emit = defineEmits<{ open: [eid: string] }>();
const { t } = useI18n();
const context = inject(INLINE_IMAGE_CONTEXT_KEY, null);

const entry = computed<InlineImage | null>(() => {
    const map = props.inlineImages ?? context?.inlineImages.value;
    return map?.[props.eid] ?? null;
});

const preview = computed(() => entry.value?.preview ?? null);

/**
 * Reserves exact layout space from the preview dimensions (or probed original dimensions while the preview renders)
 * so the reading column never jumps when images finish loading.
 */
const dimensions = computed(() => {
    if (preview.value) return { width: preview.value.width, height: preview.value.height };
    if (entry.value?.width && entry.value?.height) return { width: entry.value.width, height: entry.value.height };
    return null;
});

const frameStyle = computed(() => {
    const dims = dimensions.value;
    if (!dims) return undefined;
    return {
        maxWidth: `${dims.width}px`,
        aspectRatio: `${dims.width} / ${dims.height}`,
    };
});

const placeholderLabel = computed(() => {
    const status = entry.value?.status;
    if (!entry.value) return t("post_detail.reading.inline_image_missing");
    if (status === "PENDING" || status === "IN_PROGRESS") return t("post_detail.reading.inline_image_loading");
    if (status === "FAILED") return t("post_detail.reading.inline_image_failed");
    return t("post_detail.reading.inline_image_preview_missing");
});

const handleOpen = () => {
    if (!entry.value) return;
    context?.open(props.eid);
    emit("open", props.eid);
};
</script>

<template>
    <span class="my-3 block w-full">
        <button
            v-if="preview"
            type="button"
            class="relative z-10 block w-full overflow-hidden rounded-lg border bg-muted text-left cursor-pointer outline-none transition-opacity hover:opacity-95 focus-visible:ring-3 focus-visible:ring-ring/50"
            :style="frameStyle"
            :aria-label="alt || $t('post_detail.reading.open_inline_image')"
            @click.stop="handleOpen"
        >
            <img
                :src="preview.url"
                :alt="alt"
                :width="preview.width"
                :height="preview.height"
                loading="lazy"
                class="block size-full object-contain"
            />
        </button>

        <button
            v-else-if="entry"
            type="button"
            class="relative z-10 flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-muted/40 px-4 py-6 text-center text-xs text-muted-foreground cursor-pointer transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            :class="dimensions ? '' : 'min-h-36'"
            :style="frameStyle"
            :aria-label="alt || placeholderLabel"
            @click.stop="handleOpen"
        >
            <Loader2
                v-if="entry.status === 'PENDING' || entry.status === 'IN_PROGRESS'"
                class="size-5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
            />
            <ImageOff v-else-if="entry.status === 'FAILED'" class="size-5 text-destructive" aria-hidden="true" />
            <ImageIcon v-else class="size-5" aria-hidden="true" />
            <span class="font-medium">{{ placeholderLabel }}</span>
            <span v-if="entry.status === 'COMPLETED'" class="text-[11px] underline underline-offset-2">{{
                $t("post_detail.viewer.view_original")
            }}</span>
        </button>

        <span
            v-else
            class="flex min-h-36 w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-muted/40 px-4 py-6 text-center text-xs text-muted-foreground"
        >
            <ImageOff class="size-5 opacity-70" aria-hidden="true" />
            <span>{{ placeholderLabel }}</span>
        </span>

        <span v-if="alt" class="mt-1.5 block text-center text-xs text-muted-foreground">{{ alt }}</span>
    </span>
</template>
