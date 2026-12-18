<script setup lang="ts">
import { computed, defineAsyncComponent, defineComponent, h, provide, shallowRef, Suspense, watch, type PropType } from "vue";
import { MarkdownDocument } from "@comark/vue";
import type { InlineImage, PostFormat } from "@/types/post";
import { extractInlineImageRefs, INLINE_IMAGE_CONTEXT_KEY, parseBodyMarkdown, type InlineImageLightboxItem } from "@/utils/markdown";
import MarkdownInlineImage from "./MarkdownInlineImage.vue";
import MarkdownLink from "./MarkdownLink.vue";
import MarkdownPre from "./MarkdownPre.vue";
import MarkdownTable from "./MarkdownTable.vue";

// Load KaTeX UI and stylesheet only when a rendered body contains at least one math node.
const MarkdownMath = defineAsyncComponent(async () => {
    const [{ Math }] = await Promise.all([import("@comark/plugin-katex/vue"), import("@comark/plugin-katex/katex.css")]);
    return Math;
});

// Load Pele lazily only when a rendered body contains at least one Mermaid diagram.
const MarkdownMermaid = defineAsyncComponent(() => import("./MarkdownMermaid.vue"));

const props = withDefaults(
    defineProps<{
        description: string;
        format?: PostFormat | null;
        inlineImages?: Record<string, InlineImage> | null;
        muted?: boolean;
        clamp?: boolean | 3 | 4;
    }>(),
    {
        format: "TEXT",
        inlineImages: undefined,
        muted: false,
        clamp: false,
    },
);

const emit = defineEmits<{
    "open-inline-image": [eid: string, items: InlineImageLightboxItem[]];
}>();

const markdownComponents = {
    a: MarkdownLink,
    math: MarkdownMath,
    mermaid: MarkdownMermaid,
    pre: MarkdownPre,
    table: MarkdownTable,
    "inline-image": MarkdownInlineImage,
};

const PostMarkdownView = defineComponent({
    name: "PostMarkdownView",
    props: {
        description: { type: String, required: true },
        inlineImages: { type: Object as PropType<Record<string, InlineImage> | null | undefined>, default: undefined },
    },
    emits: ["openInlineImage"],
    async setup(innerProps, { emit: innerEmit }) {
        let parseSeq = 0;
        const doc = shallowRef<Awaited<ReturnType<typeof parseBodyMarkdown>>>({
            nodes: [],
            frontmatter: {},
            meta: {},
        });

        // Register provide/watch synchronously before awaiting so Vue keeps the active component instance.
        provide(INLINE_IMAGE_CONTEXT_KEY, {
            inlineImages: computed(() => innerProps.inlineImages),
            open: (eid: string) => {
                const map = innerProps.inlineImages;
                if (!map) return;
                const items: InlineImageLightboxItem[] = [];
                for (const ref of extractInlineImageRefs(doc.value)) {
                    const image = map[ref.eid];
                    if (image) items.push({ eid: ref.eid, alt: ref.alt, image });
                }
                if (items.length > 0) innerEmit("openInlineImage", eid, items);
            },
        });

        watch(
            () => innerProps.description,
            async (next) => {
                const seq = ++parseSeq;
                const parsed = await parseBodyMarkdown(next);
                if (seq === parseSeq) doc.value = parsed;
            },
        );

        doc.value = await parseBodyMarkdown(innerProps.description);

        return () => h(MarkdownDocument, { value: doc.value, components: markdownComponents });
    },
});

const clampClass = computed(() => {
    if (props.clamp === 3) return "line-clamp-3";
    if (props.clamp === 4 || props.clamp === true) return "line-clamp-4";
    return "";
});

const textClass = computed(() => [
    props.muted ? "text-sm leading-6 text-muted-foreground" : "text-[15px] leading-7 text-foreground",
    clampClass.value,
]);
</script>

<template>
    <div v-if="format === 'MARKDOWN'" class="post-prose allow-select break-words" :class="[textClass, muted ? 'post-prose-muted' : '']">
        <Suspense>
            <PostMarkdownView
                :description="description"
                :inline-images="inlineImages"
                @open-inline-image="(eid, items) => emit('open-inline-image', eid, items)"
            />
        </Suspense>
    </div>
    <p v-else class="whitespace-pre-line break-words" :class="textClass">
        {{ description }}
    </p>
</template>
