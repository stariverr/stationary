<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePostContextQuery, usePostConversationQuery, usePostConversationRepliesQuery } from "@/queries/posts";
import type { ApiPostListItem, PostContextNode } from "@/types/post";
import { contextNodeKey, conversationOf, conversationRowKey, conversationTree, conversationTreeRows } from "@/utils/post-context";

/**
 * The context of a post at the top of its details, one line each (DESIGN.md "Post detail"). A root with replies saved
 * below it lists its whole conversation as indented rows; a reply lists its root, gap and parents, and after the
 * quoted posts the other saved replies in its conversation. A saved post opens in place; one known only by its
 * reference opens on its platform.
 */
const props = defineProps<{ postId: string }>();
const route = useRoute();
const contextQuery = usePostContextQuery(() => props.postId);
const { data: context, isError, refetch } = contextQuery;
useServerPrefetch(contextQuery);
const treeQuery = usePostConversationQuery(() => props.postId);
const tree = computed(() => conversationTree(treeQuery.data.value?.pages) ?? []);
const branchesLeft = computed(() => (treeQuery.data.value?.pages[0]?.total ?? 0) - tree.value.length);
/* The other replies are for a reply's path; a root's tree already holds every one. */
const repliesQuery = usePostConversationRepliesQuery(
    () => props.postId,
    () => treeQuery.isSuccess.value && tree.value.length === 0,
);

/** `indent` steps a tree row in from the root; `muted` marks a context post of the tree. */
type Row = { indent?: number } & (
    | { kind: "gap"; key: string; url: string | null }
    | { kind: "saved"; key: string; muted?: boolean; post: Pick<ApiPostListItem, "id" | "author_name" | "author_avatar_url" | "title"> }
    | { kind: "unsaved"; key: string; source: string; url: string | null }
);

const nodeRow = (node: PostContextNode, key: string): Row =>
    node.post ? { kind: "saved", key, post: node.post } : { kind: "unsaved", key, source: node.source, url: node.url };

const replies = computed(() => repliesQuery.data.value?.pages.flatMap((page) => page.list) ?? []);
const repliesLeft = computed(() => (repliesQuery.data.value?.pages[0]?.total ?? 0) - replies.value.length);

const groups = computed(() =>
    [
        {
            id: "conversation",
            rows: tree.value.length
                ? conversationTreeRows(tree.value).map(
                      (row): Row =>
                          row.kind === "gap"
                              ? { kind: "gap", key: row.key, url: row.url, indent: row.indent }
                              : { kind: "saved", key: row.key, post: row.post, muted: row.post.is_context, indent: row.indent },
                  )
                : conversationOf(context.value).map(
                      (row): Row =>
                          row.kind === "gap" ? { kind: "gap", key: "gap", url: row.url } : nodeRow(row.node, conversationRowKey(row)),
                  ),
        },
        { id: "quoted", rows: (context.value?.quotes ?? []).map((node) => nodeRow(node, contextNodeKey(node))) },
        { id: "replies", rows: replies.value.map((post): Row => ({ kind: "saved", key: post.id, post })) },
    ].filter((group) => group.rows.length > 0),
);

const indentStyle = (row: Row) => (row.indent ? { marginLeft: `${row.indent * 0.75}rem` } : undefined);
const postLink = (postId: string) => ({ path: `/posts/${postId}`, query: route.query });
const rowClass =
    "flex h-10 md:h-9 min-w-0 items-center gap-2 rounded-lg border px-3 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
</script>

<template>
    <div
        v-if="isError || treeQuery.isError.value"
        class="flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 text-xs"
    >
        <span class="text-muted-foreground">{{ $t("post_detail.context.load_error") }}</span>
        <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="isError ? refetch() : treeQuery.refetch()">
            {{ $t("common.load_error.try_again") }}
        </Button>
    </div>
    <div v-else-if="groups.length" class="space-y-4">
        <section v-for="group in groups" :key="group.id" class="space-y-1.5">
            <h3 class="text-xs font-medium text-muted-foreground">{{ $t(`post_detail.context.${group.id}`) }}</h3>
            <ul class="space-y-1.5">
                <li v-for="row in group.rows" :key="row.key" :style="indentStyle(row)">
                    <component
                        :is="row.url ? 'a' : 'div'"
                        v-if="row.kind === 'gap'"
                        :href="row.url ?? undefined"
                        :target="row.url ? '_blank' : undefined"
                        :rel="row.url ? 'noopener noreferrer' : undefined"
                        :class="[rowClass, 'border-dashed text-muted-foreground', row.url ? 'hover:bg-accent hover:text-foreground' : '']"
                    >
                        <span class="truncate">{{ $t("post_detail.context.gap") }}</span>
                        <ExternalLink v-if="row.url" class="ml-auto size-3.5 shrink-0" />
                    </component>
                    <NuxtLink
                        v-else-if="row.kind === 'saved'"
                        :to="postLink(row.post.id)"
                        :class="[rowClass, 'bg-card hover:bg-accent', row.muted ? 'text-muted-foreground' : '']"
                    >
                        <img
                            v-if="row.post.author_avatar_url"
                            :src="row.post.author_avatar_url"
                            alt=""
                            class="size-5 shrink-0 rounded-full object-cover"
                            loading="lazy"
                        />
                        <span
                            v-else
                            class="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground"
                            aria-hidden="true"
                            >{{ (row.post.author_name || "?").charAt(0).toUpperCase() }}</span
                        >
                        <span class="max-w-[40%] shrink-0 truncate font-medium" :class="row.muted ? '' : 'text-foreground'">{{
                            row.post.author_name
                        }}</span>
                        <span class="min-w-0 truncate text-muted-foreground">{{ row.post.title || $t("post_detail.untitled_post") }}</span>
                    </NuxtLink>
                    <component
                        :is="row.url ? 'a' : 'div'"
                        v-else
                        :href="row.url ?? undefined"
                        :target="row.url ? '_blank' : undefined"
                        :rel="row.url ? 'noopener noreferrer' : undefined"
                        :class="[rowClass, 'border-dashed text-muted-foreground', row.url ? 'hover:bg-accent hover:text-foreground' : '']"
                    >
                        <span class="truncate">{{ $t("post_detail.context.not_saved", { platform: $t(`platforms.${row.source}`) }) }}</span>
                        <ExternalLink v-if="row.url" class="ml-auto size-3.5 shrink-0" />
                    </component>
                </li>
            </ul>
            <!-- A root can gather many branches and many saved replies: the rest load on request. -->
            <Button
                v-if="group.id === 'conversation' && treeQuery.hasNextPage.value"
                type="button"
                variant="ghost"
                size="sm"
                class="w-full cursor-pointer text-xs text-muted-foreground"
                :disabled="treeQuery.isFetchingNextPage.value"
                @click="treeQuery.fetchNextPage()"
            >
                {{ $t("post_detail.context.more_branches", { count: branchesLeft }, branchesLeft) }}
            </Button>
            <Button
                v-if="group.id === 'replies' && repliesQuery.hasNextPage.value"
                type="button"
                variant="ghost"
                size="sm"
                class="w-full cursor-pointer text-xs text-muted-foreground"
                :disabled="repliesQuery.isFetchingNextPage.value"
                @click="repliesQuery.fetchNextPage()"
            >
                {{ $t("post_detail.context.replies_more", { count: repliesLeft }) }}
            </Button>
        </section>
    </div>
</template>
