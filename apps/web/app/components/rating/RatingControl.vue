<script setup lang="ts">
import { computed, ref } from "vue";
import { Star } from "@lucide/vue";
import { cn } from "@/lib/utils";
import { RATING_VALUES, type Rating } from "@/types/post";

/**
 * Five stars for the caller's own rating of one item. Picking the current rating again clears it; the number keys
 * `1`–`5` and `0` do the same from the view that owns the focus.
 */
const props = withDefaults(
    defineProps<{
        modelValue: Rating;
        /** Names the rated item for assistive technology, e.g. "Rate this post". */
        label: string;
        disabled?: boolean;
        class?: string;
    }>(),
    { disabled: false, class: undefined },
);
const emit = defineEmits<{ "update:modelValue": [value: Rating] }>();
const { t } = useI18n();

const hovered = ref<number | null>(null);
const shown = computed(() => hovered.value ?? props.modelValue ?? 0);

const pick = (value: number) => emit("update:modelValue", props.modelValue === value ? null : value);
</script>

<template>
    <div role="group" :aria-label="label" :class="cn('flex items-center', props.class)" @pointerleave="hovered = null">
        <button
            v-for="value in RATING_VALUES"
            :key="value"
            type="button"
            :disabled="disabled"
            :aria-pressed="modelValue === value"
            :aria-label="t('rating.stars', value)"
            :title="modelValue === value ? t('rating.clear') : t('rating.stars', value)"
            class="flex size-10 md:size-8 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,scale] hover:bg-accent hover:text-foreground active:scale-[0.96] cursor-pointer disabled:cursor-default disabled:opacity-50 outline-none focus-visible:ring-ring/50 focus-visible:ring-3"
            @pointerenter="hovered = value"
            @focus="hovered = null"
            @click="pick(value)"
        >
            <Star
                class="size-4"
                :class="value <= shown ? 'fill-foreground text-foreground' : ''"
                aria-hidden="true"
            />
        </button>
    </div>
</template>
