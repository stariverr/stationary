<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import type { SeedMedia } from "@/queries/posts";
import type { MediaDetail, Post, PostContext, PostContextPost } from "@/types/post";
import { conversationOf, conversationRowKey } from "@/utils/post-context";
import PostArticle from "./PostArticle.vue";
import NotesPanel from "./note/NotesPanel.vue";

/**
 * The reading layout's column (DESIGN.md "Post detail"): the conversation above the opened post in a muted style,
 * joined by a rail, with a dashed stretch where replies are missing; the opened post as a card; its author's thread
 * continuing on the rail below; then its notes. Every post in it opens on its own.
 */
const props = defineProps<{
    post: Post;
    media: MediaDetail[];
    mediaTotal: number;
    context: PostContext | undefined;
    isContextError: boolean;
}>();
const emit = defineEmits<{
    "open-media": [postId: string, mediaId: string, previewMedia?: SeedMedia[]];
    "retry-context": [];
}>();
const route = useRoute();

const conversation = computed(() => conversationOf(props.context));
const thread = computed(() => props.context?.thread ?? []);
const quotes = computed(() => props.context?.quotes ?? []);
const postLink = (postId: string) => ({ path: `/posts/${postId}`, query: route.query });
const openContextMedia = (post: PostContextPost, mediaId: string) => emit("open-media", post.id, mediaId, post.media);

/*
 * The rail runs through the avatars' centre (left-8 = the row's 1rem padding plus half the 2rem avatar). Each row
 * draws the stretch above its avatar and the stretch below it, so consecutive rows join into one line and the line
 * stops short of each avatar.
 */
const railAbove = "pointer-events-none absolute top-0 left-8 h-2 w-px -translate-x-1/2 bg-border";
const railBelow = "pointer-events-none absolute top-12 bottom-0 left-8 w-px -translate-x-1/2 bg-border";
</script>

<template>
    <div class="mx-auto w-full max-w-3xl px-2 py-4 md:px-6 md:py-8">
        <div
            v-if="isContextError"
            class="mx-4 mb-4 flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 text-xs"
            role="alert"
        >
            <span class="text-muted-foreground">{{ $t("post_detail.context.load_error") }}</span>
            <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="emit('retry-context')">
                {{ $t("common.load_error.try_again") }}
            </Button>
        </div>

        <ol v-if="conversation.length" :aria-label="$t('post_detail.context.conversation')">
            <li v-for="(row, index) in conversation" :key="conversationRowKey(row)" class="relative px-4 py-3">
                <span v-if="index > 0" :class="railAbove" aria-hidden="true" />
                <template v-if="row.kind === 'gap'">
                    <!-- The missing replies: a dashed stretch of the rail, linking to them on the platform when known. -->
                    <span
                        class="pointer-events-none absolute inset-y-0 left-8 w-0 border-l border-dashed border-muted-foreground/50"
                        aria-hidden="true"
                    />
                    <component
                        :is="row.url ? 'a' : 'span'"
                        :href="row.url ?? undefined"
                        :target="row.url ? '_blank' : undefined"
                        :rel="row.url ? 'noopener noreferrer' : undefined"
                        class="ml-9 inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                        :class="row.url ? 'hover:bg-accent hover:text-foreground' : ''"
                    >
                        {{ $t("post_detail.context.gap") }}
                        <ExternalLink v-if="row.url" class="size-3.5 shrink-0" aria-hidden="true" />
                    </component>
                </template>
                <template v-else>
                    <span :class="railBelow" aria-hidden="true" />
                    <PostArticle
                        v-if="row.node.post"
                        :post="row.node.post"
                        :media="row.node.post.media"
                        :to="postLink(row.node.post.id)"
                        muted
                        @open-media="(mediaId) => openContextMedia(row.node.post!, mediaId)"
                    />
                    <!-- A root known only by the reference: a placeholder on the rail, opening on the platform. -->
                    <div v-else class="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-3">
                        <span class="size-8 rounded-full border border-dashed border-muted-foreground/50" aria-hidden="true" />
                        <component
                            :is="row.node.url ? 'a' : 'span'"
                            :href="row.node.url ?? undefined"
                            :target="row.node.url ? '_blank' : undefined"
                            :rel="row.node.url ? 'noopener noreferrer' : undefined"
                            class="inline-flex min-h-8 w-fit items-center gap-1.5 rounded-md px-2 -ml-2 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            :class="row.node.url ? 'hover:bg-accent hover:text-foreground' : ''"
                        >
                            {{ $t("post_detail.context.not_saved", { platform: $t(`platforms.${row.node.source}`) }) }}
                            <ExternalLink v-if="row.node.url" class="size-3.5 shrink-0" aria-hidden="true" />
                        </component>
                    </div>
                </template>
            </li>
        </ol>

        <!-- The opened post. Its avatar lines up with the rail: 1px of border plus 15px of padding. -->
        <div class="rounded-lg border bg-card px-[15px] py-4 shadow-xs">
            <PostArticle
                :post="{ ...post, author_name: post.author }"
                :media="media"
                :media-total="mediaTotal"
                :quotes="quotes"
                @open-media="(mediaId) => emit('open-media', post.id, mediaId)"
            />
        </div>

        <ol v-if="thread.length" :aria-label="$t('post_detail.reading.thread')">
            <li v-for="(item, index) in thread" :key="item.id" class="relative px-4 py-3">
                <span :class="railAbove" aria-hidden="true" />
                <span v-if="index < thread.length - 1" :class="railBelow" aria-hidden="true" />
                <PostArticle
                    :post="item"
                    :media="item.media"
                    :to="postLink(item.id)"
                    @open-media="(mediaId) => openContextMedia(item, mediaId)"
                />
            </li>
        </ol>

        <NotesPanel :target="{ type: 'post', id: post.id }" class="mx-4 mt-6 border-t pt-6" />
    </div>
</template>
