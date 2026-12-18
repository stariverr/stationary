<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePostConversationQuery, usePostConversationRepliesQuery, type SeedMedia } from "@/queries/posts";
import type { ApiPostListItem, ConversationPost, MediaDetail, Post, PostContext } from "@/types/post";
import { conversationOf, conversationRowKey, conversationTree } from "@/utils/post-context";
import type { InlineImageLightboxItem } from "@/utils/markdown";
import PostArticle from "./PostArticle.vue";
import PostConversationNode from "./PostConversationNode.vue";
import NotesPanel from "./note/NotesPanel.vue";

/**
 * The reading layout's column (DESIGN.md "Post detail"). A root with replies saved below it shows the whole
 * conversation: the root as a card, then every branch. A reply stays on its own path: the conversation above it in a
 * muted style, joined by a rail, with a dashed stretch where replies are missing; the opened post as a card; its
 * author's thread continuing on the rail below; then its notes, and the other saved replies in its conversation as
 * cards without a rail. Every post in it opens on its own.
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
    "open-inline-image": [postId: string, eid: string, items: InlineImageLightboxItem[]];
    "retry-context": [];
}>();
const route = useRoute();

const conversation = computed(() => conversationOf(props.context));
const thread = computed(() => props.context?.thread ?? []);
const quotes = computed(() => props.context?.quotes ?? []);
const postLink = (postId: string) => ({ path: `/posts/${postId}`, query: route.query });
const openContextMedia = (post: ApiPostListItem, mediaId: string) => emit("open-media", post.id, mediaId, post.media);

/* The tree comes back empty for any post but a root with replies; until it is known, the post shows on its own. */
const treeQuery = usePostConversationQuery(() => props.post.id);
const tree = computed(() => conversationTree(treeQuery.data.value?.pages) ?? []);
const branchesLeft = computed(() => (treeQuery.data.value?.pages[0]?.total ?? 0) - tree.value.length);
const isTree = computed(() => tree.value.length > 0);
const opened = computed(() => ({ post: props.post, media: props.media, mediaTotal: props.mediaTotal, quotes: quotes.value }));
const openTreeMedia = (post: ConversationPost | null, mediaId: string) =>
    post ? emit("open-media", post.id, mediaId, post.media) : emit("open-media", props.post.id, mediaId);
const isError = computed(() => props.isContextError || treeQuery.isError.value);
const retry = () => {
    if (props.isContextError) emit("retry-context");
    if (treeQuery.isError.value) void treeQuery.refetch();
};

/* The other replies are for a reply's path; a root's tree already holds every one. */
const repliesQuery = usePostConversationRepliesQuery(
    () => props.post.id,
    () => treeQuery.isSuccess.value && !isTree.value,
);
const replies = computed(() => repliesQuery.data.value?.pages.flatMap((page) => page.list) ?? []);
const repliesLeft = computed(() => (repliesQuery.data.value?.pages[0]?.total ?? 0) - replies.value.length);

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
            v-if="isError"
            class="mx-4 mb-4 flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 text-xs"
            role="alert"
        >
            <span class="text-muted-foreground">{{ $t("post_detail.context.load_error") }}</span>
            <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="retry">
                {{ $t("common.load_error.try_again") }}
            </Button>
        </div>

        <section v-if="isTree" :aria-label="$t('post_detail.context.conversation')">
            <PostConversationNode
                :node="{ kind: 'opened', children: tree }"
                :depth="0"
                :rail-above="false"
                :opened="opened"
                @open-media="openTreeMedia"
                @open-inline-image="(postId, eid, items) => emit('open-inline-image', postId, eid, items)"
            />
            <Button
                v-if="treeQuery.hasNextPage.value"
                type="button"
                variant="outline"
                size="sm"
                class="mt-3 w-full cursor-pointer"
                :disabled="treeQuery.isFetchingNextPage.value"
                @click="treeQuery.fetchNextPage()"
            >
                {{ $t("post_detail.context.more_branches", { count: branchesLeft }, branchesLeft) }}
            </Button>
        </section>

        <template v-else>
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
                            @open-inline-image="(eid, items) => emit('open-inline-image', row.node.post!.id, eid, items)"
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
                    @open-inline-image="(eid, items) => emit('open-inline-image', post.id, eid, items)"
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
                        @open-inline-image="(eid, items) => emit('open-inline-image', item.id, eid, items)"
                    />
                </li>
            </ol>
        </template>

        <NotesPanel :target="{ type: 'post', id: post.id }" class="mx-4 mt-6 border-t pt-6" />

        <!-- Other saved replies in the conversation: not part of the chain, so no rail; each opens on its own. -->
        <section v-if="replies.length" class="mt-8 space-y-3 border-t pt-6" aria-labelledby="conversation-replies-heading">
            <h2 id="conversation-replies-heading" class="mx-4 text-xs font-medium text-muted-foreground">
                {{ $t("post_detail.context.replies") }}
            </h2>
            <ol class="space-y-3">
                <li v-for="item in replies" :key="item.id" class="rounded-lg border bg-card px-[15px] py-4 shadow-xs">
                    <PostArticle
                        :post="item"
                        :media="item.media"
                        :to="postLink(item.id)"
                        clamp
                        @open-media="(mediaId) => openContextMedia(item, mediaId)"
                        @open-inline-image="(eid, items) => emit('open-inline-image', item.id, eid, items)"
                    />
                </li>
            </ol>
            <Button
                v-if="repliesQuery.hasNextPage.value"
                type="button"
                variant="outline"
                size="sm"
                class="w-full cursor-pointer"
                :disabled="repliesQuery.isFetchingNextPage.value"
                @click="repliesQuery.fetchNextPage()"
            >
                {{ $t("post_detail.context.replies_more", { count: repliesLeft }) }}
            </Button>
        </section>
    </div>
</template>
