<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Loader2, TriangleAlert } from "@lucide/vue";
import { toast } from "vue-sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import SourceErrorNote from "@/components/SourceErrorNote.vue";
import { apiErrorMessage, useApi } from "@/composables/useApi";
import type { ApiResponse } from "@/types/api";
import { MediaType, type MediaDetail, type MediaOriginal } from "@/types/post";
import { canHaveCaptions, getDefaultKeptOriginalIds, getOriginalsCompositionError, takesOriginalKind } from "@/utils/draft-media-rules";
import { canHaveCover } from "@/utils/media";

/**
 * Changes the type of a media and lets the user choose which originals to keep (unselected originals are deleted
 * together in one transaction). Live composition rules warn immediately before submitting to the server.
 */
const props = defineProps<{
    open: boolean;
    media: MediaDetail;
    /** Originals to uncheck by default when opened from a mismatched row. */
    preselectedOriginalIds?: readonly string[];
}>();

const emit = defineEmits<{
    (e: "update:open", value: boolean): void;
    (e: "changed"): void;
}>();

const { t } = useI18n();

const newType = ref<MediaType>(props.media.type);
const keptIds = ref<string[]>([]);
const error = ref<string | null>(null);
const isSaving = ref(false);

const resetSelection = (targetType: MediaType) => {
    keptIds.value = getDefaultKeptOriginalIds(targetType, props.media.type, props.media.originals, props.preselectedOriginalIds);
};

watch(
    () => props.open,
    (open) => {
        if (!open) return;
        newType.value = props.media.type;
        resetSelection(props.media.type);
        error.value = null;
    },
    { immediate: true },
);

const changeNewType = (type: MediaType) => {
    if (isSaving.value) return;
    newType.value = type;
    resetSelection(type);
    error.value = null;
};

const toggleKeep = (id: string, checked: boolean | "indeterminate") => {
    keptIds.value =
        checked === true
            ? keptIds.value.includes(id)
                ? keptIds.value
                : [...keptIds.value, id]
            : keptIds.value.filter((item) => item !== id);
    error.value = null;
};

const deleteIds = computed(() =>
    props.media.originals.filter((original) => !keptIds.value.includes(original.id)).map((original) => original.id),
);
const keptOriginals = computed(() => props.media.originals.filter((original) => keptIds.value.includes(original.id)));
const compositionErrorKey = computed(() =>
    getOriginalsCompositionError(
        newType.value,
        keptOriginals.value.map((original) => original.kind),
    ),
);
const dropsCaptions = computed(
    () => newType.value !== props.media.type && props.media.captions.length > 0 && !canHaveCaptions(newType.value),
);
const dropsCover = computed(() => newType.value !== props.media.type && Boolean(props.media.cover) && !canHaveCover(newType.value));
const hasChange = computed(() => newType.value !== props.media.type || deleteIds.value.length > 0);
/** The rule of the new type, shown under it; it turns into the error when the kept originals break it. */
const requirementKey = computed(() => `media.errors.originals_${newType.value.toLowerCase()}`);
const shownCompositionErrorKey = computed(() => (hasChange.value ? compositionErrorKey.value : null));
const breaksRequirement = computed(() => shownCompositionErrorKey.value === requirementKey.value);
const canSubmit = computed(() => !isSaving.value && hasChange.value && compositionErrorKey.value === null);

const kindLabel = (original: MediaOriginal) =>
    original.kind ? t(`media.editor.kinds.${original.kind.toLowerCase()}`) : t("media.editor.kinds.unknown");

const submit = async () => {
    if (!canSubmit.value) return;
    isSaving.value = true;
    error.value = null;
    try {
        await useApi<ApiResponse<{ id: string }>>(`/media/${props.media.id}/type`, {
            method: "POST",
            body: { type: newType.value, delete_original_ids: deleteIds.value },
        });
        toast.success(t("media.editor.type_changed"));
        emit("changed");
        emit("update:open", false);
    } catch (cause) {
        error.value = apiErrorMessage(cause, t("common.load_error.hint"));
    } finally {
        isSaving.value = false;
    }
};
</script>

<template>
    <Dialog :open="open" @update:open="!isSaving && emit('update:open', $event)">
        <DialogContent class="sm:max-w-lg max-h-[85vh] flex flex-col gap-0 p-0 overflow-hidden rounded-xl">
            <DialogHeader class="px-6 py-4 pr-12 border-b shrink-0">
                <DialogTitle class="text-base font-semibold tracking-tight text-foreground">
                    {{ $t("media.editor.change_type_title") }}
                </DialogTitle>
                <DialogDescription class="text-xs text-muted-foreground mt-0.5">
                    {{ $t("media.editor.change_type_desc") }}
                </DialogDescription>
            </DialogHeader>

            <form class="flex flex-col min-h-0 flex-1" @submit.prevent="submit">
                <div class="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-5">
                    <!-- Target media type selector -->
                    <fieldset class="space-y-2.5">
                        <legend class="text-xs font-semibold text-foreground">{{ $t("media.editor.new_type") }}</legend>
                        <div class="flex flex-wrap gap-1.5" role="radiogroup" :aria-label="$t('media.editor.new_type')">
                            <button
                                v-for="type in Object.values(MediaType)"
                                :key="type"
                                type="button"
                                role="radio"
                                :aria-checked="newType === type"
                                :disabled="isSaving"
                                class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                :class="
                                    newType === type
                                        ? 'border-primary bg-primary text-primary-foreground shadow-2xs'
                                        : 'border-border bg-background text-foreground hover:bg-accent hover:text-foreground'
                                "
                                @click="changeNewType(type)"
                            >
                                <span>{{ $t("media.types." + type) }}</span>
                                <span
                                    v-if="type === media.type"
                                    class="rounded px-1 py-px text-[10px] font-medium leading-tight"
                                    :class="
                                        newType === type
                                            ? 'bg-primary-foreground/20 text-primary-foreground'
                                            : 'bg-muted text-muted-foreground'
                                    "
                                >
                                    {{ $t("media.editor.current_type_badge") }}
                                </span>
                            </button>
                        </div>

                        <p
                            :role="breaksRequirement ? 'alert' : undefined"
                            class="rounded-lg border px-3 py-2 text-xs leading-relaxed transition-colors"
                            :class="
                                breaksRequirement
                                    ? 'border-destructive/24 bg-destructive/7 text-destructive'
                                    : 'border-border bg-muted/35 text-muted-foreground'
                            "
                        >
                            {{ $t(requirementKey) }}
                        </p>
                    </fieldset>

                    <!-- Originals selection -->
                    <fieldset class="space-y-2">
                        <div class="flex flex-wrap items-baseline justify-between gap-2">
                            <legend class="text-xs font-semibold text-foreground">{{ $t("media.editor.keep_originals") }}</legend>
                            <span class="text-[11px] text-muted-foreground">{{ $t("media.editor.keep_originals_hint") }}</span>
                        </div>
                        <div class="space-y-2">
                            <label
                                v-for="original in media.originals"
                                :key="original.id"
                                class="flex items-start gap-3 rounded-xl border p-3 transition-colors"
                                :class="[
                                    takesOriginalKind(newType, original.kind) ? 'cursor-pointer' : 'cursor-not-allowed',
                                    !takesOriginalKind(newType, original.kind)
                                        ? 'border-warning/21 bg-warning/3'
                                        : keptIds.includes(original.id)
                                          ? 'border-border bg-background hover:border-foreground/20'
                                          : 'border-border bg-muted/35',
                                ]"
                            >
                                <Checkbox
                                    class="mt-0.5"
                                    :model-value="keptIds.includes(original.id)"
                                    :disabled="isSaving || !takesOriginalKind(newType, original.kind)"
                                    @update:model-value="toggleKeep(original.id, $event)"
                                />
                                <span class="min-w-0 flex-1 space-y-1">
                                    <span class="flex items-center justify-between gap-2 text-xs font-semibold">
                                        <span
                                            class="min-w-0 truncate"
                                            :class="
                                                !takesOriginalKind(newType, original.kind)
                                                    ? 'line-through text-muted-foreground'
                                                    : 'text-foreground'
                                            "
                                        >
                                            {{ kindLabel(original) }}
                                            <span v-if="original.mime_type" class="font-normal text-muted-foreground">
                                                · {{ original.mime_type }}</span
                                            >
                                        </span>
                                        <span
                                            v-if="!takesOriginalKind(newType, original.kind)"
                                            class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium bg-warning/12 text-warning"
                                        >
                                            {{ $t("media.editor.incompatible_with_type") }}
                                        </span>
                                        <span
                                            v-else-if="!keptIds.includes(original.id)"
                                            class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium bg-destructive/12 text-destructive"
                                        >
                                            {{ $t("media.editor.will_be_removed") }}
                                        </span>
                                    </span>
                                    <SourceErrorNote
                                        :status="original.status"
                                        :kind="original.error_kind"
                                        :declared-kind="original.kind"
                                        compact
                                    />
                                </span>
                            </label>
                        </div>
                    </fieldset>

                    <!-- Side-effect & validation warnings -->
                    <div
                        v-if="dropsCaptions || dropsCover"
                        class="flex items-start gap-2 rounded-xl border border-warning/24 bg-warning/6 px-3 py-2.5 text-xs text-warning"
                    >
                        <TriangleAlert class="size-3.5 mt-0.5 shrink-0" />
                        <div class="space-y-0.5">
                            <p v-if="dropsCaptions">{{ $t("media.editor.drops_captions") }}</p>
                            <p v-if="dropsCover">{{ $t("media.editor.drops_cover") }}</p>
                        </div>
                    </div>

                    <p
                        v-if="shownCompositionErrorKey && !breaksRequirement"
                        role="alert"
                        class="rounded-lg border border-destructive/24 bg-destructive/7 px-3 py-2 text-xs text-destructive"
                    >
                        {{ $t(shownCompositionErrorKey) }}
                    </p>
                    <p
                        v-else-if="error"
                        role="alert"
                        class="rounded-lg border border-destructive/24 bg-destructive/7 px-3 py-2 text-xs text-destructive [overflow-wrap:anywhere]"
                    >
                        {{ error }}
                    </p>
                </div>

                <DialogFooter class="px-6 py-3.5 border-t bg-muted/20 shrink-0 gap-2">
                    <Button type="button" variant="outline" size="sm" :disabled="isSaving" @click="emit('update:open', false)">
                        {{ $t("media.editor.cancel") }}
                    </Button>
                    <Button type="submit" size="sm" :variant="deleteIds.length > 0 ? 'destructive' : 'default'" :disabled="!canSubmit">
                        <Loader2 v-if="isSaving" class="w-3.5 h-3.5 animate-spin" />
                        {{
                            deleteIds.length > 0
                                ? $t("media.editor.confirm_with_removals", { count: deleteIds.length })
                                : $t("media.editor.confirm")
                        }}
                    </Button>
                </DialogFooter>
            </form>
        </DialogContent>
    </Dialog>
</template>
