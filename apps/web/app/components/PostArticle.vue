<script setup lang="ts">
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { Play, User } from "@lucide/vue";
import { MediaType, type InlineImage, type MediaPreviews, type PostContextNode, type PostFormat } from "@/types/post";
import { formatMediaDuration, previewSrcset, previewThumbnailUrl } from "@/utils/media";
import type { InlineImageLightboxItem } from "@/utils/markdown";
import PostBody from "./PostBody.vue";
import PostQuoteCard from "./PostQuoteCard.vue";

/**
 * One post as it reads: author row, body, inline media and the posts it quotes. It knows nothing of the conversation
 * or the page around it; the reading layout stacks several, and each decides only how loud it is (`muted`) and where
 * it opens (`to`). Media open through `open-media`, so the caller shows them in the lightbox.
 */
const props = withDefaults(
    defineProps<{
        post: {
            id: string;
            source: string;
            author_name?: string | null;
            author_avatar_url?: string | null;
            published_time?: string | null;
            create_time?: string | null;
            title?: string | null;
            excerpt?: string | null;
            description?: string | null;
            format?: PostFormat | null;
            inline_images?: Record<string, InlineImage> | null;
        };
        /** The post's media in order; the first four show. */
        media?: { id: string; type: string; previews: MediaPreviews; duration?: number | null }[];
        /** How many media the post has, when more than `media` lists. */
        mediaTotal?: number;
        quotes?: PostContextNode[];
        /** A context post: quieter, so the post the page is about stands out. */
        muted?: boolean;
        /** Where the post opens on its own. The whole post is then a link; its media and quotes keep their own targets. */
        to?: RouteLocationRaw;
        /** Cut the body to a few lines, for a post listed only to be opened. */
        clamp?: boolean | 3 | 4;
        /** Omit the author row when the caller renders a title header above the body (e.g. a question). */
        hideHeader?: boolean;
        /** Do not fall back to `post.title` when description and excerpt are both empty. */
        hideTitleFallback?: boolean;
    }>(),
    {
        media: () => [],
        mediaTotal: undefined,
        quotes: () => [],
        muted: false,
        to: undefined,
        clamp: false,
        hideHeader: false,
        hideTitleFallback: false,
    },
);
const emit = defineEmits<{
    "open-media": [mediaId: string];
    "open-inline-image": [eid: string, items: InlineImageLightboxItem[]];
}>();

const MAX_TILES = 4;
const tiles = computed(() => props.media.slice(0, MAX_TILES));
const hidden = computed(() => Math.max(0, (props.mediaTotal ?? props.media.length) - tiles.value.length));
const body = computed(() => props.post.description || props.post.excerpt || (props.hideTitleFallback ? "" : props.post.title || ""));
const bodyFormat = computed<PostFormat>(() => (props.post.description ? (props.post.format ?? "TEXT") : "TEXT"));
const time = computed(() => props.post.published_time ?? props.post.create_time ?? null);
const isTimed = (type: string) => type === MediaType.VIDEO || type === MediaType.AUDIO;

/** Tile shapes by count: one wide, two side by side, three with a tall first, four in a square. */
const tileClass = (index: number) => {
    const count = tiles.value.length;
    if (count === 1) return "aspect-video";
    if (count === 3 && index === 0) return "row-span-2 h-full";
    return count === 2 ? "aspect-square" : "aspect-video";
};
</script>

<template>
    <article :class="hideHeader ? 'relative space-y-3' : 'relative grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3'">
        <template v-if="!hideHeader">
            <img
                v-if="post.author_avatar_url"
                :src="post.author_avatar_url"
                alt=""
                class="size-8 rounded-full border object-cover"
                loading="lazy"
            />
            <span
                v-else
                class="flex size-8 items-center justify-center rounded-full border bg-muted text-muted-foreground"
                aria-hidden="true"
            >
                <User class="size-4" />
            </span>

            <header class="flex min-w-0 items-baseline gap-x-2 self-center text-sm">
                <span class="truncate font-semibold" :class="muted ? 'text-muted-foreground' : 'text-foreground'">
                    {{ post.author_name || $t("post_detail.reading.unknown_author") }}
                </span>
                <span class="shrink-0 text-xs text-muted-foreground">{{ $t(`platforms.${post.source}`) }}</span>
                <!-- The time names the post; on a post that opens elsewhere it is the link, stretched over the whole post. -->
                <NuxtLink
                    v-if="to"
                    :to="to"
                    class="shrink-0 text-xs text-muted-foreground outline-none after:absolute after:inset-0 after:rounded-lg hover:text-foreground hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
                    :aria-label="
                        $t('post_detail.reading.open_post', { author: post.author_name || $t('post_detail.reading.unknown_author') })
                    "
                >
                    <LocalTime v-if="time" :value="time" :options="{ dateStyle: 'medium', timeStyle: 'short' }" />
                    <span v-else>{{ $t("post_detail.reading.open") }}</span>
                </NuxtLink>
                <LocalTime
                    v-else-if="time"
                    class="shrink-0 text-xs text-muted-foreground"
                    :value="time"
                    :options="{ dateStyle: 'medium', timeStyle: 'short' }"
                />
            </header>
        </template>

        <div :class="hideHeader ? 'min-w-0 space-y-3' : 'col-start-2 min-w-0 space-y-3 pt-1'">
            <PostBody
                v-if="body"
                :description="body"
                :format="bodyFormat"
                :inline-images="post.inline_images"
                :muted="muted"
                :clamp="clamp"
                @open-inline-image="(eid, items) => emit('open-inline-image', eid, items)"
            />

            <slot name="after-body" />

            <div
                v-if="tiles.length"
                class="grid gap-1 overflow-hidden rounded-lg border"
                :class="[tiles.length > 1 ? 'grid-cols-2' : 'grid-cols-1', muted ? 'max-w-md' : '']"
            >
                <button
                    v-for="(item, index) in tiles"
                    :key="item.id"
                    type="button"
                    class="group/tile relative z-10 block min-h-0 overflow-hidden bg-muted outline-none cursor-pointer focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
                    :class="tileClass(index)"
                    :aria-label="$t('post_detail.media_item', { number: index + 1 })"
                    @click="emit('open-media', item.id)"
                >
                    <img
                        v-if="previewThumbnailUrl(item.previews)"
                        :src="previewThumbnailUrl(item.previews)!"
                        :srcset="previewSrcset(item.previews) ?? undefined"
                        sizes="(max-width: 768px) 100vw, 48rem"
                        alt=""
                        class="size-full object-cover transition-opacity group-hover/tile:opacity-90"
                        loading="lazy"
                    />
                    <span
                        v-if="item.type === MediaType.VIDEO"
                        class="absolute top-1/2 left-1/2 flex size-10 -translate-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm"
                        aria-hidden="true"
                    >
                        <Play class="size-4 translate-x-px fill-current" />
                    </span>
                    <span
                        v-if="isTimed(item.type) && formatMediaDuration(item.duration)"
                        class="absolute bottom-1.5 left-1.5 inline-flex h-5 items-center rounded-full bg-black/60 px-1.5 text-xs font-semibold tabular-nums text-white"
                    >
                        {{ formatMediaDuration(item.duration) }}
                    </span>
                    <span
                        v-if="hidden > 0 && index === tiles.length - 1"
                        class="absolute inset-0 flex items-center justify-center bg-black/55 text-lg font-semibold tabular-nums text-white"
                    >
                        +{{ hidden }}
                    </span>
                </button>
            </div>

            <div v-if="quotes.length" class="space-y-2">
                <PostQuoteCard v-for="node in quotes" :key="`${node.source}:${node.eid}`" :node="node" />
            </div>
        </div>
    </article>
</template>
