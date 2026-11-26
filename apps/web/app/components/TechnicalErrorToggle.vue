<script setup lang="ts">
import { ref, watch } from "vue";
import { ChevronRight } from "@lucide/vue";

const props = defineProps<{
    error: string;
}>();

const isOpen = ref(false);

watch(
    () => props.error,
    () => {
        isOpen.value = false;
    },
);
</script>

<template>
    <div class="min-w-0">
        <button
            type="button"
            class="inline-flex items-center gap-1 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
            :aria-expanded="isOpen"
            @click="isOpen = !isOpen"
        >
            <ChevronRight class="w-3 h-3 shrink-0 transition-transform duration-150" :class="{ 'rotate-90': isOpen }" />
            <span>{{ isOpen ? $t("media.editor.hide_error_details") : $t("media.editor.show_error_details") }}</span>
        </button>
        <p
            v-if="isOpen"
            class="mt-1.5 max-h-36 overflow-y-auto rounded-lg border border-border bg-muted/50 px-2.5 py-2 font-mono text-[11px] text-muted-foreground leading-relaxed [overflow-wrap:anywhere] select-text"
        >
            {{ error }}
        </p>
    </div>
</template>
