<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from "vue";
import { useCommitMedia, useDeleteDraftFile, useDraftFilesQuery, useUploadDraftFile, type DraftFileItem } from "@/queries/drafts";
import { useActiveLibrary } from "@/queries/libraries";
import PageHeader from "@/components/PageHeader.vue";
import { useMultiSelectModifier } from "@/composables/useMultiSelectModifier";
import DraftMergeDialog from "@/components/DraftMergeDialog.vue";
import LocalTime from "@/components/LocalTime.vue";
import HeicImage from "@/components/HeicImage.vue";
import { isHeic } from "@/utils/heic-decoder";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
    FolderPlus,
    Upload,
    RotateCcw,
    Search,
    LayoutGrid,
    List,
    FileDown,
    Layers,
    Trash2,
    Eye,
    X,
    File,
    Video,
    Music,
    FileText,
    AlertTriangle,
    Loader2,
} from "@lucide/vue";
import {
    buildMediaDraft,
    FileCategory,
    getCompatibleMediaTypes,
    getFileCategories,
    guessMediaType,
    toDraftFileConfig,
} from "@/utils/draft-media-rules";
import { apiErrorMessage } from "@/composables/useApi";
import { formatBytes } from "@/utils/media";
import { toast } from "vue-sonner";

const { t } = useI18n();
useHead({ title: () => t("draft_box.title") });
const { isMultiSelectClick } = useMultiSelectModifier();

const { activeLibraryId: libraryId, activeLibrary } = useActiveLibrary();
const draftFilesQuery = useDraftFilesQuery();
const { draftFiles, isLoading: isLoadingDrafts, isLoadingError: isDraftsLoadError, refetch: refetchDrafts } = draftFilesQuery;
useServerPrefetch(draftFilesQuery);
const uploadDraftFile = useUploadDraftFile();
const { mutateAsync: deleteDraftFile } = useDeleteDraftFile();
const { mutateAsync: commitMedia } = useCommitMedia();
// The library (unless it is the default one) and the drafts' total size.
const subtitleText = computed(() => {
    const name = activeLibrary.value?.name;
    const library = name && name !== "Default Library" ? name : "";
    const size = totalStorageBytes.value > 0 ? formatBytes(totalStorageBytes.value) : "";
    return [library, size].filter(Boolean).join(" · ");
});

// View mode: grid or table
const viewMode = ref<"grid" | "table">("grid");
const searchQuery = ref("");
const isCardDragActive = ref(false);

// Category filter tabs
const selectedCategory = ref<"all" | "image" | "video" | "audio" | "subtitle">("all");

function getFileCategory(mime?: string | null, name?: string): "image" | "video" | "audio" | "subtitle" | "other" {
    const m = (mime || "").toLowerCase();
    const n = (name || "").toLowerCase();
    if (
        m.startsWith("image/") ||
        n.endsWith(".jpg") ||
        n.endsWith(".jpeg") ||
        n.endsWith(".png") ||
        n.endsWith(".webp") ||
        n.endsWith(".avif") ||
        n.endsWith(".heic") ||
        n.endsWith(".heif")
    ) {
        return "image";
    }
    if (m.startsWith("video/") || n.endsWith(".mp4") || n.endsWith(".mov") || n.endsWith(".webm") || n.endsWith(".m4s")) {
        return "video";
    }
    if (
        m.startsWith("audio/") ||
        n.endsWith(".mp3") ||
        n.endsWith(".flac") ||
        n.endsWith(".wav") ||
        n.endsWith(".m4a") ||
        n.endsWith(".ogg")
    ) {
        return "audio";
    }
    if (n.endsWith(".srt") || n.endsWith(".vtt") || n.endsWith(".ass")) {
        return "subtitle";
    }
    return "other";
}

const categoryFilters = computed(() => [
    { key: "all" as const, label: t("draft_box.filters.all", "全部") },
    { key: "image" as const, label: t("draft_box.filters.image", "图片") },
    { key: "video" as const, label: t("draft_box.filters.video", "视频") },
    { key: "audio" as const, label: t("draft_box.filters.audio", "音频") },
    { key: "subtitle" as const, label: t("draft_box.filters.subtitle", "字幕") },
]);

const categoryCounts = computed(() => {
    const counts = { all: 0, image: 0, video: 0, audio: 0, subtitle: 0, other: 0 };
    for (const f of draftFiles.value) {
        counts.all++;
        const cat = getFileCategory(f.mime_type, f.name);
        if (cat in counts) {
            counts[cat as keyof typeof counts]++;
        } else {
            counts.other++;
        }
    }
    return counts;
});

// Selection State
const selectedFileIds = ref<string[]>([]);
const lastSelectedIndex = ref<number>(-1);

// Dialog States
const isMergeDialogOpen = ref(false);
const isDeleteDialogOpen = ref(false);
const itemToDelete = ref<DraftFileItem | null>(null);
const isBatchDelete = ref(false);
const isDeleting = ref(false);

const isPreviewOpen = ref(false);
const previewItem = ref<DraftFileItem | null>(null);

// Hidden file input
const fileInputRef = ref<HTMLInputElement | null>(null);

function triggerFileSelect() {
    fileInputRef.value?.click();
}

async function handleFileSelect(e: Event) {
    const target = e.target as HTMLInputElement;
    const files = target.files;
    if (files && files.length > 0 && libraryId.value) {
        await uploadFiles(files);
        target.value = "";
    }
}

async function uploadFiles(files: FileList) {
    if (!libraryId.value) return;
    const fileArray = Array.from(files);
    for (const file of fileArray) {
        try {
            await uploadDraftFile(libraryId.value, file);
        } catch (err) {
            console.error(`Upload error for ${file.name}:`, err);
        }
    }
}

// Drag & drop
let dragCounter = 0;
function handleCardDragEnter(e: DragEvent) {
    e.preventDefault();
    dragCounter++;
    if (dragCounter === 1) isCardDragActive.value = true;
}
function handleCardDragLeave(e: DragEvent) {
    e.preventDefault();
    dragCounter--;
    if (dragCounter === 0) isCardDragActive.value = false;
}
function handleCardDragOver(e: DragEvent) {
    e.preventDefault();
}
async function handleCardDrop(e: DragEvent) {
    e.preventDefault();
    dragCounter = 0;
    isCardDragActive.value = false;
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
        await uploadFiles(files);
    }
}

// Filtered items
const filteredDraftFiles = computed(() => {
    let list = draftFiles.value;
    if (selectedCategory.value !== "all") {
        list = list.filter((f) => getFileCategory(f.mime_type, f.name) === selectedCategory.value);
    }
    if (searchQuery.value.trim()) {
        const q = searchQuery.value.toLowerCase().trim();
        list = list.filter((f) => f.name.toLowerCase().includes(q) || f.mime_type?.toLowerCase().includes(q));
    }
    return list;
});

// Storage stats
const totalStorageBytes = computed(() => {
    return draftFiles.value.reduce((acc, curr) => acc + (curr.size || 0), 0);
});

const selectedDraftFiles = computed(() => {
    return draftFiles.value.filter((d) => selectedFileIds.value.includes(d.id));
});

const totalSelectedBytes = computed(() => {
    return selectedDraftFiles.value.reduce((acc, curr) => acc + (curr.size || 0), 0);
});

const isAllSelected = computed(() => {
    return filteredDraftFiles.value.length > 0 && filteredDraftFiles.value.every((f) => selectedFileIds.value.includes(f.id));
});

function isFileSelected(id: string): boolean {
    return selectedFileIds.value.includes(id);
}

const DRAFT_TIME_FORMAT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };

// Selection handlers
function toggleFileSelection(id: string, index?: number) {
    const idx = selectedFileIds.value.indexOf(id);
    if (idx === -1) {
        selectedFileIds.value.push(id);
    } else {
        selectedFileIds.value.splice(idx, 1);
    }
    if (index !== undefined) {
        lastSelectedIndex.value = index;
    }
}

function handleRangeSelect(targetIndex: number) {
    if (lastSelectedIndex.value === -1 || lastSelectedIndex.value === targetIndex) {
        const file = filteredDraftFiles.value[targetIndex];
        if (file) toggleFileSelection(file.id, targetIndex);
        return;
    }

    const start = Math.min(lastSelectedIndex.value, targetIndex);
    const end = Math.max(lastSelectedIndex.value, targetIndex);
    const rangeFiles = filteredDraftFiles.value.slice(start, end + 1);

    const newIds = new Set(selectedFileIds.value);
    for (const f of rangeFiles) {
        newIds.add(f.id);
    }
    selectedFileIds.value = Array.from(newIds);
    lastSelectedIndex.value = targetIndex;
}

function handleCardClick(file: DraftFileItem, index: number, event: MouseEvent) {
    if (event.shiftKey && lastSelectedIndex.value !== -1) {
        event.preventDefault();
        handleRangeSelect(index);
        return;
    }

    if (isMultiSelectClick(event)) {
        event.preventDefault();
        toggleFileSelection(file.id, index);
        return;
    }

    toggleFileSelection(file.id, index);
}

function toggleSelectAll() {
    if (isAllSelected.value) {
        selectedFileIds.value = [];
        lastSelectedIndex.value = -1;
    } else {
        selectedFileIds.value = filteredDraftFiles.value.map((f) => f.id);
    }
}

function clearSelection() {
    selectedFileIds.value = [];
    lastSelectedIndex.value = -1;
}

function handleCanvasClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("[data-draft-card]") || target.closest("button") || target.closest("input") || target.closest("table")) {
        return;
    }
    clearSelection();
}

/** The media a single draft file makes on its own, titled after the file. */
function singleFileDraft(draft: DraftFileItem) {
    const title = draft.name.substring(0, draft.name.lastIndexOf(".")) || draft.name;
    return buildMediaDraft(title, guessMediaType([draft])!, [toDraftFileConfig(draft)]);
}

/** Why a file cannot become a media on its own, as a toast; null when it can. */
function singleFileProblem(draft: DraftFileItem): { title: string; description: string } | null {
    const categories = getFileCategories(draft.name, draft.mime_type);
    if (categories.length === 0) {
        return {
            title: t("draft_box.toasts.unsupported_file"),
            description: t("draft_box.toasts.unsupported_file_desc", { name: draft.name }),
        };
    }
    if (categories.includes(FileCategory.SUBTITLE)) {
        return {
            title: t("draft_box.toasts.subtitle_cannot_standalone"),
            description: t("draft_box.toasts.subtitle_cannot_standalone_desc"),
        };
    }
    return null;
}

// Commit single
async function handleCommitSingle(draft: DraftFileItem) {
    if (!libraryId.value) return;
    const problem = singleFileProblem(draft);
    if (problem) {
        toast.warning(problem.title, { description: problem.description });
        return;
    }

    try {
        await commitMedia({ libraryId: libraryId.value, mediaDrafts: [singleFileDraft(draft)] });
        selectedFileIds.value = selectedFileIds.value.filter((id) => id !== draft.id);
        toast.success(t("draft_box.toasts.import_success", { count: 1 }));
    } catch (e: unknown) {
        toast.error(t("draft_box.toasts.commit_failed"), { description: apiErrorMessage(e, t("common.load_error.hint")) });
    }
}

// Commit separate
async function handleCommitSeparate() {
    if (selectedFileIds.value.length === 0 || !libraryId.value) return;
    const drafts = [...selectedDraftFiles.value];

    for (const draft of drafts) {
        const problem = singleFileProblem(draft);
        if (problem) {
            toast.warning(problem.title, { description: problem.description });
            return;
        }
    }

    const ambiguous = drafts.find((d) => getCompatibleMediaTypes([d]).length > 1);
    if (ambiguous) {
        toast.warning(t("draft_box.toasts.choose_media_type"), {
            description: t("draft_box.toasts.choose_media_type_desc", { name: ambiguous.name }),
        });
        return;
    }

    try {
        await commitMedia({ libraryId: libraryId.value, mediaDrafts: drafts.map(singleFileDraft) });
        clearSelection();
        toast.success(t("draft_box.toasts.import_success", { count: drafts.length }));
    } catch (e: unknown) {
        toast.error(t("draft_box.toasts.commit_failed"), { description: apiErrorMessage(e, t("common.load_error.hint")) });
    }
}

// Merge dialog
function openMergeSetup() {
    if (selectedFileIds.value.length < 2) {
        toast.info(t("draft_box.toasts.choose_media_type"), {
            description: t("draft_box.toasts.select_two_to_merge"),
        });
        return;
    }
    isMergeDialogOpen.value = true;
}

// Delete handlers
function openSingleDeleteConfirm(item: DraftFileItem) {
    itemToDelete.value = item;
    isBatchDelete.value = false;
    isDeleteDialogOpen.value = true;
}

function openBatchDeleteConfirm() {
    if (selectedFileIds.value.length === 0) return;
    itemToDelete.value = null;
    isBatchDelete.value = true;
    isDeleteDialogOpen.value = true;
}

async function confirmDelete() {
    if (!libraryId.value) return;
    isDeleting.value = true;

    try {
        if (isBatchDelete.value) {
            const idsToDelete = [...selectedFileIds.value];
            await Promise.all(idsToDelete.map((id) => deleteDraftFile(id)));
            clearSelection();
            toast.success(t("draft_box.toasts.delete_files_success"));
        } else if (itemToDelete.value) {
            const id = itemToDelete.value.id;
            await deleteDraftFile(id);
            selectedFileIds.value = selectedFileIds.value.filter((i) => i !== id);
            toast.success(t("draft_box.toasts.delete_files_success"));
        }
        isDeleteDialogOpen.value = false;
    } catch (e: unknown) {
        toast.error(t("draft_box.toasts.delete_files_failed"), { description: apiErrorMessage(e, t("common.load_error.hint")) });
    } finally {
        isDeleting.value = false;
    }
}

function openPreview(item: DraftFileItem) {
    previewItem.value = item;
    isPreviewOpen.value = true;
}

/** Only the user's refresh spins the button: a background refetch can start while the page hydrates, which the server never rendered. */
const refreshing = ref(false);
async function handleRefresh() {
    refreshing.value = true;
    try {
        await draftFilesQuery.refetch();
    } finally {
        refreshing.value = false;
    }
}

function handleKeydown(e: KeyboardEvent) {
    if (isPreviewOpen.value || isMergeDialogOpen.value || isDeleteDialogOpen.value) return;

    if (e.key === "Escape") {
        if (selectedFileIds.value.length > 0) {
            clearSelection();
        }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
        const target = e.target as HTMLElement;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        e.preventDefault();
        toggleSelectAll();
    } else if (e.code === "Space") {
        const target = e.target as HTMLElement;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        if (selectedDraftFiles.value.length >= 1 && selectedDraftFiles.value[0]) {
            e.preventDefault();
            openPreview(selectedDraftFiles.value[0]);
        }
    }
}

onMounted(() => {
    window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
    window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
    <!-- Hidden file input for manual upload -->
    <input type="file" ref="fileInputRef" multiple class="hidden" @change="handleFileSelect" />

    <div class="h-full flex flex-col bg-background overflow-hidden font-sans select-none">
        <!-- Top Navigation Header (Strictly matching tags.vue & trash.vue) -->
        <PageHeader :title="$t('draft_box.title')" :count="draftFiles.length" :subtitle="subtitleText">
            <div class="relative min-w-24 flex-1 sm:max-w-64">
                <Search class="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                    v-model="searchQuery"
                    type="text"
                    :aria-label="$t('draft_box.search_placeholder')"
                    :placeholder="$t('draft_box.search_placeholder')"
                    class="pl-8 pr-9 h-9 w-full bg-muted/50 hover:bg-accent/50 focus:bg-background text-base md:text-xs rounded-lg border focus:ring-1 focus:ring-ring transition-[color,background-color,border-color,box-shadow] duration-200 placeholder:text-muted-foreground text-foreground"
                />
                <Button
                    v-if="searchQuery"
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="absolute right-0.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    :aria-label="$t('common.clear_search')"
                    @click="searchQuery = ''"
                >
                    <X class="size-3.5" />
                </Button>
            </div>

            <Button
                variant="outline"
                size="icon"
                class="shrink-0"
                :title="$t('draft_box.refresh')"
                :aria-label="$t('draft_box.refresh')"
                @click="handleRefresh"
            >
                <RotateCcw :class="refreshing ? 'animate-spin' : ''" />
            </Button>

            <Button class="shrink-0" @click="triggerFileSelect">
                <Upload />
                <span class="sr-only sm:not-sr-only">{{ $t("draft_box.choose_files_btn") }}</span>
            </Button>
        </PageHeader>

        <!-- Main Workplace (Seamless Split-Pane) -->
        <div
            class="flex-1 bg-background overflow-hidden flex flex-col min-w-0 min-h-0 relative"
            @dragenter="handleCardDragEnter"
            @dragleave="handleCardDragLeave"
            @dragover="handleCardDragOver"
            @drop="handleCardDrop"
        >
            <!-- Drag & Drop In-Card Overlay -->
            <div
                v-if="isCardDragActive"
                class="absolute inset-0 z-30 bg-primary/10 backdrop-blur-[2px] border-2 border-dashed border-primary rounded-2xl flex flex-col items-center justify-center pointer-events-none"
            >
                <div class="p-6 bg-popover rounded-2xl shadow-xl flex flex-col items-center gap-2">
                    <Upload class="w-8 h-8 text-foreground animate-bounce" />
                    <p class="font-semibold text-sm text-foreground">{{ $t("draft_box.drop_title") }}</p>
                </div>
            </div>

            <!-- Unified Card Toolbar Strip -->
            <!-- State A: Browsing Mode (Full width for category tabs + select-all / view switcher) -->
            <div
                v-if="selectedFileIds.length === 0"
                class="px-4 sm:px-6 min-h-12 border-b bg-background flex flex-wrap items-center justify-between gap-x-4 shrink-0 select-none"
            >
                <Tabs
                    :model-value="selectedCategory"
                    class="h-12 max-w-full min-w-0"
                    @update:model-value="selectedCategory = $event as typeof selectedCategory"
                >
                    <TabsList variant="line" class="w-full">
                        <TabsTrigger v-for="cat in categoryFilters" :key="cat.key" :value="cat.key">
                            <span>{{ cat.label }}</span>
                            <span
                                class="rounded-full bg-muted px-1.5 py-0.5 text-xs font-semibold tabular-nums"
                                :class="selectedCategory === cat.key ? 'text-foreground' : 'text-muted-foreground'"
                            >
                                {{ categoryCounts[cat.key] }}
                            </span>
                        </TabsTrigger>
                    </TabsList>
                </Tabs>

                <!-- Right: Select All & View Switcher -->
                <div class="flex items-center gap-3 sm:gap-4 shrink-0 py-1.5 text-xs font-semibold">
                    <div
                        v-if="filteredDraftFiles.length > 0"
                        class="flex items-center gap-2 select-none cursor-pointer group whitespace-nowrap"
                        @click="toggleSelectAll"
                    >
                        <Checkbox :model-value="false" :aria-label="$t('draft_box.select_all_btn')" class="w-4 h-4 pointer-events-none" />
                        <span
                            class="text-xs sm:text-sm font-medium text-muted-foreground group-hover:text-foreground transition-colors whitespace-nowrap"
                        >
                            {{ $t("draft_box.select_all_btn") }}
                        </span>
                    </div>

                    <div v-if="filteredDraftFiles.length > 0" class="h-3.5 w-px bg-border hidden sm:block" />

                    <!-- View Switcher -->
                    <div class="flex items-center bg-muted p-0.5 rounded-lg border">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="cursor-pointer"
                            :class="
                                viewMode === 'grid'
                                    ? 'bg-background text-foreground shadow-2xs hover:bg-background dark:hover:bg-background'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                            :title="$t('grid.layout_grid')"
                            :aria-label="$t('grid.layout_grid')"
                            :aria-pressed="viewMode === 'grid'"
                            @click="viewMode = 'grid'"
                        >
                            <LayoutGrid aria-hidden="true" />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="cursor-pointer"
                            :class="
                                viewMode === 'table'
                                    ? 'bg-background text-foreground shadow-2xs hover:bg-background dark:hover:bg-background'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                            :title="$t('grid.layout_list')"
                            :aria-label="$t('grid.layout_list')"
                            :aria-pressed="viewMode === 'table'"
                            @click="viewMode = 'table'"
                        >
                            <List aria-hidden="true" />
                        </Button>
                    </div>
                </div>
            </div>

            <!-- State B: Selection Action Bar (Dedicated full row, calm, spacious, zero text wrapping) -->
            <div
                v-else
                class="px-4 sm:px-6 h-12 border-b bg-muted/45 flex items-center justify-between gap-4 shrink-0 select-none animate-in fade-in duration-150"
            >
                <!-- Left: Cancel X, Checkbox, Selection Count -->
                <div class="flex items-center gap-2.5 min-w-0">
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        class="shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
                        :title="$t('draft_box.unselect_all_btn') + ' (Esc)'"
                        :aria-label="$t('draft_box.unselect_all_btn')"
                        @click="clearSelection"
                    >
                        <X />
                    </Button>

                    <div class="flex items-center gap-2 select-none cursor-pointer whitespace-nowrap" @click="toggleSelectAll">
                        <Checkbox
                            :model-value="isAllSelected ? true : 'indeterminate'"
                            :aria-label="$t('draft_box.select_all_btn')"
                            class="w-4 h-4 pointer-events-none"
                        />
                        <span class="text-xs sm:text-sm font-bold text-foreground tabular-nums whitespace-nowrap">
                            {{ $t("draft_box.selected_items_count", { count: selectedFileIds.length }) }}
                        </span>
                        <span
                            v-if="totalSelectedBytes > 0"
                            class="text-xs text-muted-foreground font-mono tabular-nums whitespace-nowrap hidden sm:inline"
                        >
                            ({{ formatBytes(totalSelectedBytes) }})
                        </span>
                    </div>
                </div>

                <!-- Right: Context Action Buttons -->
                <div class="flex items-center gap-2 shrink-0">
                    <!-- Single item selected -->
                    <template v-if="selectedFileIds.length === 1 && selectedDraftFiles[0]">
                        <Button
                            variant="outline"
                            size="sm"
                            class="h-8 px-3 text-xs border-border bg-background hover:bg-accent text-foreground font-medium cursor-pointer shadow-2xs gap-1.5"
                            @click="openPreview(selectedDraftFiles[0])"
                        >
                            <Eye class="w-3.5 h-3.5 text-muted-foreground" />
                            <span>{{ $t("draft_box.preview") }}</span>
                        </Button>

                        <Button
                            size="sm"
                            class="h-8 px-3.5 text-xs font-medium gap-1.5 cursor-pointer shadow-xs active:scale-[0.96]"
                            @click="handleCommitSingle(selectedDraftFiles[0])"
                        >
                            <FileDown class="w-3.5 h-3.5" />
                            <span>{{ $t("draft_box.quick_import") }}</span>
                        </Button>

                        <Button
                            variant="outline"
                            size="sm"
                            class="h-8 px-2.5 text-xs border-border bg-background hover:border-destructive/30 hover:bg-destructive/10 text-muted-foreground hover:text-destructive font-medium gap-1.5 cursor-pointer shadow-2xs"
                            @click="openSingleDeleteConfirm(selectedDraftFiles[0])"
                        >
                            <Trash2 class="w-3.5 h-3.5" />
                            <span class="hidden sm:inline">{{ $t("draft_box.delete_btn") }}</span>
                        </Button>
                    </template>

                    <!-- Multiple items selected (>= 2) -->
                    <template v-else-if="selectedFileIds.length >= 2">
                        <Button
                            variant="outline"
                            size="sm"
                            class="h-8 px-3 text-xs border-border bg-background hover:bg-accent text-foreground font-medium cursor-pointer shadow-2xs gap-1.5"
                            :title="$t('draft_box.merge_files_tooltip')"
                            @click="openMergeSetup"
                        >
                            <Layers class="w-3.5 h-3.5 text-muted-foreground" />
                            <span>{{ $t("draft_box.merge_files_btn") }}</span>
                        </Button>

                        <Button
                            size="sm"
                            class="h-8 px-3.5 text-xs font-medium gap-1.5 cursor-pointer shadow-xs active:scale-[0.96]"
                            :title="$t('draft_box.import_separately_tooltip')"
                            @click="handleCommitSeparate"
                        >
                            <FileDown class="w-3.5 h-3.5" />
                            <span>{{ $t("draft_box.import_separately_btn") }}</span>
                        </Button>

                        <Button
                            variant="outline"
                            size="sm"
                            class="h-8 px-2.5 text-xs border-border bg-background hover:border-destructive/30 hover:bg-destructive/10 text-muted-foreground hover:text-destructive font-medium gap-1.5 cursor-pointer shadow-2xs"
                            :title="$t('draft_box.delete_tooltip')"
                            @click="openBatchDeleteConfirm"
                        >
                            <Trash2 class="w-3.5 h-3.5" />
                            <span class="hidden sm:inline">{{ $t("draft_box.delete_btn") }}</span>
                        </Button>
                    </template>

                    <div class="h-3.5 w-px bg-muted mx-1 hidden sm:block" />

                    <!-- View Switcher -->
                    <div class="flex items-center bg-muted p-0.5 rounded-lg border">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="cursor-pointer"
                            :class="
                                viewMode === 'grid'
                                    ? 'bg-background text-foreground shadow-2xs hover:bg-background dark:hover:bg-background'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                            :title="$t('grid.layout_grid')"
                            :aria-label="$t('grid.layout_grid')"
                            :aria-pressed="viewMode === 'grid'"
                            @click="viewMode = 'grid'"
                        >
                            <LayoutGrid aria-hidden="true" />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="cursor-pointer"
                            :class="
                                viewMode === 'table'
                                    ? 'bg-background text-foreground shadow-2xs hover:bg-background dark:hover:bg-background'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                            :title="$t('grid.layout_list')"
                            :aria-label="$t('grid.layout_list')"
                            :aria-pressed="viewMode === 'table'"
                            @click="viewMode = 'table'"
                        >
                            <List aria-hidden="true" />
                        </Button>
                    </div>
                </div>
            </div>

            <!-- Main Content Area: Grid or Table -->
            <div class="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 bg-background" @click="handleCanvasClick">
                <!-- 1. Skeleton Loading -->
                <div v-if="isLoadingDrafts" class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4 sm:gap-5">
                    <div v-for="i in 12" :key="i" class="bg-card rounded-xl p-2.5 border shadow-xs flex flex-col gap-2 animate-pulse">
                        <div class="aspect-4/3 bg-muted rounded-lg w-full" />
                        <div class="space-y-1.5 mt-1">
                            <div class="h-3 bg-muted rounded w-3/4" />
                            <div class="h-2.5 bg-muted rounded w-1/2" />
                        </div>
                    </div>
                </div>

                <LoadError v-else-if="isDraftsLoadError" :message="$t('common.load_error.drafts')" @retry="refetchDrafts()" />

                <!-- 2. Empty State -->
                <div
                    v-else-if="filteredDraftFiles.length === 0"
                    class="h-full min-h-[380px] flex flex-col items-center justify-center p-8 text-center"
                >
                    <div
                        class="w-14 h-14 rounded-2xl bg-muted/50 border shadow-xs flex items-center justify-center text-muted-foreground mb-3"
                    >
                        <FolderPlus class="w-6 h-6 text-muted-foreground stroke-[1.5]" />
                    </div>

                    <div v-if="searchQuery">
                        <h2 class="text-sm font-semibold text-foreground tracking-tight">{{ $t("draft_box.search_empty") }}</h2>
                        <p class="text-xs text-muted-foreground mt-1 max-w-xs leading-relaxed">“{{ searchQuery }}”</p>
                        <Button size="sm" variant="outline" class="mt-4 text-xs" @click="searchQuery = ''">{{
                            $t("draft_box.clear_search")
                        }}</Button>
                    </div>

                    <div v-else class="flex flex-col items-center">
                        <h2 class="text-sm font-semibold text-foreground tracking-tight">
                            {{ $t("draft_box.empty") }}
                        </h2>
                        <p class="text-xs text-muted-foreground mt-1 max-w-sm leading-relaxed">
                            {{ $t("draft_box.empty_desc") }}
                        </p>
                        <Button size="sm" class="mt-4 gap-1.5 text-xs cursor-pointer shadow-xs active:scale-95" @click="triggerFileSelect">
                            <Upload class="w-3.5 h-3.5" />
                            <span>{{ $t("draft_box.choose_files_btn") }}</span>
                        </Button>
                    </div>
                </div>

                <!-- 3. Grid View Mode (Pure Media, Zero Overlays on Images, Robust Proportions) -->
                <div
                    v-else-if="viewMode === 'grid'"
                    class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4 sm:gap-5"
                    @click.self="clearSelection"
                >
                    <ContextMenu v-for="(file, index) in filteredDraftFiles" :key="file.id">
                        <ContextMenuTrigger as-child>
                            <div
                                data-draft-card
                                class="group relative bg-card rounded-xl p-2 border transition-[background-color,border-color,box-shadow] duration-150 flex flex-col cursor-pointer select-none"
                                :class="[
                                    isFileSelected(file.id)
                                        ? 'ring-2 ring-primary border-primary bg-muted/20 shadow-xs'
                                        : 'border-border hover:border-foreground/20 hover:shadow-xs',
                                ]"
                                @click="handleCardClick(file, index, $event)"
                                @dblclick="openPreview(file)"
                            >
                                <!-- Top-Left Checkbox: CheckboxRoot uses modelValue -->
                                <div
                                    class="absolute top-3.5 left-3.5 z-10 transition-opacity"
                                    :class="
                                        selectedFileIds.length > 0 || isFileSelected(file.id)
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                                    "
                                    @click.stop="toggleFileSelection(file.id, index)"
                                >
                                    <Checkbox
                                        :model-value="isFileSelected(file.id)"
                                        :aria-label="$t('common.select_item', { name: file.name })"
                                        class="size-4.5 border-white/90 bg-white/90 shadow-sm data-[state=checked]:bg-primary data-[state=checked]:border-primary rounded-[5px] pointer-events-none"
                                    />
                                </div>

                                <!-- Top-Right Format Badge (Subtle dark pill) -->
                                <div class="absolute top-3.5 right-3.5 z-10 pointer-events-none">
                                    <span
                                        class="text-xs font-mono font-medium px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-sm text-white border border-white/10 shadow-2xs"
                                    >
                                        {{ (file.name.split(".").pop() || "FILE").toUpperCase() }}
                                    </span>
                                </div>

                                <!-- Thumbnail Area: 100% CLEAN MEDIA -->
                                <div
                                    class="aspect-4/3 bg-muted rounded-lg overflow-hidden relative flex items-center justify-center border"
                                >
                                    <!-- Image -->
                                    <HeicImage
                                        v-if="
                                            getFileCategory(file.mime_type, file.name) === 'image' &&
                                            file.url &&
                                            isHeic(file.url, file.mime_type)
                                        "
                                        :src="file.url"
                                        :mime-type="file.mime_type"
                                        :alt="file.name"
                                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-103"
                                        loading="lazy"
                                    />
                                    <img
                                        v-else-if="getFileCategory(file.mime_type, file.name) === 'image' && file.url"
                                        :src="file.url"
                                        :alt="file.name"
                                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-103"
                                        loading="lazy"
                                    />
                                    <!-- Video -->
                                    <div
                                        v-else-if="getFileCategory(file.mime_type, file.name) === 'video'"
                                        class="w-full h-full flex items-center justify-center bg-zinc-900 text-white/80"
                                    >
                                        <Video class="w-8 h-8 text-muted-foreground" />
                                    </div>
                                    <!-- Audio -->
                                    <div
                                        v-else-if="getFileCategory(file.mime_type, file.name) === 'audio'"
                                        class="w-full h-full flex items-center justify-center tone-indigo-500 bg-tone/5"
                                    >
                                        <Music class="w-8 h-8" />
                                    </div>
                                    <!-- Subtitle -->
                                    <div
                                        v-else-if="getFileCategory(file.mime_type, file.name) === 'subtitle'"
                                        class="w-full h-full flex items-center justify-center tone-amber-500 bg-tone/5"
                                    >
                                        <FileText class="w-8 h-8" />
                                    </div>
                                    <!-- Generic -->
                                    <div v-else class="w-full h-full flex items-center justify-center bg-muted/50 text-muted-foreground">
                                        <File class="w-8 h-8" />
                                    </div>
                                </div>

                                <!-- Meta details below the image -->
                                <div class="p-1.5 mt-1 flex flex-col gap-0.5">
                                    <span class="font-medium text-xs text-foreground truncate" :title="file.name">
                                        {{ file.name }}
                                    </span>
                                    <div class="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                                        <span>{{ formatBytes(file.size) }}</span>
                                        <LocalTime :value="file.create_time" :options="DRAFT_TIME_FORMAT" />
                                    </div>
                                </div>
                            </div>
                        </ContextMenuTrigger>

                        <!-- Right-click Context Menu -->
                        <ContextMenuContent class="w-44">
                            <ContextMenuItem class="cursor-pointer" @click="openPreview(file)">
                                <Eye class="w-4 h-4 mr-2" />
                                <span>{{ $t("draft_box.preview") }}</span>
                            </ContextMenuItem>
                            <ContextMenuItem class="cursor-pointer" @click="handleCommitSingle(file)">
                                <FileDown class="w-4 h-4 mr-2" />
                                <span>{{ $t("draft_box.quick_import") }}</span>
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                            <ContextMenuItem
                                class="text-destructive focus:text-destructive cursor-pointer"
                                @click="openSingleDeleteConfirm(file)"
                            >
                                <Trash2 class="w-4 h-4 mr-2" />
                                <span>{{ $t("draft_box.delete_btn") }}</span>
                            </ContextMenuItem>
                        </ContextMenuContent>
                    </ContextMenu>
                </div>

                <!-- 4. Table View Mode -->
                <div v-else-if="viewMode === 'table'" class="rounded-xl border overflow-hidden shadow-xs">
                    <table class="w-full border-collapse text-left text-xs">
                        <thead>
                            <tr class="bg-muted/50 border-b text-muted-foreground font-medium">
                                <th class="w-10 p-3 text-center cursor-pointer select-none" @click="toggleSelectAll">
                                    <Checkbox
                                        :model-value="selectedFileIds.length === 0 ? false : isAllSelected ? true : 'indeterminate'"
                                        :aria-label="$t('draft_box.select_all_btn')"
                                        class="pointer-events-none"
                                    />
                                </th>
                                <th class="p-3">{{ $t("draft_box.table_headers.file") }}</th>
                                <th class="w-32 p-3">{{ $t("draft_box.table_headers.type") }}</th>
                                <th class="w-24 p-3">{{ $t("draft_box.table_headers.size") }}</th>
                                <th class="w-36 p-3">{{ $t("draft_box.table_headers.date") }}</th>
                                <th class="w-28 p-3 text-right">{{ $t("draft_box.table_headers.actions") }}</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y bg-background">
                            <tr
                                v-for="(file, index) in filteredDraftFiles"
                                :key="file.id"
                                data-draft-card
                                class="transition-colors cursor-pointer"
                                :class="[isFileSelected(file.id) ? 'bg-muted/80 font-medium' : 'hover:bg-accent/70']"
                                @click="handleCardClick(file, index, $event)"
                                @dblclick="openPreview(file)"
                            >
                                <td class="p-3 text-center" @click.stop="toggleFileSelection(file.id, index)">
                                    <Checkbox
                                        :model-value="isFileSelected(file.id)"
                                        :aria-label="$t('common.select_item', { name: file.name })"
                                        class="pointer-events-none"
                                    />
                                </td>
                                <td class="p-3">
                                    <div class="flex items-center gap-2.5 min-w-0">
                                        <div class="w-7 h-7 rounded-md bg-muted overflow-hidden flex items-center justify-center shrink-0">
                                            <HeicImage
                                                v-if="
                                                    getFileCategory(file.mime_type, file.name) === 'image' &&
                                                    file.url &&
                                                    isHeic(file.url, file.mime_type)
                                                "
                                                :src="file.url"
                                                :mime-type="file.mime_type"
                                                no-spinner
                                                class="w-full h-full object-cover"
                                            />
                                            <img
                                                v-else-if="getFileCategory(file.mime_type, file.name) === 'image' && file.url"
                                                :src="file.url"
                                                class="w-full h-full object-cover"
                                            />
                                            <Video
                                                v-else-if="getFileCategory(file.mime_type, file.name) === 'video'"
                                                class="w-3.5 h-3.5 text-muted-foreground"
                                            />
                                            <Music
                                                v-else-if="getFileCategory(file.mime_type, file.name) === 'audio'"
                                                class="w-3.5 h-3.5 tone-indigo-500"
                                            />
                                            <FileText
                                                v-else-if="getFileCategory(file.mime_type, file.name) === 'subtitle'"
                                                class="w-3.5 h-3.5 tone-amber-500"
                                            />
                                            <File v-else class="w-3.5 h-3.5 text-muted-foreground" />
                                        </div>
                                        <span class="font-medium text-foreground truncate" :title="file.name">{{ file.name }}</span>
                                    </div>
                                </td>
                                <td class="p-3 text-muted-foreground font-mono text-xs truncate max-w-[120px]">
                                    {{ file.mime_type || "unknown" }}
                                </td>
                                <td class="p-3 text-muted-foreground tabular-nums">
                                    {{ formatBytes(file.size) }}
                                </td>
                                <td class="p-3 text-muted-foreground tabular-nums">
                                    <LocalTime :value="file.create_time" :options="DRAFT_TIME_FORMAT" />
                                </td>
                                <td class="p-3 text-right" @click.stop>
                                    <div class="flex items-center justify-end gap-1">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                                            :title="$t('draft_box.preview')"
                                            :aria-label="$t('draft_box.preview')"
                                            @click="openPreview(file)"
                                        >
                                            <Eye />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                                            :title="$t('draft_box.quick_import')"
                                            :aria-label="$t('draft_box.quick_import')"
                                            @click="handleCommitSingle(file)"
                                        >
                                            <FileDown />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                                            :title="$t('draft_box.delete_btn')"
                                            :aria-label="$t('draft_box.delete_btn')"
                                            @click="openSingleDeleteConfirm(file)"
                                        >
                                            <Trash2 />
                                        </Button>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    </div>

    <!-- Multi-Track Merge Dialog -->
    <DraftMergeDialog
        :open="isMergeDialogOpen"
        :selected-draft-files="selectedDraftFiles"
        :library-id="libraryId || ''"
        @update:open="isMergeDialogOpen = $event"
        @merged="clearSelection"
    />

    <!-- Accessible Delete Confirmation Dialog -->
    <Dialog v-model:open="isDeleteDialogOpen">
        <DialogContent class="sm:max-w-md">
            <DialogHeader>
                <div class="w-10 h-10 rounded-full bg-destructive/10 text-destructive flex items-center justify-center mb-2">
                    <AlertTriangle class="w-5 h-5" />
                </div>
                <DialogTitle>
                    {{ isBatchDelete ? $t("draft_box.delete_confirm.batch_title") : $t("draft_box.delete_confirm.single_title") }}
                </DialogTitle>
                <DialogDescription class="text-xs text-muted-foreground">
                    {{
                        isBatchDelete
                            ? $t("draft_box.delete_confirm.batch_desc", { count: selectedFileIds.length })
                            : $t("draft_box.delete_confirm.single_desc", { name: itemToDelete?.name || "" })
                    }}
                </DialogDescription>
            </DialogHeader>
            <DialogFooter class="mt-4 gap-2">
                <Button variant="outline" size="sm" :disabled="isDeleting" @click="isDeleteDialogOpen = false">
                    {{ $t("draft_box.cancel_btn") }}
                </Button>
                <Button variant="destructive" size="sm" class="gap-1.5" :disabled="isDeleting" @click="confirmDelete">
                    <Loader2 v-if="isDeleting" class="w-3.5 h-3.5 animate-spin" />
                    <span>{{ $t("draft_box.delete_btn") }}</span>
                </Button>
            </DialogFooter>
        </DialogContent>
    </Dialog>

    <!-- Preview Modal -->
    <Dialog v-model:open="isPreviewOpen">
        <DialogContent class="sm:max-w-2xl p-4">
            <DialogHeader>
                <DialogTitle class="truncate text-sm font-semibold text-foreground">
                    {{ previewItem?.name }}
                </DialogTitle>
                <DialogDescription class="text-xs text-muted-foreground">
                    {{ previewItem?.mime_type }} · {{ formatBytes(previewItem?.size || 0) }}
                </DialogDescription>
            </DialogHeader>

            <div class="mt-2 flex items-center justify-center max-h-[60vh] overflow-hidden rounded-lg bg-foreground/5 p-2">
                <HeicImage
                    v-if="
                        previewItem &&
                        getFileCategory(previewItem.mime_type, previewItem.name) === 'image' &&
                        isHeic(previewItem.url, previewItem.mime_type)
                    "
                    :src="previewItem.url"
                    :mime-type="previewItem.mime_type"
                    class="max-h-[55vh] max-w-full object-contain rounded-md"
                />
                <img
                    v-else-if="previewItem && getFileCategory(previewItem.mime_type, previewItem.name) === 'image'"
                    :src="previewItem.url"
                    class="max-h-[55vh] max-w-full object-contain rounded-md"
                />
                <video
                    v-else-if="previewItem && getFileCategory(previewItem.mime_type, previewItem.name) === 'video'"
                    :src="previewItem.url"
                    controls
                    playsinline
                    class="max-h-[55vh] max-w-full rounded-md bg-black"
                />
                <div
                    v-else-if="previewItem && getFileCategory(previewItem.mime_type, previewItem.name) === 'audio'"
                    class="w-full p-8 flex flex-col items-center justify-center gap-4 bg-gradient-to-b from-blue-500/5 to-muted/50 rounded-lg"
                >
                    <div class="w-14 h-14 rounded-2xl tone-blue-500 bg-tone/15 flex items-center justify-center shadow-xs">
                        <Music class="w-7 h-7" />
                    </div>
                    <audio v-if="previewItem.url" :src="previewItem.url" controls class="w-full max-w-md" />
                </div>
                <div
                    v-else-if="previewItem && getFileCategory(previewItem.mime_type, previewItem.name) === 'subtitle'"
                    class="py-12 text-center text-muted-foreground text-xs flex flex-col items-center gap-2"
                >
                    <div class="w-12 h-12 rounded-2xl tone-amber-500 bg-tone/15 flex items-center justify-center shadow-xs">
                        <FileText class="w-6 h-6" />
                    </div>
                    <span class="font-semibold text-foreground">{{ previewItem.name }}</span>
                    <span class="text-muted-foreground text-xs">{{ $t("draft_box.external_subtitle_file") }}</span>
                </div>
                <div v-else class="py-12 text-center text-muted-foreground text-xs">
                    <FileText class="w-12 h-12 mx-auto mb-2 opacity-50" />
                    <span>{{ previewItem?.name }}</span>
                </div>
            </div>

            <DialogFooter class="mt-4 flex items-center justify-between">
                <Button variant="outline" size="sm" @click="isPreviewOpen = false">
                    {{ $t("draft_box.cancel_btn") }}
                </Button>
                <div class="flex items-center gap-2">
                    <Button
                        v-if="previewItem"
                        size="sm"
                        variant="outline"
                        class="border-border text-muted-foreground hover:text-destructive hover:bg-destructive/10 hover:border-destructive/30 gap-1.5"
                        @click="
                            openSingleDeleteConfirm(previewItem);
                            isPreviewOpen = false;
                        "
                    >
                        <Trash2 class="w-3.5 h-3.5" />
                        <span>{{ $t("draft_box.delete_btn") }}</span>
                    </Button>
                    <Button
                        v-if="previewItem"
                        size="sm"
                        class="gap-1.5"
                        @click="
                            handleCommitSingle(previewItem);
                            isPreviewOpen = false;
                        "
                    >
                        <FileDown class="w-3.5 h-3.5" />
                        <span>{{ $t("draft_box.quick_import") }}</span>
                    </Button>
                </div>
            </DialogFooter>
        </DialogContent>
    </Dialog>
</template>
