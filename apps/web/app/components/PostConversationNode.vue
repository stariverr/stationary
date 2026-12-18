<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink } from "@lucide/vue";
import type { ConversationPost, MediaDetail, Post, PostContextNode } from "@/types/post";
import { MAX_CONVERSATION_INDENT, type ConversationNode } from "@/utils/post-context";
import type { InlineImageLightboxItem } from "@/utils/markdown";
import PostArticle from "./PostArticle.vue";

/**
 * One post of a root's whole conversation in the reading column, and the replies below it (DESIGN.md "Post detail").
 * As X lays a conversation out, a single reply continues on the same rail, and several replies indent, each joined to
 * the rail of the post they answer; past `MAX_CONVERSATION_INDENT` they stop indenting and follow each other. Saved
 * posts read normally and context posts quietly. The top node is the opened root, a card with its full media and quotes.
 */
const props = defineProps<{
    node: { kind: "opened"; children: ConversationNode[] } | ConversationNode;
    /** How many times the rows above have indented. */
    depth: number;
    /** Whether a rail comes down into this row from the post above. */
    railAbove: boolean;
    opened: { post: Post; media: MediaDetail[]; mediaTotal: number; quotes: PostContextNode[] };
}>();
const emit = defineEmits<{
    "open-media": [post: ConversationPost | null, mediaId: string];
    "open-inline-image": [postId: string, eid: string, items: InlineImageLightboxItem[]];
}>();
const route = useRoute();

const isOpened = computed(() => props.node.kind === "opened");
const children = computed(() => props.node.children);
const indents = computed(() => props.depth < MAX_CONVERSATION_INDENT);
const postLink = (postId: string) => ({ path: `/posts/${postId}`, query: route.query });

/*
 * The rail runs through the avatars' centre (left-8 = the row's 1rem padding plus half the 2rem avatar). A row draws
 * the stretch above its avatar and the stretch below it, so rows join into one line that stops short of each avatar.
 * Indented replies sit 2rem in, so their guide runs down from the avatar of the post they answer and turns into each.
 */
const railAboveClass = "pointer-events-none absolute top-0 left-8 h-2 w-px -translate-x-1/2 bg-border";
const railBelowClass = "pointer-events-none absolute top-12 bottom-0 left-8 w-px -translate-x-1/2 bg-border";
</script>

<template>
    <div>
        <div class="relative">
            <span v-if="railAbove && !isOpened" :class="railAboveClass" aria-hidden="true" />
            <span v-if="children.length && !isOpened && node.kind !== 'gap'" :class="railBelowClass" aria-hidden="true" />

            <!-- The opened post. Its avatar lines up with the rail: 1px of border plus 15px and 11px of padding. -->
            <div v-if="isOpened" class="rounded-lg border bg-card px-[15px] py-[11px] shadow-xs">
                <PostArticle
                    :post="{ ...opened.post, author_name: opened.post.author }"
                    :media="opened.media"
                    :media-total="opened.mediaTotal"
                    :quotes="opened.quotes"
                    @open-media="(mediaId) => emit('open-media', null, mediaId)"
                    @open-inline-image="(eid, items) => emit('open-inline-image', opened.post.id, eid, items)"
                />
            </div>

            <div v-else-if="node.kind === 'post'" class="px-4 py-3">
                <PostArticle
                    :post="node.post"
                    :media="node.post.media"
                    :to="postLink(node.post.id)"
                    :muted="node.post.is_context"
                    @open-media="(mediaId) => node.kind === 'post' && emit('open-media', node.post, mediaId)"
                    @open-inline-image="(eid, items) => node.kind === 'post' && emit('open-inline-image', node.post.id, eid, items)"
                />
            </div>

            <!-- The missing replies: a dashed stretch of the rail, linking to them on the platform when known. -->
            <div v-else-if="node.kind === 'gap'" class="px-4 py-3">
                <span
                    class="pointer-events-none absolute inset-y-0 left-8 w-0 border-l border-dashed border-muted-foreground/50"
                    aria-hidden="true"
                />
                <component
                    :is="node.url ? 'a' : 'span'"
                    :href="node.url ?? undefined"
                    :target="node.url ? '_blank' : undefined"
                    :rel="node.url ? 'noopener noreferrer' : undefined"
                    class="ml-9 inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                    :class="node.url ? 'hover:bg-accent hover:text-foreground' : ''"
                >
                    {{ $t("post_detail.context.gap") }}
                    <ExternalLink v-if="node.url" class="size-3.5 shrink-0" aria-hidden="true" />
                </component>
            </div>
        </div>

        <!-- A single reply continues on the same rail. -->
        <PostConversationNode
            v-if="children.length === 1"
            :node="children[0]!"
            :depth="depth"
            rail-above
            :opened="opened"
            @open-media="(post, mediaId) => emit('open-media', post, mediaId)"
            @open-inline-image="(postId, eid, items) => emit('open-inline-image', postId, eid, items)"
        />
        <!-- Several replies indent, each joined to the guide that comes down from this post. -->
        <ol v-else-if="children.length > 1 && indents" class="ml-8">
            <li v-for="(child, index) in children" :key="child.kind === 'post' ? child.post.id : `gap-${index}`" class="relative">
                <span
                    class="pointer-events-none absolute left-0 w-px -translate-x-1/2 bg-border"
                    :class="index < children.length - 1 ? 'inset-y-0' : 'top-0 h-7'"
                    aria-hidden="true"
                />
                <span class="pointer-events-none absolute top-7 left-0 h-px w-3.5 bg-border" aria-hidden="true" />
                <PostConversationNode
                    :node="child"
                    :depth="depth + 1"
                    :rail-above="false"
                    :opened="opened"
                    @open-media="(post, mediaId) => emit('open-media', post, mediaId)"
                    @open-inline-image="(postId, eid, items) => emit('open-inline-image', postId, eid, items)"
                />
            </li>
        </ol>
        <!-- Past the deepest indent, the replies follow each other, each starting its own rail. -->
        <template v-else-if="children.length > 1">
            <PostConversationNode
                v-for="(child, index) in children"
                :key="child.kind === 'post' ? child.post.id : `gap-${index}`"
                :node="child"
                :depth="depth"
                :rail-above="index === 0"
                :opened="opened"
                @open-media="(post, mediaId) => emit('open-media', post, mediaId)"
                @open-inline-image="(postId, eid, items) => emit('open-inline-image', postId, eid, items)"
            />
        </template>
    </div>
</template>
