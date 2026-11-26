<script setup lang="ts">
import { computed, ref } from "vue";
import { FileImage, ImageOff, Loader2, RotateCcw, Trash2, Upload } from "@lucide/vue";
import { toast } from "vue-sonner";
import SourceErrorNote from "@/components/SourceErrorNote.vue";
import TechnicalErrorToggle from "@/components/TechnicalErrorToggle.vue";
import { apiErrorMessage, useApi } from "@/composables/useApi";
import type { ApiResponse } from "@/types/api";
import type { MediaDetail } from "@/types/post";
import { canHaveCover } from "@/utils/media";
import { canManualRetry, canRetry } from "@/utils/source-errors";

/**
 * The original cover of a media item, which the user can upload, replace or delete, and the previews the system
 * generates from it, shown read-only. Reuses the parent editor's MediaDetail so cover & previews appear in sync.
 */
const props = withDefaults(
    defineProps<{
        mediaId: string;
        detail: Pick<MediaDetail, "type" | "cover" | "cover_source" | "previews"> | null;
        isDark?: boolean;
    }>(),
    { isDark: false },
);

const emit = defineEmits<{
    /** The cover was set, replaced, retried or removed; parent refreshes detail. */
    (e: "changed"): void;
}>();

const { t } = useI18n();

const isUploading = ref(false);
const isDeleting = ref(false);
const isRetrying = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

const coverable = computed(() => canHaveCover(props.detail?.type));
const isBusy = computed(() => isUploading.value || isDeleting.value || isRetrying.value);
const coverSource = computed(() => props.detail?.cover_source ?? null);

const previewSizes = computed(() => {
    const previews = props.detail?.previews;
    return [
        { key: "small", label: t("media.previews.sizes.small"), image: previews?.small ?? null },
        { key: "medium", label: t("media.previews.sizes.medium"), image: previews?.medium ?? null },
        { key: "large", label: t("media.previews.sizes.large"), image: previews?.large ?? null },
    ];
});
const hasAnyPreview = computed(() => previewSizes.value.some((size) => Boolean(size.image)));

const pickFile = () => fileInput.value?.click();

const handleFileSelected = async (event: Event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    isUploading.value = true;
    try {
        const presign = await useApi<ApiResponse<{ url: string; path: string; bucket: string; mime_type: string; extension: string }>>(
            `/media/${props.mediaId}/cover/presign-upload`,
            { method: "POST", body: { fileName: file.name } },
        );
        if (!presign?.success || !presign.data) throw new Error(presign?.message);

        const { url, path, bucket, mime_type, extension } = presign.data;
        const upload = await fetch(url, { method: "PUT", body: file, headers: { "Content-Type": mime_type } });
        if (!upload.ok) throw new Error(`Upload failed with ${upload.status}`);

        const saved = await useApi<ApiResponse<unknown>>(`/media/${props.mediaId}/cover`, {
            method: "POST",
            body: { file: { path, bucket, mime_type, extension, size: file.size } },
        });
        if (!saved?.success) throw new Error(saved?.message);

        toast.success(t("media.cover.uploaded"));
        emit("changed");
    } catch (err) {
        console.error("Failed to upload cover:", err);
        toast.error(t("media.cover.upload_failed"));
    } finally {
        isUploading.value = false;
    }
};

const handleRetry = async () => {
    isRetrying.value = true;
    try {
        await useApi<ApiResponse<unknown>>(`/media/${props.mediaId}/cover/retry`, { method: "POST" });
        toast.success(t("media.editor.source_retried"));
        emit("changed");
    } catch (err) {
        toast.error(t("media.editor.edit_failed"), { description: apiErrorMessage(err, t("common.load_error.hint")) });
    } finally {
        isRetrying.value = false;
    }
};

const handleDelete = async () => {
    if (!confirm(t("media.cover.delete_confirm"))) return;
    isDeleting.value = true;
    try {
        const res = await useApi<ApiResponse<unknown>>(`/media/${props.mediaId}/cover/delete`, { method: "POST" });
        if (!res?.success) throw new Error(res?.message);
        toast.success(t("media.cover.deleted"));
        emit("changed");
    } catch (err) {
        console.error("Failed to delete cover:", err);
        toast.error(t("media.cover.delete_failed"));
    } finally {
        isDeleting.value = false;
    }
};

const cardClass = computed(() => (props.isDark ? "border-zinc-800 bg-zinc-900/30" : "border-border bg-card"));
const headingClass = computed(() => (props.isDark ? "text-zinc-300" : "text-foreground"));
const mutedClass = computed(() => (props.isDark ? "text-zinc-400" : "text-muted-foreground"));
const buttonClass = computed(() =>
    props.isDark
        ? "border-zinc-800 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
        : "border-border bg-background text-foreground hover:bg-accent hover:text-foreground shadow-2xs",
);
const emphasisButtonClass = computed(() =>
    props.isDark
        ? "border-zinc-100 bg-zinc-100 text-zinc-950 hover:bg-white"
        : "border-primary bg-primary text-primary-foreground hover:bg-primary/90 shadow-2xs",
);
const dangerButtonClass = computed(() =>
    props.isDark
        ? "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-red-900/60 hover:bg-red-950/30 hover:text-red-400"
        : "border-border bg-background text-muted-foreground hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive shadow-2xs",
);
const calloutClass = (status: string) => {
    if (status === "FAILED") {
        return props.isDark ? "border-zinc-800 bg-red-950/20" : "border-border bg-destructive/4";
    }
    if (status === "PENDING") {
        return props.isDark ? "border-zinc-800 bg-amber-950/20" : "border-border bg-warning/4";
    }
    return props.isDark ? "border-zinc-800 bg-zinc-950/40" : "border-border bg-muted/35";
};
</script>

<template>
    <div v-if="detail" class="space-y-6">
        <!-- Cover: only VIDEO, AUDIO and PDF have one -->
        <section v-if="coverable" class="space-y-2">
            <div class="flex items-baseline justify-between gap-2 px-0.5">
                <h3 class="text-xs font-semibold flex items-center gap-1.5" :class="headingClass">
                    <FileImage class="w-3.5 h-3.5 opacity-70" />
                    {{ $t("media.cover.title") }}
                </h3>
                <p class="text-[11px]" :class="mutedClass">{{ $t("media.cover.desc") }}</p>
            </div>

            <div class="rounded-xl border overflow-hidden" :class="cardClass">
                <div class="flex items-center gap-3 p-3">
                    <div
                        class="size-16 shrink-0 rounded-lg overflow-hidden flex items-center justify-center ring-1 ring-inset"
                        :class="isDark ? 'bg-zinc-950 ring-white/10' : 'bg-muted/50 ring-foreground/10'"
                    >
                        <img
                            v-if="detail.cover"
                            :src="detail.cover.url"
                            :alt="$t('media.cover.title')"
                            class="w-full h-full object-cover"
                        />
                        <ImageOff v-else class="w-4 h-4" :class="isDark ? 'text-zinc-600' : 'text-muted-foreground'" />
                    </div>

                    <div class="flex-1 min-w-0 flex flex-wrap items-center justify-between gap-2">
                        <span v-if="!detail.cover && !coverSource?.error_kind" class="text-xs" :class="mutedClass">
                            {{ $t("media.cover.empty") }}
                        </span>
                        <span v-else class="text-xs font-medium" :class="headingClass">
                            {{ detail.cover ? $t("media.cover.title") : $t("media.editor.status.failed") }}
                        </span>

                        <div class="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                :disabled="isBusy"
                                class="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:scale-[0.96]"
                                :class="buttonClass"
                                @click="pickFile"
                            >
                                <Loader2 v-if="isUploading" class="w-3.5 h-3.5 animate-spin" />
                                <Upload v-else class="w-3.5 h-3.5" />
                                {{ detail.cover ? $t("media.cover.replace") : $t("media.cover.upload") }}
                            </button>
                            <button
                                v-if="detail.cover"
                                type="button"
                                :disabled="isBusy"
                                class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:scale-[0.96]"
                                :class="dangerButtonClass"
                                @click="handleDelete"
                            >
                                <Loader2 v-if="isDeleting" class="w-3.5 h-3.5 animate-spin" />
                                <Trash2 v-else class="w-3.5 h-3.5" />
                                {{ $t("media.cover.delete") }}
                            </button>
                        </div>
                    </div>
                    <input ref="fileInput" type="file" accept="image/*" class="hidden" @change="handleFileSelected" />
                </div>

                <div
                    v-if="coverSource && (coverSource.error_kind || coverSource.last_error)"
                    class="px-3.5 py-3 border-t space-y-2.5"
                    :class="calloutClass(coverSource.status)"
                >
                    <SourceErrorNote
                        v-if="coverSource.error_kind"
                        :status="coverSource.status"
                        :kind="coverSource.error_kind"
                        :is-dark="isDark"
                    />
                    <div v-if="canManualRetry(coverSource.status, coverSource.error_kind)" class="flex flex-wrap items-center gap-1.5">
                        <button
                            type="button"
                            :disabled="isBusy"
                            class="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                            :class="canRetry(coverSource.status, coverSource.error_kind) ? emphasisButtonClass : buttonClass"
                            @click="handleRetry"
                        >
                            <Loader2 v-if="isRetrying" class="w-3.5 h-3.5 animate-spin" />
                            <RotateCcw v-else class="w-3.5 h-3.5" />
                            {{ $t("sync.retry") }}
                        </button>
                    </div>
                    <TechnicalErrorToggle v-if="coverSource.last_error" :error="coverSource.last_error" :is-dark="isDark" />
                </div>
            </div>
        </section>

        <!-- Previews: generated by the system, read-only -->
        <section class="space-y-2">
            <div class="flex items-baseline justify-between gap-2 px-0.5">
                <h3 class="text-xs font-semibold flex items-center gap-1.5" :class="headingClass">
                    <FileImage class="w-3.5 h-3.5 opacity-70" />
                    {{ $t("media.previews.title") }}
                </h3>
                <p class="text-[11px]" :class="mutedClass">{{ $t("media.previews.desc") }}</p>
            </div>

            <div
                v-if="!hasAnyPreview"
                class="rounded-xl border border-dashed px-3.5 py-2.5 flex items-center justify-between text-xs"
                :class="[isDark ? 'border-zinc-800 text-zinc-500' : 'border-border text-muted-foreground']"
            >
                <span>{{ $t("media.previews.missing") }}</span>
                <span class="font-mono text-[11px] tabular-nums">0 / 3</span>
            </div>

            <div v-else class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <figure
                    v-for="size in previewSizes"
                    :key="size.key"
                    class="flex items-center gap-2.5 p-2 rounded-xl border"
                    :class="cardClass"
                >
                    <div
                        class="size-11 shrink-0 rounded-lg overflow-hidden flex items-center justify-center ring-1 ring-inset"
                        :class="isDark ? 'bg-zinc-950 ring-white/10' : 'bg-muted/50 ring-foreground/10'"
                    >
                        <img v-if="size.image" :src="size.image.url" :alt="size.label" class="w-full h-full object-cover" loading="lazy" />
                        <ImageOff v-else class="w-3.5 h-3.5" :class="isDark ? 'text-zinc-700' : 'text-muted-foreground'" />
                    </div>
                    <figcaption class="min-w-0 flex-1">
                        <div class="text-xs font-medium" :class="headingClass">{{ size.label }}</div>
                        <div class="text-[11px] font-mono tabular-nums truncate" :class="mutedClass">
                            {{ size.image ? `${size.image.width}×${size.image.height}` : $t("media.previews.missing") }}
                        </div>
                    </figcaption>
                </figure>
            </div>
        </section>
    </div>
</template>
