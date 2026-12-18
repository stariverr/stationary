<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { renderMathToCanvas } from "@/utils/ratex";

const props = withDefaults(
    defineProps<{
        content: string;
        class?: string;
    }>(),
    {
        class: "math inline",
    },
);

const rootRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const rendered = ref(false);
const depthPx = ref(0);

const isBlock = computed(() => props.class?.includes("block") ?? false);

let renderSeq = 0;
let unmounted = false;
let themeObserver: MutationObserver | null = null;

const renderFormula = async () => {
    if (typeof window === "undefined") return;
    const canvas = canvasRef.value;
    const root = rootRef.value;
    const latex = props.content.trim();
    if (!canvas || !root || !latex) {
        rendered.value = false;
        return;
    }

    const seq = ++renderSeq;
    try {
        const computed = window.getComputedStyle(root);
        const fontSizePx = Number.parseFloat(computed.fontSize) || 15;
        const color = computed.color || "rgb(0, 0, 0)";
        const metrics = await renderMathToCanvas(canvas, latex, {
            displayMode: isBlock.value,
            fontSizePx,
            color,
        });
        if (unmounted || seq !== renderSeq) return;
        depthPx.value = metrics.depthPx;
        rendered.value = true;
    } catch {
        if (unmounted || seq !== renderSeq) return;
        rendered.value = false;
    }
};

onMounted(() => {
    void renderFormula();
    if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
        // Re-render when light/dark theme class toggles on <html> so canvas glyphs match --foreground.
        themeObserver = new MutationObserver(() => {
            void nextTick(renderFormula);
        });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }
});

watch([() => props.content, isBlock], () => {
    if (typeof window === "undefined") return;
    void nextTick(renderFormula);
});

onBeforeUnmount(() => {
    unmounted = true;
    renderSeq += 1;
    themeObserver?.disconnect();
    themeObserver = null;
});
</script>

<template>
    <span
        ref="rootRef"
        role="math"
        :aria-label="content"
        :class="isBlock ? 'my-3 block max-w-full overflow-x-auto py-1 text-center' : 'inline-block max-w-full align-baseline'"
    >
        <canvas
            v-show="rendered"
            ref="canvasRef"
            :class="isBlock ? 'mx-auto block' : 'inline-block'"
            :style="!isBlock && rendered ? { verticalAlign: `-${depthPx.toFixed(2)}px` } : undefined"
            aria-hidden="true"
        />
        <code v-if="!rendered" class="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.875em] text-muted-foreground">{{ content }}</code>
    </span>
</template>
