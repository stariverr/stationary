<script setup lang="ts">
import { computed, ref } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { Loader2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePostDetailQuery } from "@/queries/posts";
import type { ApiPostListItem } from "@/types/post";
import type { InlineImageLightboxItem } from "@/utils/markdown";
import PostArticle from "./PostArticle.vue";

/**
 * A saved answer card below a question (DESIGN.md "Post detail"). Shows the summary's excerpt clamped at first
 * and fetches `GET /api/internal/post/detail/:id` on demand when the reader chooses "Show more" to render the full body
 * in place with `PostBody`. Clicking the card still opens the answer on its own.
 */
const props = defineProps<{
    answer: ApiPostListItem;
    to: RouteLocationRaw;
}>();

const emit = defineEmits<{
    "open-media": [mediaId: string];
    "open-inline-image": [eid: string, items: InlineImageLightboxItem[]];
}>();

const isExpanded = ref(false);
const detailQuery = usePostDetailQuery(() => (isExpanded.value ? props.answer.id : null));
const expandedPost = computed(() => detailQuery.data.value ?? null);
const isShowingFull = computed(() => isExpanded.value && expandedPost.value !== null);
const shownPost = computed(() => (isShowingFull.value && expandedPost.value ? expandedPost.value : props.answer));
</script>

<template>
    <PostArticle
        :post="shownPost"
        :media="answer.media"
        :to="to"
        :clamp="!isShowingFull"
        hide-title-fallback
        @open-media="(mediaId) => emit('open-media', mediaId)"
        @open-inline-image="(eid, items) => emit('open-inline-image', eid, items)"
    >
        <template #after-body>
            <div v-if="isExpanded && detailQuery.isError.value && !expandedPost" class="relative z-10 flex items-center gap-2 text-xs">
                <span class="text-destructive">{{ $t("post_detail.reading.answer_load_error") }}</span>
                <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click.stop="detailQuery.refetch()">
                    {{ $t("common.load_error.try_again") }}
                </Button>
            </div>
            <div v-else class="relative z-10">
                <Button
                    v-if="!isShowingFull"
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="-ml-2 h-7 cursor-pointer px-2 text-xs text-muted-foreground hover:text-foreground"
                    :disabled="isExpanded && detailQuery.isLoading.value"
                    @click.stop="isExpanded = true"
                >
                    <Loader2 v-if="isExpanded && detailQuery.isLoading.value" class="size-3.5 animate-spin" aria-hidden="true" />
                    {{
                        isExpanded && detailQuery.isLoading.value
                            ? $t("post_detail.reading.loading_answer")
                            : $t("post_detail.reading.show_more")
                    }}
                </Button>
                <Button
                    v-else
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="-ml-2 h-7 cursor-pointer px-2 text-xs text-muted-foreground hover:text-foreground"
                    @click.stop="isExpanded = false"
                >
                    {{ $t("post_detail.reading.show_less") }}
                </Button>
            </div>
        </template>
    </PostArticle>
</template>
