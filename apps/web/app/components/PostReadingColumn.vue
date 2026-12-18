<script setup lang="ts">
import { computed, useId } from "vue";
import { ExternalLink, Loader2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePostAnswersQuery, usePostConversationQuery, usePostConversationRepliesQuery, type SeedMedia } from "@/queries/posts";
import type { ApiPostListItem, ConversationPost, MediaDetail, Post, PostContext, PostCover } from "@/types/post";
import { conversationOf, conversationRowKey, conversationTree } from "@/utils/post-context";
import type { InlineImageLightboxItem } from "@/utils/markdown";
import PostAnswerCard from "./PostAnswerCard.vue";
import PostArticle from "./PostArticle.vue";
import PostBody from "./PostBody.vue";
import PostConversationNode from "./PostConversationNode.vue";
import PostCoverBanner from "./PostCoverBanner.vue";
import NotesPanel from "./note/NotesPanel.vue";

/**
 * The reading layout's column (DESIGN.md "Post detail").
 * - Questions (`QUESTION`) show in full, followed by their saved answers as cards, oldest first, paginated.
 * - Answers (`ANSWER`) open under their question's title with its description clamped to three lines (or an external
 *   link card when the question is not saved), and show their cover if any.
 * - Articles (`ARTICLE`) show their cover (if any) above the title and full body.
 * - Conversations (`POST`): a root with replies shows its tree; a reply shows its path, author's thread and other replies.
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
    "open-cover": [postId: string, cover: PostCover, title?: string | null];
    "retry-context": [];
}>();
const route = useRoute();
const answersHeadingId = useId();

const kind = computed(() => props.post.kind ?? "POST");
const isQuestion = computed(() => kind.value === "QUESTION");
const isAnswer = computed(() => kind.value === "ANSWER");
const isArticle = computed(() => kind.value === "ARTICLE");
const isConversationKind = computed(() => kind.value === "POST");

const conversation = computed(() => conversationOf(props.context));
const thread = computed(() => props.context?.thread ?? []);
const quotes = computed(() => props.context?.quotes ?? []);
const questionNode = computed(() => props.context?.question ?? null);
const postLink = (postId: string) => ({ path: `/posts/${postId}`, query: route.query });
const openContextMedia = (post: ApiPostListItem, mediaId: string) => emit("open-media", post.id, mediaId, post.media);

const openedPost = computed(() => ({ ...props.post, author_name: props.post.author }));
const questionAuthor = computed(() => (props.post.author_name !== undefined ? props.post.author_name : props.post.author) || null);
const questionTime = computed(() => props.post.published_time ?? props.post.create_time ?? null);

/* Conversation queries run only for standard posts; Zhihu questions, answers and articles do not form X reply trees. */
const treeQuery = usePostConversationQuery(() => (isConversationKind.value ? props.post.id : null));
const tree = computed(() => conversationTree(treeQuery.data.value?.pages) ?? []);
const branchesLeft = computed(() => (treeQuery.data.value?.pages[0]?.total ?? 0) - tree.value.length);
const isTree = computed(() => isConversationKind.value && tree.value.length > 0);
const opened = computed(() => ({ post: props.post, media: props.media, mediaTotal: props.mediaTotal, quotes: quotes.value }));
const openTreeMedia = (post: ConversationPost | null, mediaId: string) =>
    post ? emit("open-media", post.id, mediaId, post.media) : emit("open-media", props.post.id, mediaId);
const isError = computed(() => props.isContextError || (isConversationKind.value && treeQuery.isError.value));
const retry = () => {
    if (props.isContextError) emit("retry-context");
    if (isConversationKind.value && treeQuery.isError.value) void treeQuery.refetch();
};

const repliesQuery = usePostConversationRepliesQuery(
    () => props.post.id,
    () => isConversationKind.value && treeQuery.isSuccess.value && !isTree.value,
);
const replies = computed(() => repliesQuery.data.value?.pages.flatMap((page) => page.list) ?? []);
const repliesLeft = computed(() => (repliesQuery.data.value?.pages[0]?.total ?? 0) - replies.value.length);

const answersQuery = usePostAnswersQuery(() => (isQuestion.value ? props.post.id : null));
const answers = computed(() => answersQuery.data.value?.pages.flatMap((page) => page.list) ?? []);
const answersTotal = computed(() => answersQuery.data.value?.pages[0]?.total ?? 0);
const answersLeft = computed(() => Math.max(0, answersTotal.value - answers.value.length));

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

        <!-- Question: shown in full, followed by its saved answers as cards, oldest first, paginated. -->
        <template v-if="isQuestion">
            <div class="space-y-3 rounded-lg border bg-card px-[15px] py-4 shadow-xs">
                <header class="space-y-1.5">
                    <h1 class="text-xl font-bold leading-snug tracking-tight text-foreground break-words md:text-2xl">
                        {{ post.title || $t("post_detail.untitled_post") }}
                    </h1>
                    <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span v-if="questionAuthor" class="font-medium text-foreground">{{ questionAuthor }}</span>
                        <span v-if="questionAuthor" aria-hidden="true">·</span>
                        <span>{{ $t(`platforms.${post.source}`) }}</span>
                        <template v-if="questionTime">
                            <span aria-hidden="true">·</span>
                            <LocalTime :value="questionTime" :options="{ dateStyle: 'medium', timeStyle: 'short' }" />
                        </template>
                    </div>
                </header>
                <PostArticle
                    :post="openedPost"
                    :media="media"
                    :media-total="mediaTotal"
                    :quotes="quotes"
                    hide-header
                    hide-title-fallback
                    @open-media="(mediaId) => emit('open-media', post.id, mediaId)"
                    @open-inline-image="(eid, items) => emit('open-inline-image', post.id, eid, items)"
                />
            </div>

            <section class="mt-6 space-y-3" :aria-labelledby="answersHeadingId">
                <div class="mx-4 flex items-center gap-2">
                    <h2 :id="answersHeadingId" class="text-xs font-medium text-muted-foreground">
                        {{ $t("post_detail.reading.answers") }}
                    </h2>
                    <span
                        v-if="answersTotal > 0"
                        class="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground/80"
                    >
                        {{ answersTotal }}
                    </span>
                </div>

                <div
                    v-if="answersQuery.isError.value"
                    class="flex items-center justify-between gap-3 rounded-lg border border-dashed px-4 py-3 text-xs"
                    role="alert"
                >
                    <span class="text-muted-foreground">{{ $t("post_detail.reading.answers_load_error") }}</span>
                    <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="answersQuery.refetch()">
                        {{ $t("common.load_error.try_again") }}
                    </Button>
                </div>

                <div
                    v-else-if="answersQuery.isLoading.value"
                    role="status"
                    class="flex items-center gap-2 rounded-lg border px-4 py-6 text-xs text-muted-foreground"
                >
                    <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    {{ $t("post_detail.reading.answers_loading") }}
                </div>

                <p
                    v-else-if="answers.length === 0"
                    class="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground"
                >
                    {{ $t("post_detail.reading.no_answers") }}
                </p>

                <template v-else>
                    <ol class="space-y-3">
                        <li v-for="item in answers" :key="item.id" class="rounded-lg border bg-card px-[15px] py-4 shadow-xs">
                            <PostAnswerCard
                                :answer="item"
                                :to="postLink(item.id)"
                                @open-media="(mediaId) => openContextMedia(item, mediaId)"
                                @open-inline-image="(eid, items) => emit('open-inline-image', item.id, eid, items)"
                            />
                        </li>
                    </ol>
                    <Button
                        v-if="answersQuery.hasNextPage.value"
                        type="button"
                        variant="outline"
                        size="sm"
                        class="w-full cursor-pointer"
                        :disabled="answersQuery.isFetchingNextPage.value"
                        @click="answersQuery.fetchNextPage()"
                    >
                        {{ $t("post_detail.context.replies_more", { count: answersLeft }) }}
                    </Button>
                </template>
            </section>
        </template>

        <!-- Answer: opens under its question's title (description clamped to 3 lines), or an external link card when unsaved. -->
        <template v-else-if="isAnswer">
            <template v-if="questionNode">
                <article
                    v-if="questionNode.post"
                    class="relative mb-4 rounded-lg border bg-muted/30 px-4 py-3.5 transition-colors hover:bg-muted/50"
                >
                    <h1 class="text-lg font-bold leading-snug tracking-tight text-foreground break-words md:text-xl">
                        <NuxtLink
                            :to="postLink(questionNode.post.id)"
                            class="outline-none after:absolute after:inset-0 after:rounded-lg hover:underline focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
                        >
                            {{ questionNode.post.title || $t("post_detail.untitled_post") }}
                        </NuxtLink>
                    </h1>
                    <PostBody
                        v-if="questionNode.post.description"
                        class="mt-2"
                        :description="questionNode.post.description"
                        :format="questionNode.post.format"
                        :inline-images="questionNode.post.inline_images"
                        muted
                        :clamp="3"
                        @open-inline-image="(eid, items) => emit('open-inline-image', questionNode!.post!.id, eid, items)"
                    />
                </article>
                <component
                    :is="questionNode.url ? 'a' : 'div'"
                    v-else
                    :href="questionNode.url ?? undefined"
                    :target="questionNode.url ? '_blank' : undefined"
                    :rel="questionNode.url ? 'noopener noreferrer' : undefined"
                    class="mb-4 flex min-w-0 items-center gap-2 rounded-lg border border-dashed px-4 py-3 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    :class="questionNode.url ? 'hover:bg-accent hover:text-foreground' : ''"
                >
                    <span class="truncate">{{
                        $t("post_detail.context.not_saved", { platform: $t(`platforms.${questionNode.source}`) })
                    }}</span>
                    <ExternalLink v-if="questionNode.url" class="ml-auto size-3.5 shrink-0" aria-hidden="true" />
                </component>
            </template>

            <div class="space-y-4 rounded-lg border bg-card px-[15px] py-4 shadow-xs">
                <PostCoverBanner
                    v-if="post.cover"
                    :cover="post.cover"
                    :alt="post.title"
                    @open="emit('open-cover', post.id, post.cover, post.title)"
                />
                <PostArticle
                    :post="openedPost"
                    :media="media"
                    :media-total="mediaTotal"
                    :quotes="quotes"
                    hide-title-fallback
                    @open-media="(mediaId) => emit('open-media', post.id, mediaId)"
                    @open-inline-image="(eid, items) => emit('open-inline-image', post.id, eid, items)"
                />
            </div>
        </template>

        <!-- Article: cover (when present) above title and full body. -->
        <template v-else-if="isArticle">
            <div class="space-y-4 rounded-lg border bg-card px-[15px] py-4 shadow-xs">
                <PostCoverBanner
                    v-if="post.cover"
                    :cover="post.cover"
                    :alt="post.title"
                    @open="emit('open-cover', post.id, post.cover, post.title)"
                />
                <h1 class="text-xl font-bold leading-snug tracking-tight text-foreground break-words md:text-2xl">
                    {{ post.title || $t("post_detail.untitled_post") }}
                </h1>
                <PostArticle
                    :post="openedPost"
                    :media="media"
                    :media-total="mediaTotal"
                    :quotes="quotes"
                    hide-title-fallback
                    @open-media="(mediaId) => emit('open-media', post.id, mediaId)"
                    @open-inline-image="(eid, items) => emit('open-inline-image', post.id, eid, items)"
                />
            </div>
        </template>

        <section v-else-if="isTree" :aria-label="$t('post_detail.context.conversation')">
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
                    :post="openedPost"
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
        <section
            v-if="isConversationKind && replies.length"
            class="mt-8 space-y-3 border-t pt-6"
            aria-labelledby="conversation-replies-heading"
        >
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
