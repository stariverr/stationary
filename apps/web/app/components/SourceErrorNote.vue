<script setup lang="ts">
import { computed } from "vue";
import { AlertCircle, Clock, Loader2, RotateCcw } from "@lucide/vue";
import type { SourceErrorKind } from "@/types/post";
import { suggestedAction, syncDisplay } from "@/utils/source-errors";

/**
 * The sync state of a source, media or post with the reason of its error and what to do about it
 * (docs/failure_handling.zh-Hans.md, 9.2). Compact: one line for cards. Otherwise the suggested fix follows on a
 * second line. Shows nothing once completed.
 */
const props = withDefaults(
    defineProps<{
        status: string | null | undefined;
        kind: SourceErrorKind | null | undefined;
        compact?: boolean;
        isDark?: boolean;
        /** Shown after a KIND_MISMATCH reason: the kind the import declared. */
        declaredKind?: string | null;
    }>(),
    { compact: false, isDark: false, declaredKind: null },
);

const { t } = useI18n();

const display = computed(() => syncDisplay(props.status, props.kind));

const reason = computed(() => {
    if (!props.kind) return null;
    const text = t(`sync.reason.${props.kind}`);
    if (props.kind === "KIND_MISMATCH" && props.declaredKind) {
        const localizedKind = t(`media.editor.kinds.${props.declaredKind.toLowerCase()}`);
        return `${text} (${t("sync.declared_kind", { kind: localizedKind })})`;
    }
    return text;
});

const hint = computed(() => {
    if (!props.kind) return null;
    if (display.value === "retrying") return t("sync.action.retrying");
    return t(`sync.action.${suggestedAction(props.kind)}`);
});

const line = computed(() => {
    const label = t(`sync.status.${display.value}`);
    return reason.value ? `${label} · ${reason.value}` : label;
});

const tone = computed(() => {
    switch (display.value) {
        case "failed":
            return props.isDark ? "text-red-400" : "text-destructive";
        case "retrying":
            return props.isDark ? "text-amber-400" : "text-warning";
        case "syncing":
            return props.isDark ? "text-blue-400" : "text-info";
        case "pending":
            return props.isDark ? "text-zinc-400" : "text-muted-foreground";
        default:
            return "";
    }
});
</script>

<template>
    <div v-if="display !== 'completed'" class="min-w-0">
        <div
            v-if="compact"
            class="flex items-center gap-1.5 min-w-0 text-xs font-medium"
            :class="tone"
            :title="hint ? `${line}\n${hint}` : undefined"
        >
            <AlertCircle v-if="display === 'failed'" class="w-3.5 h-3.5 shrink-0" />
            <RotateCcw v-else-if="display === 'retrying'" class="w-3.5 h-3.5 shrink-0" />
            <Loader2 v-else-if="display === 'syncing'" class="w-3.5 h-3.5 shrink-0 animate-spin" />
            <Clock v-else class="w-3.5 h-3.5 shrink-0" />
            <span class="truncate">{{ line }}</span>
        </div>

        <div v-else class="flex items-start gap-2 min-w-0">
            <AlertCircle v-if="display === 'failed'" class="w-3.5 h-3.5 mt-0.5 shrink-0" :class="tone" />
            <RotateCcw v-else-if="display === 'retrying'" class="w-3.5 h-3.5 mt-0.5 shrink-0" :class="tone" />
            <Loader2 v-else-if="display === 'syncing'" class="w-3.5 h-3.5 mt-0.5 shrink-0 animate-spin" :class="tone" />
            <Clock v-else class="w-3.5 h-3.5 mt-0.5 shrink-0" :class="tone" />
            <div class="min-w-0 flex-1 space-y-0.5">
                <p class="text-xs font-medium leading-snug" :class="tone">{{ line }}</p>
                <p v-if="hint" class="text-xs leading-relaxed" :class="isDark ? 'text-zinc-400' : 'text-muted-foreground'">{{ hint }}</p>
            </div>
        </div>
    </div>
</template>
