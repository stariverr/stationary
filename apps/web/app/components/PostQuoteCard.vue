<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink, User } from "@lucide/vue";
import type { PostContextNode } from "@/types/post";
import { previewThumbnailUrl } from "@/utils/media";

/**
 * A post another post quotes, as a card inside it. A saved post opens on its own; one known only by its reference
 * opens on its platform.
 */
const props = defineProps<{ node: PostContextNode }>();
const route = useRoute();

const quoted = computed(() => props.node.post);
const coverUrl = computed(() => previewThumbnailUrl(quoted.value?.media[0]?.previews));
const cardClass =
    "relative z-10 flex min-w-0 gap-3 rounded-lg border p-3 text-sm transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
</script>

<template>
    <NuxtLink v-if="quoted" :to="{ path: `/posts/${quoted.id}`, query: route.query }" :class="[cardClass, 'bg-card hover:bg-accent']">
        <div class="min-w-0 flex-1 space-y-1">
            <div class="flex min-w-0 items-center gap-2 text-xs">
                <img
                    v-if="quoted.author_avatar_url"
                    :src="quoted.author_avatar_url"
                    alt=""
                    class="size-5 shrink-0 rounded-full object-cover"
                />
                <span
                    v-else
                    class="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
                    aria-hidden="true"
                >
                    <User class="size-3" />
                </span>
                <span class="truncate font-medium text-foreground">{{ quoted.author_name }}</span>
                <LocalTime
                    v-if="quoted.published_time ?? quoted.create_time"
                    class="shrink-0 text-muted-foreground"
                    :value="quoted.published_time ?? quoted.create_time"
                    :options="{ dateStyle: 'medium' }"
                />
            </div>
            <p class="line-clamp-4 whitespace-pre-line break-words text-foreground/90">
                {{ quoted.description || quoted.title || $t("post_detail.untitled_post") }}
            </p>
        </div>
        <img v-if="coverUrl" :src="coverUrl" alt="" class="size-16 shrink-0 rounded-md object-cover" loading="lazy" />
    </NuxtLink>
    <component
        :is="node.url ? 'a' : 'div'"
        v-else
        :href="node.url ?? undefined"
        :target="node.url ? '_blank' : undefined"
        :rel="node.url ? 'noopener noreferrer' : undefined"
        :class="[
            cardClass,
            'items-center border-dashed text-xs text-muted-foreground',
            node.url ? 'hover:bg-accent hover:text-foreground' : '',
        ]"
    >
        <span class="truncate">{{ $t("post_detail.context.not_saved", { platform: $t(`platforms.${node.source}`) }) }}</span>
        <ExternalLink v-if="node.url" class="ml-auto size-3.5 shrink-0" />
    </component>
</template>
