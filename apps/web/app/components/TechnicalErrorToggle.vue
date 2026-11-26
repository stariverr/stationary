<script setup lang="ts">
import { ref, watch } from "vue";
import { ChevronRight } from "@lucide/vue";

const props = withDefaults(
    defineProps<{
        error: string;
        isDark?: boolean;
    }>(),
    { isDark: false },
);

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
            class="inline-flex items-center gap-1 py-0.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
            :class="
                isDark ? 'text-zinc-400 hover:text-zinc-200 focus-visible:ring-zinc-300' : 'text-muted-foreground hover:text-foreground'
            "
            :aria-expanded="isOpen"
            @click="isOpen = !isOpen"
        >
            <ChevronRight class="w-3 h-3 shrink-0 transition-transform duration-150" :class="{ 'rotate-90': isOpen }" />
            <span>{{ isOpen ? $t("media.editor.hide_error_details") : $t("media.editor.show_error_details") }}</span>
        </button>
        <p
            v-if="isOpen"
            class="mt-1.5 max-h-36 overflow-y-auto rounded-lg border px-2.5 py-2 font-mono text-[11px] leading-relaxed [overflow-wrap:anywhere] select-text"
            :class="isDark ? 'border-zinc-800 bg-zinc-950/70 text-zinc-400' : 'border-border bg-muted/50 text-muted-foreground'"
        >
            {{ error }}
        </p>
    </div>
</template>
