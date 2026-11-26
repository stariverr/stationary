<script setup lang="ts">
import { computed } from "vue";
import { cn } from "@/lib/utils";

const props = defineProps<{ name: string; class?: string }>();

/** Providers have no logos; a stable tint per name tells them apart at a glance. */
const TINTS = [
    "tone-sky-500 bg-tone/12",
    "tone-violet-500 bg-tone/12",
    "tone-emerald-500 bg-tone/12",
    "tone-amber-500 bg-tone/12",
    "tone-rose-500 bg-tone/12",
    "tone-teal-500 bg-tone/12",
];

const tint = computed(() => {
    let hash = 0;
    for (const char of props.name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return TINTS[hash % TINTS.length];
});
</script>

<template>
    <span :class="cn('flex size-8 shrink-0 items-center justify-center rounded-md text-sm font-semibold', tint, props.class)">
        {{ name.trim().charAt(0).toUpperCase() || "?" }}
    </span>
</template>
