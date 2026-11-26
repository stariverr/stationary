<script setup lang="ts">
import { computed } from "vue";
import { Copy, Sparkles } from "@lucide/vue";
import { toast } from "vue-sonner";
import { Button } from "@/components/ui/button";
import type { MediaAiView } from "@/types/ai";

const props = defineProps<{ ai: MediaAiView }>();
const emit = defineEmits<{ (e: "search", term: string): void }>();
const { t } = useI18n();

const result = computed(() => props.ai.result);

const chipGroups = computed(() => {
    const r = result.value;
    if (!r) return [];
    return [
        { key: "tags", label: t("media.ai.tags", "AI tags"), values: r.tags, searchable: true },
        { key: "objects", label: t("media.ai.objects", "Objects"), values: r.objects, searchable: true },
        { key: "styles", label: t("media.ai.styles", "Styles"), values: r.styles, searchable: true },
        { key: "colors", label: t("media.ai.colors", "Colors"), values: r.colors, searchable: false },
    ].filter((group) => group.values.length > 0);
});

const generatedTime = computed(() => {
    const value = result.value?.generated_time;
    if (!value) return null;
    return Temporal.Instant.from(value)
        .toZonedDateTimeISO(Temporal.Now.timeZoneId())
        .toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric" });
});

const copyOcr = async () => {
    const text = result.value?.ocr_text;
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
        toast.success(t("media.ai.copied", "Copied"));
    } catch {
        toast.error(t("media.ai.copy_failed", "Could not copy"));
    }
};
</script>

<template>
    <section v-if="result || ai.status === 'FAILED'" class="space-y-3">
        <div class="flex items-center justify-between gap-2">
            <label class="text-xs font-bold text-muted-foreground uppercase flex items-center gap-1.5">
                <Sparkles class="w-3.5 h-3.5 tone-violet-500" /> {{ $t("media.ai.title", "AI generated") }}
            </label>
        </div>

        <p v-if="ai.status === 'FAILED' && ai.error" class="text-xs text-destructive leading-relaxed break-words">
            {{ ai.error }}
        </p>

        <template v-if="result">
            <p v-if="result.caption" class="text-sm text-foreground leading-relaxed break-words">{{ result.caption }}</p>

            <div v-if="result.scene" class="space-y-1">
                <div class="text-xs text-muted-foreground">{{ $t("media.ai.scene", "Scene") }}</div>
                <div class="text-xs text-foreground/90 leading-relaxed break-words">{{ result.scene }}</div>
            </div>

            <div v-for="group in chipGroups" :key="group.key" class="space-y-1.5">
                <div class="text-xs text-muted-foreground">{{ group.label }}</div>
                <div class="flex flex-wrap gap-1.5">
                    <button
                        v-for="value in group.values"
                        :key="value"
                        type="button"
                        :disabled="!group.searchable"
                        :title="group.searchable ? $t('media.ai.search_for', { term: value }, `Search for “${value}”`) : undefined"
                        class="px-2 py-0.5 text-xs rounded-md border border-tone/27 bg-tone/12 tone-violet-500 transition-colors enabled:hover:bg-tone/20 enabled:cursor-pointer disabled:cursor-default"
                        @click="emit('search', value)"
                    >
                        {{ value }}
                    </button>
                </div>
            </div>

            <div v-if="result.ocr_text" class="space-y-1">
                <div class="flex items-center justify-between">
                    <div class="text-xs text-muted-foreground">{{ $t("media.ai.ocr", "Text in image") }}</div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        class="-my-1 -mr-1 text-muted-foreground hover:text-foreground cursor-pointer"
                        :aria-label="$t('media.ai.copy', 'Copy')"
                        :title="$t('media.ai.copy', 'Copy')"
                        @click="copyOcr"
                    >
                        <Copy class="size-3.5" />
                    </Button>
                </div>
                <pre
                    class="text-xs text-foreground/90 whitespace-pre-wrap break-words font-sans leading-relaxed bg-muted/50 border border-border rounded-md p-2 max-h-48 overflow-y-auto custom-scrollbar select-text"
                    >{{ result.ocr_text }}</pre>
            </div>

            <div class="text-xs text-muted-foreground">
                {{ result.model }}<template v-if="generatedTime"> · {{ generatedTime }}</template>
            </div>
        </template>
    </section>
</template>
