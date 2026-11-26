<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
    AudioLines,
    Download,
    ExternalLink,
    FileStack,
    Loader2,
    Plus,
    RotateCcw,
    Shapes,
    Star,
    Subtitles,
    Trash2,
    Upload,
} from "@lucide/vue";
import { toast } from "vue-sonner";
import { apiErrorMessage, useApi } from "@/composables/useApi";
import { useImportStore } from "@/stores/import";
import { useQueryClient } from "@tanstack/vue-query";
import { useDeleteDraftFile, useUploadDraftFile } from "@/queries/drafts";
import { draftKeys } from "@/queries/keys";
import { useActiveLibrary } from "@/queries/libraries";
import { Input } from "@/components/ui/input";
import MediaChangeTypeDialog from "@/components/MediaChangeTypeDialog.vue";
import MediaCoverPanel from "@/components/MediaCoverPanel.vue";
import SourceErrorNote from "@/components/SourceErrorNote.vue";
import TechnicalErrorToggle from "@/components/TechnicalErrorToggle.vue";
import type { ApiResponse } from "@/types/api";
import { MediaType, type MediaCaption, type MediaDetail, type MediaOriginal, type PlaybackAudioTrack } from "@/types/post";
import { formatBytes } from "@/utils/media";
import { canManualRetry, canRetry } from "@/utils/source-errors";

/**
 * Edits what a media is made of: its type, its originals (add, replace, delete, download), its captions (add, replace,
 * rename, set the default, delete), its audio tracks (rename, set the default) and its cover. New files go up as draft
 * files first; the server probes them and refuses a change that leaves the media incomplete. An imported file that
 * failed shows why and the fix for it (docs/failure_handling.zh-Hans.md, 9.2): a retry after a network or server
 * error, a replacement for a file that cannot be read, a type change for a file that is not what the import declared.
 */
const props = withDefaults(defineProps<{ mediaId: string; isDark?: boolean }>(), { isDark: false });

const emit = defineEmits<{
    /** Something the media plays or shows changed. */
    (e: "changed"): void;
    /** The media itself was moved to trash. */
    (e: "trashed"): void;
}>();

const { t } = useI18n();
const importStore = useImportStore();
const queryClient = useQueryClient();
const uploadDraftFile = useUploadDraftFile();
const { mutateAsync: deleteDraftFile } = useDeleteDraftFile();
const { activeLibraryId } = useActiveLibrary();

const detail = ref<MediaDetail | null>(null);
const isLoading = ref(false);
/** The row an action runs on, e.g. `original:<id>`, `caption:new`; one at a time. */
const busyKey = ref<string | null>(null);
const confirmingTrash = ref(false);

const fetchDetail = async () => {
    const mediaId = props.mediaId;
    isLoading.value = true;
    try {
        const res = await useApi<ApiResponse<MediaDetail>>(`/media/detail/${mediaId}`);
        if (mediaId === props.mediaId) detail.value = res?.data ?? null;
    } catch (error) {
        console.error("Failed to fetch media detail:", error);
    } finally {
        isLoading.value = false;
    }
};

watch(
    () => props.mediaId,
    (mediaId) => {
        detail.value = null;
        confirmingTrash.value = false;
        if (mediaId) void fetchDetail();
    },
    { immediate: true },
);

const hasCaptions = computed(() => detail.value?.type === MediaType.VIDEO || detail.value?.type === MediaType.AUDIO);
// Only a video takes a variable number of originals: its video file plus any number of audio-only files.
const canAddOriginal = computed(() => detail.value?.type === MediaType.VIDEO);
const audioTracks = computed(() => detail.value?.playback?.audio_tracks ?? []);

/** Runs one edit, then reloads the media; the server's message explains a refused change. */
const runEdit = async (key: string, action: () => Promise<unknown>, successKey: string) => {
    if (busyKey.value) return;
    busyKey.value = key;
    try {
        await action();
        toast.success(t(successKey));
        await fetchDetail();
        emit("changed");
    } catch (error) {
        toast.error(t("media.editor.edit_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    } finally {
        busyKey.value = null;
    }
};

const post = <T>(path: string, body?: Record<string, unknown>) =>
    useApi<ApiResponse<T>>(`/media/${props.mediaId}${path}`, { method: "POST", ...(body ? { body } : {}) });

/** Uploads a file as a draft file and hands it to `use`; a draft the server refused is removed again. */
const withDraftFile = async (file: File, use: (draftFileId: string) => Promise<unknown>) => {
    const libraryId = activeLibraryId.value;
    if (!libraryId) throw new Error(t("media.editor.no_library"));
    const draft = await uploadDraftFile(libraryId, file);
    importStore.isTrayOpen = false;
    try {
        await use(draft.id);
    } catch (error) {
        await deleteDraftFile(draft.id).catch(() => undefined);
        throw error;
    }
    // The draft file now belongs to the media.
    void queryClient.invalidateQueries({ queryKey: draftKeys.all });
};

// File picking: one hidden input, told what the picked file is for.
const fileInput = ref<HTMLInputElement | null>(null);
const fileAccept = ref("");
let onFilePicked: ((file: File) => void) | null = null;

const pickFile = (accept: string, handler: (file: File) => void) => {
    fileAccept.value = accept;
    onFilePicked = handler;
    // Let the accept attribute update before the picker opens.
    requestAnimationFrame(() => fileInput.value?.click());
};

const handleFilePicked = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) onFilePicked?.(file);
    onFilePicked = null;
};

// --- Originals ---

const originalAccept = computed(() => {
    switch (detail.value?.type) {
        case MediaType.VIDEO:
            return "video/*,audio/*,.mkv,.m4a,.m4s";
        case MediaType.AUDIO:
            return "audio/*,video/mp4,.m4a";
        case MediaType.LIVE_PHOTO:
            return "image/*,video/*,.heic,.heif";
        case MediaType.IMAGE:
            return "image/*,.heic,.heif,.jxl";
        case MediaType.PDF:
            return "application/pdf";
        default:
            return "";
    }
});

const originalKindLabel = (original: MediaOriginal) =>
    original.kind ? t(`media.editor.kinds.${original.kind.toLowerCase()}`) : t("media.editor.kinds.unknown");

const isMainOriginal = (original: MediaOriginal) => Boolean(original.url) && original.url === detail.value?.url;

const addOriginal = () =>
    pickFile(originalAccept.value, (file) =>
        runEdit(
            "original:new",
            () => withDraftFile(file, (id) => post("/originals", { draft_file_id: id })),
            "media.editor.original_added",
        ),
    );

const replaceOriginal = (original: MediaOriginal) =>
    pickFile(originalAccept.value, (file) =>
        runEdit(
            `original:${original.id}`,
            () => withDraftFile(file, (id) => post("/originals", { draft_file_id: id, replaces: original.id })),
            "media.editor.original_replaced",
        ),
    );

const retryOriginal = (original: MediaOriginal) =>
    runEdit(`original:${original.id}`, () => post(`/originals/${original.id}/retry`), "media.editor.source_retried");

const deleteOriginal = (original: MediaOriginal) => {
    if (!confirm(t("media.editor.original_delete_confirm"))) return;
    void runEdit(`original:${original.id}`, () => post(`/originals/${original.id}/delete`), "media.editor.original_deleted");
};

const downloadOriginal = async (original: MediaOriginal) => {
    if (busyKey.value) return;
    busyKey.value = `original:${original.id}`;
    try {
        const res = await useApi<ApiResponse<{ url: string }>>(`/media/${props.mediaId}/originals/${original.id}/download-url`);
        if (!res?.data?.url) throw new Error(res?.message);
        // The URL answers with Content-Disposition: attachment, so the browser saves it without leaving the page.
        const link = document.createElement("a");
        link.href = res.data.url;
        link.rel = "noopener";
        link.click();
    } catch (error) {
        toast.error(t("post_detail.toasts.download_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    } finally {
        busyKey.value = null;
    }
};

// --- Captions and audio tracks: language, label and default ---

interface TrackInfoDraft {
    language: string;
    label: string;
}
const trackInfoDrafts = ref<Record<string, TrackInfoDraft>>({});

watch(detail, (value) => {
    const drafts: Record<string, TrackInfoDraft> = {};
    for (const caption of value?.captions ?? []) drafts[caption.id] = { language: caption.language ?? "", label: caption.label ?? "" };
    for (const track of value?.playback?.audio_tracks ?? [])
        drafts[track.id] = { language: track.language ?? "", label: track.label ?? "" };
    trackInfoDrafts.value = drafts;
});

const infoChanged = (item: MediaCaption | PlaybackAudioTrack) => {
    const draft = trackInfoDrafts.value[item.id];
    return Boolean(draft) && (draft!.language.trim() !== (item.language ?? "") || draft!.label.trim() !== (item.label ?? ""));
};

const infoPatch = (id: string) => {
    const draft = trackInfoDrafts.value[id]!;
    return { language: draft.language.trim() || null, label: draft.label.trim() || null };
};

const addCaption = () =>
    pickFile(".srt,.vtt,.ass", (file) =>
        runEdit("caption:new", () => withDraftFile(file, (id) => post("/captions", { draft_file_id: id })), "media.editor.caption_added"),
    );

const replaceCaption = (caption: MediaCaption) =>
    pickFile(".srt,.vtt,.ass", (file) =>
        runEdit(
            `caption:${caption.id}`,
            () => withDraftFile(file, (id) => post("/captions", { draft_file_id: id, replaces: caption.id })),
            "media.editor.caption_replaced",
        ),
    );

const retryCaption = (caption: MediaCaption) =>
    runEdit(`caption:${caption.id}`, () => post(`/captions/${caption.id}/retry`), "media.editor.source_retried");

const saveCaption = (caption: MediaCaption) =>
    runEdit(`caption:${caption.id}`, () => post(`/captions/${caption.id}/update`, infoPatch(caption.id)), "media.editor.saved");

const toggleDefaultCaption = (caption: MediaCaption) =>
    runEdit(
        `caption:${caption.id}`,
        () => post(`/captions/${caption.id}/update`, { is_default: !caption.is_default }),
        "media.editor.saved",
    );

const deleteCaption = (caption: MediaCaption) => {
    if (!confirm(t("media.editor.caption_delete_confirm"))) return;
    void runEdit(`caption:${caption.id}`, () => post(`/captions/${caption.id}/delete`), "media.editor.caption_deleted");
};

const saveAudioTrack = (track: PlaybackAudioTrack) =>
    runEdit(`audio:${track.id}`, () => post(`/audio-tracks/${track.id}/update`, infoPatch(track.id)), "media.editor.saved");

const makeDefaultAudioTrack = (track: PlaybackAudioTrack) =>
    runEdit(`audio:${track.id}`, () => post(`/audio-tracks/${track.id}/update`, { is_default: true }), "media.editor.saved");

// --- Type ---

const isChangingType = ref(false);
/** The original whose kind did not match, ticked for deletion when the dialog opens from its row. */
const typeChangeOriginalIds = ref<string[]>([]);

const openChangeType = (original?: MediaOriginal) => {
    typeChangeOriginalIds.value = original ? [original.id] : [];
    isChangingType.value = true;
};

const handleDetailChanged = async () => {
    await fetchDetail();
    emit("changed");
};

const trashMedia = async () => {
    if (busyKey.value) return;
    busyKey.value = "media:trash";
    try {
        const res = await useApi<ApiResponse<unknown>>(`/media/trash/${props.mediaId}`, { method: "POST" });
        if (!res?.success) throw new Error(res?.message);
        toast.success(t("media.editor.media_trashed"));
        confirmingTrash.value = false;
        emit("trashed");
    } catch (error) {
        toast.error(t("media.editor.media_trash_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
    } finally {
        busyKey.value = null;
    }
};

const statusClass = (status: string) =>
    status === "FAILED"
        ? props.isDark
            ? "text-red-400"
            : "text-destructive"
        : status === "COMPLETED"
          ? props.isDark
              ? "text-zinc-500"
              : "text-muted-foreground"
          : props.isDark
            ? "text-amber-400"
            : "text-warning";

const rowClass = computed(() => (props.isDark ? "border-zinc-800 bg-zinc-900/30" : "border-border bg-background"));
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
const confirmDangerButtonClass = computed(() =>
    props.isDark
        ? "border-red-800 bg-red-600 text-white hover:bg-red-500"
        : // The colors of Button's destructive variant.
          "border-transparent bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive/60 shadow-2xs",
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
const skeletonBgClass = computed(() => (props.isDark ? "bg-zinc-800" : "bg-muted"));
</script>

<template>
    <div class="space-y-6">
        <input ref="fileInput" type="file" :accept="fileAccept" class="hidden" @change="handleFilePicked" />

        <!-- Structural loading skeleton matching the real form -->
        <div v-if="!detail && isLoading" class="space-y-6 animate-pulse motion-reduce:animate-none">
            <div class="h-11 rounded-xl border p-3 flex items-center justify-between" :class="rowClass">
                <div class="h-3.5 w-24 rounded" :class="skeletonBgClass" />
                <div class="h-7 w-18 rounded-lg" :class="skeletonBgClass" />
            </div>
            <div class="space-y-2">
                <div class="h-3.5 w-16 rounded" :class="skeletonBgClass" />
                <div class="rounded-xl border p-3.5 space-y-2" :class="rowClass">
                    <div class="h-4 w-32 rounded" :class="skeletonBgClass" />
                    <div class="h-3 w-48 rounded" :class="skeletonBgClass" />
                </div>
            </div>
        </div>

        <template v-if="detail">
            <!-- Type -->
            <section class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border" :class="rowClass">
                <div class="flex items-center gap-2 min-w-0">
                    <Shapes class="w-4 h-4 shrink-0 opacity-60" :class="headingClass" />
                    <span class="text-xs" :class="mutedClass">{{ $t("media.editor.type") }}</span>
                    <span class="text-xs font-semibold truncate" :class="isDark ? 'text-zinc-100' : 'text-foreground'">
                        {{ getMediaTypeLabel(detail.type, t) }}
                    </span>
                </div>
                <button
                    type="button"
                    :disabled="!!busyKey"
                    class="h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:scale-[0.96] shrink-0"
                    :class="buttonClass"
                    @click="openChangeType()"
                >
                    {{ $t("media.editor.change_type") }}
                </button>
            </section>
            <MediaChangeTypeDialog
                v-model:open="isChangingType"
                :media="detail"
                :preselected-original-ids="typeChangeOriginalIds"
                @changed="handleDetailChanged"
            />

            <!-- Originals -->
            <section class="space-y-2">
                <div class="flex items-center justify-between gap-2 px-0.5">
                    <h3 class="text-xs font-semibold flex items-center gap-1.5" :class="headingClass">
                        <FileStack class="w-3.5 h-3.5 opacity-70" />
                        {{ $t("media.editor.originals") }}
                    </h3>
                    <button
                        v-if="canAddOriginal"
                        type="button"
                        :disabled="!!busyKey"
                        class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:scale-[0.96]"
                        :class="buttonClass"
                        @click="addOriginal"
                    >
                        <Loader2 v-if="busyKey === 'original:new'" class="w-3.5 h-3.5 animate-spin" />
                        <Plus v-else class="w-3.5 h-3.5" />
                        {{ $t("media.editor.add_audio_file") }}
                    </button>
                </div>

                <ul class="space-y-2.5">
                    <li v-for="original in detail.originals" :key="original.id" class="rounded-xl border overflow-hidden" :class="rowClass">
                        <!-- Header row: file identity & utility actions -->
                        <div class="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-3">
                            <div class="flex-1 min-w-0">
                                <div
                                    class="flex items-center gap-2 text-xs font-semibold"
                                    :class="isDark ? 'text-zinc-100' : 'text-foreground'"
                                >
                                    <span>{{ originalKindLabel(original) }}</span>
                                    <span
                                        v-if="isMainOriginal(original)"
                                        class="px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                                        :class="isDark ? 'bg-zinc-800 text-zinc-300' : 'bg-muted text-muted-foreground'"
                                    >
                                        {{ $t("media.editor.main") }}
                                    </span>
                                </div>
                                <div class="mt-0.5 text-xs truncate" :class="mutedClass">
                                    <span v-if="original.mime_type">{{ original.mime_type }}</span>
                                    <span v-if="original.size !== null">
                                        <span v-if="original.mime_type"> · </span>{{ formatBytes(original.size) }}
                                    </span>
                                    <span
                                        v-if="original.status !== 'COMPLETED' && !original.error_kind"
                                        :class="statusClass(original.status)"
                                    >
                                        <span v-if="original.mime_type || original.size !== null"> · </span
                                        >{{ $t(`media.editor.status.${original.status.toLowerCase()}`) }}
                                    </span>
                                </div>
                            </div>

                            <div class="flex items-center gap-1.5 shrink-0">
                                <Loader2
                                    v-if="busyKey === `original:${original.id}`"
                                    class="w-3.5 h-3.5 animate-spin"
                                    :class="mutedClass"
                                />
                                <button
                                    v-if="original.url"
                                    type="button"
                                    :disabled="!!busyKey"
                                    class="inline-flex items-center justify-center size-7 rounded-lg border text-xs transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                    :class="buttonClass"
                                    :title="$t('post_detail.viewer.download')"
                                    :aria-label="$t('post_detail.viewer.download')"
                                    @click="downloadOriginal(original)"
                                >
                                    <Download class="w-3.5 h-3.5" />
                                </button>
                                <button
                                    type="button"
                                    :disabled="!!busyKey"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                    :class="
                                        original.error_kind === 'UNREADABLE' && original.status === 'FAILED'
                                            ? emphasisButtonClass
                                            : buttonClass
                                    "
                                    @click="replaceOriginal(original)"
                                >
                                    <Upload class="w-3.5 h-3.5" />
                                    {{ $t("media.editor.replace") }}
                                </button>
                                <button
                                    type="button"
                                    :disabled="!!busyKey"
                                    class="inline-flex items-center justify-center size-7 rounded-lg border text-xs transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                    :class="dangerButtonClass"
                                    :title="$t('media.editor.delete')"
                                    :aria-label="$t('media.editor.delete')"
                                    @click="deleteOriginal(original)"
                                >
                                    <Trash2 class="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>

                        <!-- Diagnostic & recovery callout footer -->
                        <div
                            v-if="original.error_kind || original.last_error"
                            class="px-3.5 py-3 border-t space-y-2.5"
                            :class="calloutClass(original.status)"
                        >
                            <SourceErrorNote
                                v-if="original.error_kind"
                                :status="original.status"
                                :kind="original.error_kind"
                                :declared-kind="original.kind"
                                :is-dark="isDark"
                            />
                            <div
                                v-if="
                                    canManualRetry(original.status, original.error_kind) ||
                                    (original.error_kind === 'KIND_MISMATCH' && original.status === 'FAILED') ||
                                    (original.error_kind === 'SOURCE_UNAVAILABLE' && original.status === 'FAILED' && detail.post_url)
                                "
                                class="flex flex-wrap items-center gap-1.5"
                            >
                                <button
                                    v-if="canManualRetry(original.status, original.error_kind)"
                                    type="button"
                                    :disabled="!!busyKey"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                    :class="canRetry(original.status, original.error_kind) ? emphasisButtonClass : buttonClass"
                                    @click="retryOriginal(original)"
                                >
                                    <RotateCcw class="w-3.5 h-3.5" />
                                    {{ $t("sync.retry") }}
                                </button>
                                <button
                                    v-if="original.error_kind === 'KIND_MISMATCH' && original.status === 'FAILED'"
                                    type="button"
                                    :disabled="!!busyKey"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                    :class="emphasisButtonClass"
                                    @click="openChangeType(original)"
                                >
                                    <Shapes class="w-3.5 h-3.5" />
                                    {{ $t("media.editor.change_type") }}
                                </button>
                                <a
                                    v-if="original.error_kind === 'SOURCE_UNAVAILABLE' && original.status === 'FAILED' && detail.post_url"
                                    :href="detail.post_url"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors"
                                    :class="buttonClass"
                                >
                                    <ExternalLink class="w-3.5 h-3.5" />
                                    {{ $t("sync.open_platform") }}
                                </a>
                            </div>
                            <TechnicalErrorToggle v-if="original.last_error" :error="original.last_error" :is-dark="isDark" />
                        </div>
                    </li>
                </ul>
            </section>

            <!-- Audio tracks: only when the media plays more than one -->
            <section v-if="audioTracks.length > 1" class="space-y-2">
                <h3 class="px-0.5 text-xs font-semibold flex items-center gap-1.5" :class="headingClass">
                    <AudioLines class="w-3.5 h-3.5 opacity-70" />
                    {{ $t("media.editor.audio_tracks") }}
                </h3>
                <ul class="space-y-2">
                    <li
                        v-for="track in audioTracks"
                        :key="track.id"
                        class="flex flex-wrap items-center gap-2 p-3 rounded-xl border"
                        :class="rowClass"
                    >
                        <span class="text-xs font-mono tabular-nums shrink-0" :class="mutedClass">
                            {{ track.codec }} · {{ track.channels }}ch
                        </span>
                        <template v-if="trackInfoDrafts[track.id]">
                            <Input
                                v-model="trackInfoDrafts[track.id]!.label"
                                :placeholder="$t('media.editor.label')"
                                :aria-label="$t('media.editor.label')"
                                class="h-7 flex-1 min-w-[120px] text-base md:text-xs"
                            />
                            <Input
                                v-model="trackInfoDrafts[track.id]!.language"
                                :placeholder="$t('media.editor.language')"
                                :aria-label="$t('media.editor.language')"
                                class="h-7 w-20 text-base md:text-xs"
                            />
                        </template>
                        <button
                            v-if="infoChanged(track)"
                            type="button"
                            :disabled="!!busyKey"
                            class="h-7 px-2.5 rounded-lg border text-xs font-medium disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                            :class="emphasisButtonClass"
                            @click="saveAudioTrack(track)"
                        >
                            {{ $t("media.editor.save") }}
                        </button>
                        <button
                            type="button"
                            :disabled="!!busyKey || track.is_default"
                            class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium disabled:cursor-default cursor-pointer active:scale-[0.96]"
                            :class="[buttonClass, track.is_default ? 'opacity-100' : 'disabled:opacity-50']"
                            @click="makeDefaultAudioTrack(track)"
                        >
                            <Loader2 v-if="busyKey === `audio:${track.id}`" class="w-3.5 h-3.5 animate-spin" />
                            <Star
                                v-else
                                class="w-3.5 h-3.5"
                                :class="track.is_default ? ['fill-current', isDark ? 'text-amber-400' : 'text-warning'] : ''"
                            />
                            {{ track.is_default ? $t("media.editor.default") : $t("media.editor.make_default") }}
                        </button>
                    </li>
                </ul>
            </section>

            <!-- Captions -->
            <section v-if="hasCaptions" class="space-y-2">
                <div class="flex items-center justify-between gap-2 px-0.5">
                    <h3 class="text-xs font-semibold flex items-center gap-1.5" :class="headingClass">
                        <Subtitles class="w-3.5 h-3.5 opacity-70" />
                        {{ $t("media.editor.captions") }}
                    </h3>
                    <button
                        type="button"
                        :disabled="!!busyKey"
                        class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer active:scale-[0.96]"
                        :class="buttonClass"
                        @click="addCaption"
                    >
                        <Loader2 v-if="busyKey === 'caption:new'" class="w-3.5 h-3.5 animate-spin" />
                        <Plus v-else class="w-3.5 h-3.5" />
                        {{ $t("media.editor.add_caption") }}
                    </button>
                </div>

                <p
                    v-if="detail.captions.length === 0"
                    class="rounded-xl border border-dashed px-3.5 py-2.5 text-xs"
                    :class="[isDark ? 'border-zinc-800 text-zinc-500' : 'border-border text-muted-foreground']"
                >
                    {{ $t("media.editor.no_captions") }}
                </p>
                <ul v-else class="space-y-2">
                    <li v-for="caption in detail.captions" :key="caption.id" class="rounded-xl border overflow-hidden" :class="rowClass">
                        <div class="flex flex-wrap items-center gap-2 p-3">
                            <template v-if="trackInfoDrafts[caption.id]">
                                <Input
                                    v-model="trackInfoDrafts[caption.id]!.label"
                                    :placeholder="$t('media.editor.label')"
                                    :aria-label="$t('media.editor.label')"
                                    class="h-7 flex-1 min-w-[120px] text-base md:text-xs"
                                />
                                <Input
                                    v-model="trackInfoDrafts[caption.id]!.language"
                                    :placeholder="$t('media.editor.language')"
                                    :aria-label="$t('media.editor.language')"
                                    class="h-7 w-20 text-base md:text-xs"
                                />
                            </template>
                            <span v-if="caption.origin === 'EMBEDDED'" class="text-xs" :class="mutedClass">
                                {{ $t("media.editor.embedded") }}
                            </span>
                            <span
                                v-if="caption.status !== 'COMPLETED' && !caption.error_kind"
                                class="text-xs"
                                :class="statusClass(caption.status)"
                            >
                                {{ $t(`media.editor.status.${caption.status.toLowerCase()}`) }}
                            </span>
                            <button
                                v-if="infoChanged(caption)"
                                type="button"
                                :disabled="!!busyKey"
                                class="h-7 px-2.5 rounded-lg border text-xs font-medium disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                :class="emphasisButtonClass"
                                @click="saveCaption(caption)"
                            >
                                {{ $t("media.editor.save") }}
                            </button>
                            <button
                                type="button"
                                :disabled="!!busyKey"
                                class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                :class="buttonClass"
                                :aria-pressed="caption.is_default"
                                @click="toggleDefaultCaption(caption)"
                            >
                                <Loader2 v-if="busyKey === `caption:${caption.id}`" class="w-3.5 h-3.5 animate-spin" />
                                <Star
                                    v-else
                                    class="w-3.5 h-3.5"
                                    :class="caption.is_default ? ['fill-current', isDark ? 'text-amber-400' : 'text-warning'] : ''"
                                />
                                {{ caption.is_default ? $t("media.editor.default") : $t("media.editor.make_default") }}
                            </button>
                            <button
                                v-if="caption.origin === 'FILE'"
                                type="button"
                                :disabled="!!busyKey"
                                class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                :class="
                                    caption.error_kind === 'UNREADABLE' && caption.status === 'FAILED' ? emphasisButtonClass : buttonClass
                                "
                                @click="replaceCaption(caption)"
                            >
                                <Upload class="w-3.5 h-3.5" />
                                {{ $t("media.editor.replace") }}
                            </button>
                            <button
                                type="button"
                                :disabled="!!busyKey"
                                class="inline-flex items-center justify-center size-7 rounded-lg border transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                :class="dangerButtonClass"
                                :title="$t('media.editor.delete')"
                                :aria-label="$t('media.editor.delete')"
                                @click="deleteCaption(caption)"
                            >
                                <Trash2 class="w-3.5 h-3.5" />
                            </button>
                        </div>

                        <div
                            v-if="caption.error_kind || caption.last_error"
                            class="px-3.5 py-3 border-t space-y-2.5"
                            :class="calloutClass(caption.status)"
                        >
                            <SourceErrorNote
                                v-if="caption.error_kind"
                                :status="caption.status"
                                :kind="caption.error_kind"
                                :is-dark="isDark"
                            />
                            <div v-if="canManualRetry(caption.status, caption.error_kind)" class="flex flex-wrap items-center gap-1.5">
                                <button
                                    type="button"
                                    :disabled="!!busyKey"
                                    class="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                                    :class="canRetry(caption.status, caption.error_kind) ? emphasisButtonClass : buttonClass"
                                    @click="retryCaption(caption)"
                                >
                                    <RotateCcw class="w-3.5 h-3.5" />
                                    {{ $t("sync.retry") }}
                                </button>
                            </div>
                            <TechnicalErrorToggle v-if="caption.last_error" :error="caption.last_error" :is-dark="isDark" />
                        </div>
                    </li>
                </ul>
            </section>
        </template>

        <MediaCoverPanel :media-id="mediaId" :detail="detail" :is-dark="isDark" @changed="handleDetailChanged" />

        <section v-if="detail" class="pt-4 border-t" :class="isDark ? 'border-zinc-800' : 'border-border'">
            <div
                v-if="confirmingTrash"
                class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border"
                :class="isDark ? 'border-red-900/50 bg-red-950/20' : 'border-destructive/24 bg-destructive/4'"
            >
                <p class="text-xs leading-relaxed" :class="isDark ? 'text-zinc-300' : 'text-foreground'">
                    {{ $t("media.editor.trash_media_desc") }}
                </p>
                <div class="flex items-center gap-1.5 shrink-0">
                    <button
                        type="button"
                        :disabled="!!busyKey"
                        class="h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                        :class="buttonClass"
                        @click="confirmingTrash = false"
                    >
                        {{ $t("media.editor.cancel") }}
                    </button>
                    <button
                        type="button"
                        :disabled="!!busyKey"
                        class="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                        :class="confirmDangerButtonClass"
                        @click="trashMedia"
                    >
                        <Loader2 v-if="busyKey === 'media:trash'" class="w-3.5 h-3.5 animate-spin" />
                        <Trash2 v-else class="w-3.5 h-3.5" />
                        {{ $t("media.editor.trash_media") }}
                    </button>
                </div>
            </div>
            <div v-else class="flex justify-end">
                <button
                    type="button"
                    :disabled="!!busyKey"
                    class="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer active:scale-[0.96]"
                    :class="dangerButtonClass"
                    @click="confirmingTrash = true"
                >
                    <Trash2 class="w-3.5 h-3.5" />
                    {{ $t("media.editor.trash_media") }}
                </button>
            </div>
        </section>
    </div>
</template>
