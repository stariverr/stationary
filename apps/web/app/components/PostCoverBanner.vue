<script setup lang="ts">
import { computed } from "vue";
import { Image as ImageIcon, ImageOff, Loader2 } from "@lucide/vue";
import type { PostCover } from "@/types/post";
import { previewSrcset } from "@/utils/media";

/**
 * A post's own cover banner at the top of the reading column (docs/content_model.zh-Hans.md "3.7 Post 封面").
 * Renders the largest available preview while reserving its aspect ratio so nothing jumps; clicking opens
 * the lightbox, which fetches the original on demand from `/post/:id/cover/original-url`.
 */
const props = defineProps<{
    cover: PostCover;
    alt?: string | null;
}>();

const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();

const preview = computed(() => props.cover.previews.large ?? props.cover.previews.medium ?? props.cover.previews.small ?? null);
const srcset = computed(() => previewSrcset(props.cover.previews) ?? undefined);

const dimensions = computed(() => {
    if (preview.value) return { width: preview.value.width, height: preview.value.height };
    if (props.cover.width && props.cover.height) return { width: props.cover.width, height: props.cover.height };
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
    if (props.cover.status === "PENDING" || props.cover.status === "IN_PROGRESS") {
        return t("post_detail.reading.inline_image_loading");
    }
    if (props.cover.status === "FAILED") {
        return t("post_detail.reading.inline_image_failed");
    }
    return t("post_detail.reading.inline_image_preview_missing");
});
</script>

<template>
    <button
        v-if="preview"
        type="button"
        class="relative z-10 block w-full overflow-hidden rounded-lg border bg-muted text-left cursor-pointer outline-none transition-opacity hover:opacity-95 focus-visible:ring-3 focus-visible:ring-ring/50"
        :style="frameStyle"
        :aria-label="$t('post_detail.reading.open_cover')"
        @click.stop="emit('open')"
    >
        <img
            :src="preview.url"
            :srcset="srcset"
            sizes="(max-width: 768px) 100vw, 48rem"
            :alt="alt || ''"
            :width="preview.width"
            :height="preview.height"
            loading="lazy"
            class="block size-full object-cover"
        />
    </button>

    <button
        v-else
        type="button"
        class="relative z-10 flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed bg-muted/40 px-4 py-6 text-center text-xs text-muted-foreground cursor-pointer transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        :class="dimensions ? '' : 'min-h-40'"
        :style="frameStyle"
        :aria-label="alt || placeholderLabel"
        @click.stop="emit('open')"
    >
        <Loader2
            v-if="cover.status === 'PENDING' || cover.status === 'IN_PROGRESS'"
            class="size-5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
        />
        <ImageOff v-else-if="cover.status === 'FAILED'" class="size-5 text-destructive" aria-hidden="true" />
        <ImageIcon v-else class="size-5" aria-hidden="true" />
        <span class="font-medium">{{ placeholderLabel }}</span>
        <span v-if="cover.status === 'COMPLETED'" class="text-[11px] underline underline-offset-2">{{
            $t("post_detail.viewer.view_original")
        }}</span>
    </button>
</template>
