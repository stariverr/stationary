<script setup lang="ts">
import { mountAsync, type Mounted } from "pele/lazy";
import { onBeforeUnmount, onMounted, ref, useId, watch } from "vue";

const props = defineProps<{
    content: string;
}>();

const idPrefix = `pele-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-`;
const container = ref<HTMLElement | null>(null);
const failed = ref(false);
let mounted: Mounted | undefined;
let mountSeq = 0;

function cleanup() {
    mounted?.destroy();
    mounted = undefined;
}

async function renderDiagram(source: string) {
    const seq = ++mountSeq;
    const el = container.value;
    if (!el) return;
    if (!source.trim()) {
        cleanup();
        failed.value = true;
        return;
    }

    const options = {
        idPrefix,
        responsive: true,
        images: false,
        links: true,
        linkSchemes: ["http", "https", "mailto"],
        linkRel: "noopener noreferrer",
        onRender: () => {
            if (seq === mountSeq) failed.value = false;
        },
        onError: () => {
            if (seq === mountSeq) failed.value = true;
        },
    };

    try {
        if (mounted) {
            mounted.update(source, options);
            return;
        }
        const instance = await mountAsync(el, source, options);
        if (seq !== mountSeq) {
            instance.destroy();
            return;
        }
        mounted = instance;
        if (instance.error) failed.value = true;
    } catch {
        if (seq === mountSeq) {
            cleanup();
            failed.value = true;
        }
    }
}

onMounted(() => {
    void renderDiagram(props.content);
});

watch(
    () => props.content,
    (source) => {
        void renderDiagram(source);
    },
);

onBeforeUnmount(cleanup);
</script>

<template>
    <div v-show="!failed" ref="container" class="post-prose-mermaid" />
    <pre v-if="failed"><code>{{ content }}</code></pre>
</template>
