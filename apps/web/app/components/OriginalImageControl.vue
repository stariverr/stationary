<script setup lang="ts">
import { computed } from "vue";
import { Loader2 } from "@lucide/vue";

const props = withDefaults(
    defineProps<{
        show: boolean;
        isLoading: boolean;
        formattedSize: string | null;
        surface: "stage" | "lightbox";
        interactive?: boolean;
    }>(),
    {
        interactive: true,
    },
);

const emit = defineEmits<{
    request: [];
}>();

const surfaceClass = computed(() =>
    props.surface === "stage"
        ? "bg-black/50 text-white/90 hover:bg-black/75 hover:text-white active:scale-95 transition-[background-color,color,opacity,transform]"
        : "bg-black/55 border border-white/10 text-white hover:bg-black/75 hover:scale-102 active:scale-98 transition-[background-color,opacity,transform]",
);
</script>

<template>
    <Transition
        enter-active-class="transition-opacity duration-200 ease-out motion-reduce:transition-none"
        leave-active-class="transition-opacity duration-300 ease-out motion-reduce:transition-none"
        enter-from-class="opacity-0"
        leave-to-class="opacity-0"
    >
        <button
            v-if="show"
            type="button"
            :aria-disabled="isLoading || undefined"
            class="flex h-10 md:h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium backdrop-blur-md cursor-pointer aria-disabled:opacity-80 aria-disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            :class="[surfaceClass, interactive ? 'pointer-events-auto' : 'pointer-events-none']"
            :title="isLoading ? $t('post_detail.viewer.loading_original') : $t('post_detail.viewer.view_original')"
            :aria-label="isLoading ? $t('post_detail.viewer.loading_original') : $t('post_detail.viewer.view_original')"
            @pointerdown.stop
            @click.stop="!isLoading && emit('request')"
        >
            <Loader2 v-if="isLoading" class="size-3.5 animate-spin motion-reduce:animate-none shrink-0" aria-hidden="true" />
            <span>{{ $t("post_detail.viewer.view_original") }}</span>
            <span v-if="!isLoading && formattedSize" class="text-white/65 tabular-nums">· {{ formattedSize }}</span>
        </button>
    </Transition>
</template>
