<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePostContextQuery } from "@/queries/posts";
import type { PostContextNode } from "@/types/post";

/**
 * The context of a reply or a quote at the top of the post's details: root, gap, parents, then the quoted posts, one
 * line each (DESIGN.md "Post detail"). A saved post opens in place; one known only by its reference opens on its
 * platform.
 */
const props = defineProps<{ postId: string }>();
const route = useRoute();
const contextQuery = usePostContextQuery(() => props.postId);
const { data: context, isError, refetch } = contextQuery;
useServerPrefetch(contextQuery);

const keyOf = (node: PostContextNode) => `${node.source}:${node.eid}`;

const conversation = computed(() => {
    const value = context.value;
    if (!value) return [];
    const root = value.root;
    const rootKey = root ? keyOf(root) : null;
    // The chain climbs until the first post not saved. Unless that post is the root, the replies between the root
    // and the saved parents are missing; how many is unknown, so the gap shows no count.
    const top = value.parents.at(-1);
    const gap = top && !top.post && keyOf(top) !== rootKey ? top : null;
    const saved = value.parents.filter((node) => node.post && keyOf(node) !== rootKey).reverse();
    return [
        ...(root ? [{ kind: "post" as const, node: root }] : []),
        ...(gap ? [{ kind: "gap" as const, node: gap }] : []),
        ...saved.map((node) => ({ kind: "post" as const, node })),
    ];
});
const groups = computed(() =>
    [
        { id: "conversation", rows: conversation.value },
        { id: "quoted", rows: (context.value?.quotes ?? []).map((node) => ({ kind: "post" as const, node })) },
    ].filter((group) => group.rows.length > 0),
);

const postLink = (postId: string) => ({ path: `/posts/${postId}`, query: route.query });
const rowClass =
    "flex h-10 md:h-9 min-w-0 items-center gap-2 rounded-lg border px-3 text-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
</script>

<template>
    <div v-if="isError" class="flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 text-xs">
        <span class="text-muted-foreground">{{ $t("post_detail.context.load_error") }}</span>
        <Button type="button" variant="outline" size="sm" class="cursor-pointer" @click="refetch()">
            {{ $t("common.load_error.try_again") }}
        </Button>
    </div>
    <div v-else-if="groups.length" class="space-y-4">
        <section v-for="group in groups" :key="group.id" class="space-y-1.5">
            <h3 class="text-xs font-medium text-muted-foreground">{{ $t(`post_detail.context.${group.id}`) }}</h3>
            <ul class="space-y-1.5">
                <li v-for="row in group.rows" :key="`${row.kind}:${keyOf(row.node)}`">
                    <a
                        v-if="row.kind === 'gap'"
                        :href="row.node.url ?? undefined"
                        target="_blank"
                        rel="noopener noreferrer"
                        :class="[rowClass, 'border-dashed text-muted-foreground hover:bg-accent hover:text-foreground']"
                    >
                        <span class="truncate">{{ $t("post_detail.context.gap") }}</span>
                        <ExternalLink v-if="row.node.url" class="ml-auto size-3.5 shrink-0" />
                    </a>
                    <NuxtLink v-else-if="row.node.post" :to="postLink(row.node.post.id)" :class="[rowClass, 'bg-card hover:bg-accent']">
                        <img
                            v-if="row.node.post.author_avatar_url"
                            :src="row.node.post.author_avatar_url"
                            alt=""
                            class="size-5 shrink-0 rounded-full object-cover"
                            loading="lazy"
                        />
                        <span
                            v-else
                            class="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground"
                            aria-hidden="true"
                            >{{ (row.node.post.author_name || "?").charAt(0).toUpperCase() }}</span
                        >
                        <span class="max-w-[40%] shrink-0 truncate font-medium text-foreground">{{ row.node.post.author_name }}</span>
                        <span class="min-w-0 truncate text-muted-foreground">{{
                            row.node.post.title || $t("post_detail.untitled_post")
                        }}</span>
                    </NuxtLink>
                    <component
                        :is="row.node.url ? 'a' : 'div'"
                        v-else
                        :href="row.node.url ?? undefined"
                        :target="row.node.url ? '_blank' : undefined"
                        :rel="row.node.url ? 'noopener noreferrer' : undefined"
                        :class="[
                            rowClass,
                            'border-dashed text-muted-foreground',
                            row.node.url ? 'hover:bg-accent hover:text-foreground' : '',
                        ]"
                    >
                        <span class="truncate">{{
                            $t("post_detail.context.not_saved", { platform: $t(`platforms.${row.node.source}`) })
                        }}</span>
                        <ExternalLink v-if="row.node.url" class="ml-auto size-3.5 shrink-0" />
                    </component>
                </li>
            </ul>
        </section>
    </div>
</template>
