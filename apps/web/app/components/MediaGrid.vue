<script setup lang="ts">
import {
    CheckSquare,
    ChevronLeft,
    ChevronRight,
    LayoutGrid,
    Search,
    X,
    MoreHorizontal,
    Layers,
    Sparkles,
    Filter,
    Upload,
    TriangleAlert,
} from "@lucide/vue";
import * as v from "valibot";
import { PaginationRoot, PaginationList, PaginationListItem, PaginationPrev, PaginationNext, PaginationEllipsis } from "reka-ui";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/PageHeader.vue";
import RatingFilterSelect from "@/components/rating/RatingFilterSelect.vue";
import { NumberField, NumberFieldInput } from "@/components/ui/number-field";
import { MediaTypeSchema, Platform, SyncStatusSchema } from "@/types/post";
import type { MediaSortBy, SortOrder } from "@/utils/filter-schemas";
import { useDebouncedSearch } from "@/composables/useDebouncedSearch";
import { useMediaFilters, useMediaViewState } from "@/composables/useMediaFilters";
import { useVisualViewportBottomOffset } from "@/composables/useVisualViewportBottomOffset";
import { useMediaListQuery, type MappedMediaItem } from "@/queries/media";
import MediaEditorDialog from "@/components/MediaEditorDialog.vue";
import { useActiveLibrary } from "@/queries/libraries";
import { useLibraryStore } from "@/stores/library";

const {
    keyword,
    source,
    displayMode,
    page,
    count,
    sortBy,
    sortOrder,
    mediaType,
    syncStatus,
    minRating,
    aiCoverage,
    clearAiCoverage,
    setSort,
    reset: resetFilters,
} = useMediaFilters();
const { selectedMediaId, selectMedia, useAiSearch } = useMediaViewState();
const { input: keywordInput, clear: clearSearch } = useDebouncedSearch(keyword, 500);
const mediaListQuery = useMediaListQuery();
const {
    medias,
    total,
    searchDegraded,
    isLoading: isLoadingMedia,
    isLoadingError: isMediaLoadError,
    refetch: refetchMedia,
} = mediaListQuery;
useServerPrefetch(mediaListQuery);

const libraryStore = useLibraryStore();
watch(
    () => libraryStore.selectedLibraryId,
    () => {
        if (page.value !== 1) page.value = 1;
    },
);

/** The media whose sync failure is being fixed in the editor, opened from its card. */
const editingMediaId = ref<string | null>(null);
const { t } = useI18n();
const { isCreateMediaOpen } = useAppLayout();
const { activeLibraryId } = useActiveLibrary();
const { isMultiSelectClick } = useMultiSelectModifier();
const visualViewportBottomOffsetStyle = useVisualViewportBottomOffset();

/** Explains which AI channels the last search ran without, e.g. "Text semantic search (invalid credentials)". */
const degradedSummary = computed(() =>
    searchDegraded.value
        .map((item) => {
            const reasonKey = ["AUTHENTICATION", "CONFIGURATION", "THROTTLED", "RATE_LIMITED", "TIMEOUT", "TRANSIENT"].includes(item.reason)
                ? item.reason.toLowerCase()
                : "other";
            return t("search.degraded_item", {
                channel: t(`search.degraded_channel.${item.channel}`),
                reason: t(`search.degraded_reason.${reasonKey}`),
            });
        })
        .join(t("search.degraded_separator")),
);

// At least one page, so an empty result reads "1 / 1" and Next stays disabled.
const totalPages = computed(() => Math.max(1, Math.ceil((total.value || 0) / (count.value || 20))));

const pageSize = computed({
    get: () => count.value,
    set: (val) => {
        count.value = val;
    },
});
const pageSizeValue = computed({
    get: () => String(pageSize.value),
    set: (val: string) => {
        pageSize.value = Number(val);
    },
});
const mediaTypeValue = computed({
    get: () => mediaType.value ?? "ALL",
    set: (val: string) => {
        const parsed = v.safeParse(MediaTypeSchema, val);
        mediaType.value = parsed.success ? parsed.output : undefined;
    },
});
const syncStatusValue = computed({
    get: () => syncStatus.value ?? "ALL",
    set: (val: string) => {
        const parsed = v.safeParse(SyncStatusSchema, val);
        syncStatus.value = parsed.success ? parsed.output : undefined;
    },
});
const selectedMediaIds = ref<Set<string>>(new Set());
const isSelectionMode = ref(false);
const showFilters = ref(false);
const selectedMediaIdList = computed(() => Array.from(selectedMediaIds.value));
const selectedMediaItems = computed(() => medias.value.filter((media) => selectedMediaIds.value.has(String(media.id))));
const selectedMediaCount = computed(() => selectedMediaIds.value.size);
const movableVisibleMediaIds = computed(() => (medias.value || []).filter((media) => !media.post_id).map((media) => String(media.id)));
const areAllMovableVisibleMediaSelected = computed(
    () => movableVisibleMediaIds.value.length > 0 && movableVisibleMediaIds.value.every((id) => selectedMediaIds.value.has(id)),
);

const showCreateDialog = isCreateMediaOpen;

const MEDIA_SORT_OPTIONS = {
    created_desc: ["create_time", "desc"],
    created_asc: ["create_time", "asc"],
    published_desc: ["published_time", "desc"],
    published_asc: ["published_time", "asc"],
    rating_desc: ["rating", "desc"],
} as const satisfies Record<string, readonly [MediaSortBy, SortOrder]>;

const sortValue = computed({
    get: () => {
        if (sortBy.value === "rating") return "rating_desc";
        for (const [key, [by, order]] of Object.entries(MEDIA_SORT_OPTIONS)) {
            if (by === sortBy.value && order === sortOrder.value) return key;
        }
        return "created_desc";
    },
    set: (val: string) => {
        const option =
            val in MEDIA_SORT_OPTIONS ? MEDIA_SORT_OPTIONS[val as keyof typeof MEDIA_SORT_OPTIONS] : MEDIA_SORT_OPTIONS.created_desc;
        setSort(option[0], option[1]);
    },
});

const hasActiveFilters = computed(() => {
    return Boolean(source.value || mediaType.value || syncStatus.value || minRating.value);
});

watch(
    () => [
        keyword.value,
        source.value,
        displayMode.value,
        activeLibraryId.value,
        sortBy.value,
        sortOrder.value,
        mediaType.value,
        syncStatus.value,
        minRating.value,
    ],
    () => {
        exitSelectionMode();
    },
);

const platforms: Array<{ label: string; value: Platform | undefined }> = [
    { label: "All", value: undefined },
    { label: "Douyin", value: Platform.DOUYIN },
    { label: "XHS", value: Platform.XHS },
    { label: "Bilibili", value: Platform.BILIBILI },
    { label: "X", value: Platform.X },
    { label: "TikTok", value: Platform.TIKTOK },
    { label: "Instagram", value: Platform.INSTAGRAM },
    { label: "Youtube", value: Platform.YOUTUBE },
    { label: "Zhihu", value: Platform.ZHIHU },
];

const scrollContainer = ref<HTMLElement | null>(null);

const changePage = async (newPage: number) => {
    if (newPage < 1 || newPage > totalPages.value) return;
    page.value = newPage;
    if (scrollContainer.value) {
        scrollContainer.value.scrollTop = 0;
    }
};

const isPrevDisabled = computed(() => page.value <= 1 || isLoadingMedia.value);
const isNextDisabled = computed(() => page.value >= totalPages.value || isLoadingMedia.value);

const jumpPage = ref(page.value);
watch(page, (val) => {
    jumpPage.value = val;
});

const isEditingPage = ref(false);
const mobileJumpPage = ref(page.value);
const mobileInputRef = ref<any>(null);

const startEditingPage = () => {
    mobileJumpPage.value = page.value;
    isEditingPage.value = true;
    nextTick(() => {
        const inputEl = mobileInputRef.value?.$el as HTMLInputElement | undefined;
        if (inputEl) {
            inputEl.focus();
            inputEl.select();
        }
    });
};

const finishEditingPage = () => {
    isEditingPage.value = false;
    const target = Number(mobileJumpPage.value);
    if (!isNaN(target) && target >= 1 && target <= totalPages.value) {
        changePage(target);
    }
};

const handleJump = () => {
    // Jump to the specified page from the desktop input box
    const target = Number(jumpPage.value);
    if (!isNaN(target) && target >= 1 && target <= totalPages.value) {
        changePage(target);
    } else {
        jumpPage.value = page.value;
    }
};

const isMediaMovable = (media: MappedMediaItem) => !media.post_id;

const isMediaChecked = (id: string) => selectedMediaIds.value.has(String(id));

const setMediaChecked = (media: MappedMediaItem, checked: boolean) => {
    if (!isMediaMovable(media)) return;

    const next = new Set(selectedMediaIds.value);
    const id = String(media.id);
    if (checked) {
        next.add(id);
        isSelectionMode.value = true;
    } else {
        next.delete(id);
    }
    selectedMediaIds.value = next;
    if (next.size === 0) {
        isSelectionMode.value = false;
    }
};

const toggleSelectionMode = () => {
    if (isSelectionMode.value) {
        exitSelectionMode();
        return;
    }

    isSelectionMode.value = true;
};

const clearSelectedMedia = () => {
    selectedMediaIds.value = new Set();
};

const exitSelectionMode = () => {
    clearSelectedMedia();
    isSelectionMode.value = false;
};

const toggleVisibleMedia = () => {
    if (areAllMovableVisibleMediaSelected.value) {
        const next = new Set(selectedMediaIds.value);
        for (const id of movableVisibleMediaIds.value) {
            next.delete(id);
        }
        selectedMediaIds.value = next;
        if (next.size === 0) {
            isSelectionMode.value = false;
        }
        return;
    }

    const next = new Set(selectedMediaIds.value);
    for (const id of movableVisibleMediaIds.value) {
        next.add(id);
    }
    selectedMediaIds.value = next;
    if (next.size > 0) {
        isSelectionMode.value = true;
    }
};

const handleMoved = () => {
    exitSelectionMode();
};

const handleMediaClick = (media: MappedMediaItem, event: MouseEvent) => {
    if (isMediaMovable(media) && (isMultiSelectClick(event) || isSelectionMode.value || isMediaChecked(media.id))) {
        event.preventDefault();
        setMediaChecked(media, !isMediaChecked(media.id));
        return;
    }

    selectMedia(media.id);
};
</script>

<template>
    <div :style="visualViewportBottomOffsetStyle" class="flex-1 min-h-0 flex flex-col bg-background md:overflow-hidden relative">
        <PageHeader :title="$t('common.media_assets')" :count="total || undefined" class="z-30">
            <!-- Search Input (Unified height and border radius, remove shadow-sm) -->
            <div class="relative min-w-24 flex-1 sm:max-w-64 group">
                <Search
                    class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground group-focus-within:text-foreground transition-colors"
                />
                <input
                    v-model="keywordInput"
                    type="text"
                    :aria-label="$t('common.search_media', 'Search media')"
                    :placeholder="$t('common.search', 'Search...')"
                    class="w-full h-9 rounded-full bg-muted/45 border text-foreground text-base md:text-sm font-medium focus:outline-none focus:border-ring focus:ring-2 focus:ring-ring/50 block pl-9 hover:bg-background focus:bg-background transition-[color,background-color,border-color,box-shadow] placeholder:text-muted-foreground"
                    :class="keywordInput ? 'pr-18' : 'pr-10'"
                />
                <div class="absolute right-0.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                    <Button
                        v-if="keywordInput"
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        class="rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                        :aria-label="$t('common.clear_search', 'Clear search')"
                        @click="clearSearch"
                    >
                        <X class="size-3.5" />
                    </Button>
                    <Button
                        type="button"
                        :variant="useAiSearch ? 'default' : 'ghost'"
                        size="icon-sm"
                        class="rounded-full cursor-pointer"
                        :class="!useAiSearch && 'text-muted-foreground hover:text-foreground'"
                        :aria-pressed="useAiSearch"
                        :aria-label="$t('common.ai_search', 'AI Search')"
                        :title="$t('common.ai_search', 'AI Search')"
                        @click="useAiSearch = !useAiSearch"
                    >
                        <Sparkles class="size-3.5" :class="useAiSearch ? 'fill-current/20' : ''" />
                    </Button>
                </div>
            </div>

            <!-- Toggle Filters Button (Unified height and border radius, remove shadow-sm) -->
            <button
                @click="showFilters = !showFilters"
                :class="[
                    showFilters || hasActiveFilters
                        ? 'bg-accent border-foreground/20 text-foreground hover:bg-accent hover:border-foreground/30'
                        : 'bg-background border-border text-muted-foreground hover:bg-accent hover:border-foreground/20 hover:text-foreground',
                ]"
                class="flex h-9 w-9 rounded-full sm:h-9 sm:w-auto sm:rounded-full items-center justify-center gap-1.5 px-0 sm:px-2.5 lg:px-3.5 border text-xs font-semibold transition-[color,background-color,border-color,transform] cursor-pointer select-none whitespace-nowrap shrink-0 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :title="$t('common.filters', 'Filters')"
                :aria-label="$t('common.filters', 'Filters')"
            >
                <Filter class="w-3.5 h-3.5" />
                <span class="hidden lg:inline">{{ $t("common.filters", "Filters") }}</span>
                <span v-if="hasActiveFilters" class="w-1.5 h-1.5 rounded-full bg-primary"></span>
            </button>

            <!-- Action Toolbar Divider -->
            <div class="h-5 w-px bg-muted hidden sm:block mx-0.5"></div>

            <!-- Batch Select Button (Unified height, remove shadow-sm) -->
            <button
                @click="toggleSelectionMode"
                :class="[
                    isSelectionMode
                        ? 'bg-accent border-foreground/20 text-foreground hover:bg-accent hover:border-foreground/30'
                        : 'bg-background border-border text-muted-foreground hover:bg-accent hover:border-foreground/20 hover:text-foreground',
                ]"
                class="flex h-9 w-9 rounded-full sm:h-9 sm:w-auto sm:rounded-full items-center justify-center gap-1.5 px-0 sm:px-2.5 lg:px-3 border text-xs font-semibold transition-[color,background-color,border-color,transform] cursor-pointer select-none whitespace-nowrap shrink-0 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :title="$t('common.batch_select', 'Batch select')"
                :aria-label="$t('common.batch_select', 'Batch select')"
            >
                <CheckSquare class="w-3.5 h-3.5" />
                <span class="hidden lg:inline">{{ $t("common.batch_select", "Batch Select") }}</span>
            </button>

            <!-- Layout Switchers (Unified height and border radius, remove shadow-sm) -->
            <div class="hidden sm:flex items-center gap-0.5 bg-muted/70 p-0.5 rounded-full border shrink-0 h-9">
                <button
                    @click="displayMode = 'flat'"
                    :class="[
                        displayMode === 'flat'
                            ? 'text-foreground bg-background border border-border font-semibold shadow-none'
                            : 'text-muted-foreground hover:text-foreground hover:bg-background/50',
                    ]"
                    class="h-7 px-2.5 rounded-full transition-colors flex items-center justify-center gap-1.5 text-xs cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :title="$t('grid.flat_layout', 'Flat layout')"
                    :aria-label="$t('grid.flat_layout', 'Flat layout')"
                >
                    <LayoutGrid class="w-3.5 h-3.5" />
                    <span class="hidden lg:inline">{{ $t("grid.flat_layout", "Flat") }}</span>
                </button>
                <button
                    @click="displayMode = 'stacked'"
                    :class="[
                        displayMode === 'stacked'
                            ? 'text-foreground bg-background border border-border font-semibold shadow-none'
                            : 'text-muted-foreground hover:text-foreground hover:bg-background/50',
                    ]"
                    class="h-7 px-2.5 rounded-full transition-colors flex items-center justify-center gap-1.5 text-xs cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :title="$t('grid.stacked_layout', 'Stacked layout')"
                    :aria-label="$t('grid.stacked_layout', 'Stacked layout')"
                >
                    <Layers class="w-3.5 h-3.5" />
                    <span class="hidden lg:inline">{{ $t("grid.stacked_layout", "Stacked") }}</span>
                </button>
            </div>
        </PageHeader>

        <!-- Main Workplace (Seamless Split-Pane) -->
        <div class="flex-1 flex flex-col min-h-0 min-w-0 bg-background relative overflow-hidden">
            <!-- Filters Drawer Strip -->
            <div
                class="transition-[max-height,padding,opacity] duration-300 ease-in-out border-b bg-muted/35 flex flex-col shrink-0 overflow-hidden"
                :class="[showFilters ? 'max-h-90 p-4 sm:p-5 opacity-100' : 'max-h-0 py-0! opacity-0 border-b-0']"
                :inert="!showFilters || undefined"
            >
                <div class="space-y-4">
                    <!-- Platform pill tags -->
                    <div class="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
                        <span class="text-muted-foreground font-semibold text-xs whitespace-nowrap select-none mr-2"
                            >{{ $t("common.platform", "Platform") }}:</span
                        >
                        <button
                            v-for="p in platforms"
                            :key="String(p.value)"
                            @click="source = p.value"
                            class="px-4 py-1.5 rounded-full border text-xs font-semibold transition-[color,background-color,border-color,transform] cursor-pointer whitespace-nowrap active:scale-[0.96]"
                            :class="
                                source === p.value
                                    ? 'bg-primary border-transparent text-primary-foreground'
                                    : 'bg-background border-border text-muted-foreground hover:bg-accent hover:text-foreground'
                            "
                        >
                            {{ p.label }}
                        </button>
                    </div>

                    <!-- Sorting & Dropdowns row -->
                    <div class="flex flex-wrap items-center gap-4 sm:gap-6 text-xs border-t pt-3.5">
                        <!-- Sort by Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="media-sort-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("common.sort_by", "Sort by") }}:</label
                            >
                            <Select v-model="sortValue">
                                <SelectTrigger
                                    id="media-sort-select"
                                    size="sm"
                                    :aria-label="$t('common.sort_by', 'Sort by')"
                                    class="bg-background text-xs font-medium cursor-pointer"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="created_desc">{{ $t("common.sort_import_time_desc", "Newly Added") }}</SelectItem>
                                    <SelectItem value="created_asc">{{ $t("common.sort_import_time_asc", "Oldest Added") }}</SelectItem>
                                    <SelectItem value="published_desc">{{
                                        $t("common.sort_published_time_desc", "Latest Published")
                                    }}</SelectItem>
                                    <SelectItem value="published_asc">{{
                                        $t("common.sort_published_time_asc", "Oldest Published")
                                    }}</SelectItem>
                                    <SelectSeparator />
                                    <SelectItem value="rating_desc">{{ $t("common.sort_rating_desc", "Rating (Highest)") }}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <!-- Media Type Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="media-type-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("common.media_type", "Media Type") }}:</label
                            >
                            <Select v-model="mediaTypeValue">
                                <SelectTrigger
                                    id="media-type-select"
                                    size="sm"
                                    :aria-label="$t('common.media_type', 'Media Type')"
                                    class="bg-background text-xs font-medium cursor-pointer"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="ALL">{{ $t("common.all_media_types", "All Types") }}</SelectItem>
                                    <SelectItem value="VIDEO">{{ $t("common.media_type_video", "Video Only") }}</SelectItem>
                                    <SelectItem value="IMAGE">{{ $t("common.media_type_image", "Image Only") }}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <!-- Sync Status Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="media-sync-status-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("sync.filter.label") }}:</label
                            >
                            <Select v-model="syncStatusValue">
                                <SelectTrigger
                                    id="media-sync-status-select"
                                    size="sm"
                                    :aria-label="$t('sync.filter.label')"
                                    class="bg-background text-xs font-medium cursor-pointer"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="ALL">{{ $t("sync.filter.all") }}</SelectItem>
                                    <SelectItem value="PENDING">{{ $t("sync.status.pending") }}</SelectItem>
                                    <SelectItem value="IN_PROGRESS">{{ $t("sync.status.syncing") }}</SelectItem>
                                    <SelectItem value="COMPLETED">{{ $t("sync.status.completed") }}</SelectItem>
                                    <SelectItem value="FAILED">{{ $t("sync.status.failed") }}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <RatingFilterSelect id="media-rating-select" v-model="minRating" />

                        <!-- Items per Page Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="media-page-size-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("grid.items_per_page_label", "Page size") }}:</label
                            >
                            <Select v-model="pageSizeValue">
                                <SelectTrigger
                                    id="media-page-size-select"
                                    size="sm"
                                    :aria-label="$t('grid.items_per_page_label', 'Page size')"
                                    class="bg-background text-xs font-medium cursor-pointer"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="20">20</SelectItem>
                                    <SelectItem value="50">50</SelectItem>
                                    <SelectItem value="100">100</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <!-- Clear Filters Button -->
                        <button
                            v-if="hasActiveFilters"
                            type="button"
                            @click="resetFilters"
                            class="text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-accent px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer ml-auto"
                        >
                            {{ $t("common.clear_filters") }}
                        </button>
                    </div>
                </div>
            </div>

            <!-- Content Area -->
            <div ref="scrollContainer" class="flex-1 overflow-y-auto p-4 sm:p-6 bg-muted/15">
                <!-- AI channels the search ran without -->
                <div
                    v-if="degradedSummary"
                    role="status"
                    class="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-warning/30 bg-warning/10 px-3.5 py-2 text-xs text-warning"
                >
                    <TriangleAlert class="w-3.5 h-3.5 shrink-0" />
                    <span>{{ $t("search.degraded", { channels: degradedSummary }) }}</span>
                    <NuxtLink to="/settings/ai" class="font-semibold underline underline-offset-2 hover:text-foreground">
                        {{ $t("search.degraded_settings") }}
                    </NuxtLink>
                </div>

                <!-- Filter set from the library AI settings -->
                <div
                    v-if="aiCoverage"
                    role="status"
                    class="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-card px-3.5 py-2 text-xs text-foreground"
                >
                    <span>{{ $t(`media.ai_coverage_filter.${aiCoverage}`) }}</span>
                    <button type="button" class="font-semibold underline underline-offset-2 hover:text-foreground" @click="clearAiCoverage">
                        {{ $t("media.ai_coverage_filter.clear") }}
                    </button>
                </div>

                <!-- Skeletons when loading -->
                <div v-if="isLoadingMedia" class="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4">
                    <div
                        v-for="i in 12"
                        :key="i"
                        class="aspect-square rounded-2xl bg-muted animate-pulse border flex flex-col justify-end p-3.5"
                    >
                        <div class="h-3 w-2/3 bg-muted/80 rounded-md"></div>
                    </div>
                </div>

                <LoadError v-else-if="isMediaLoadError" :message="$t('common.load_error.media')" @retry="refetchMedia()" />

                <!-- Empty State -->
                <div
                    v-else-if="!medias || medias.length === 0"
                    class="h-full min-h-72 flex flex-col items-center justify-center p-8 text-center"
                >
                    <div
                        class="w-12 h-12 rounded-2xl bg-muted border flex items-center justify-center text-muted-foreground mb-3 shadow-xs"
                    >
                        <LayoutGrid class="w-6 h-6" />
                    </div>
                    <h2 class="text-sm font-semibold text-foreground mb-1">
                        {{
                            keyword || hasActiveFilters
                                ? $t("common.no_results", "No results found")
                                : $t("common.no_media_title", "No media assets")
                        }}
                    </h2>
                    <p class="text-xs text-muted-foreground max-w-sm mb-4">
                        {{
                            keyword || hasActiveFilters
                                ? $t("common.no_results_desc", "Try adjusting your search query or filters.")
                                : $t("common.no_media_desc", "Upload files or import posts to populate your library.")
                        }}
                    </p>
                    <Button
                        v-if="keyword || hasActiveFilters"
                        variant="outline"
                        size="sm"
                        class="h-8 text-xs cursor-pointer"
                        @click="resetFilters"
                    >
                        {{ $t("common.clear_filters") }}
                    </Button>
                </div>

                <!-- Media Grid Cards -->
                <div
                    v-else
                    ref="gridContainer"
                    class="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4 pb-[calc(3.75rem+env(safe-area-inset-bottom)+var(--visual-viewport-bottom-offset,0))] sm:pb-0"
                >
                    <MediaCard
                        v-for="(media, index) in medias"
                        :key="media.id"
                        :media="media"
                        :data-index="index"
                        :is-selected="selectedMediaId === media.id"
                        :is-checked="isMediaChecked(media.id)"
                        :can-move="isMediaMovable(media)"
                        :show-checkbox="isSelectionMode || isMediaChecked(media.id)"
                        @toggle-checked="setMediaChecked(media, $event)"
                        @click="handleMediaClick(media, $event)"
                        @edit="editingMediaId = media.id"
                    />
                </div>
            </div>

            <!-- Footer / Pagination -->
            <div
                class="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom)+var(--visual-viewport-bottom-offset,0))] right-4 z-30 h-10 px-1 bg-background/90 backdrop-blur-md border rounded-full flex items-center justify-center w-max sm:relative sm:bottom-auto sm:left-auto sm:right-auto sm:translate-x-0 sm:z-auto sm:h-14 sm:px-6 sm:border-0 sm:border-t sm:border-border sm:rounded-none sm:bg-background/95 sm:w-full sm:justify-between"
            >
                <!-- Left side: Total items count (hidden on mobile, shown on desktop) -->
                <div class="hidden sm:block text-muted-foreground text-sm select-none font-medium">
                    {{ $t("grid.showing_items", { count: total || 0 }) }}
                </div>

                <!-- Right side: Pagination (centered on mobile, right-aligned on desktop) -->
                <div class="flex items-center sm:gap-4">
                    <PaginationRoot
                        :total="total || 0"
                        :sibling-count="1"
                        :items-per-page="count || 20"
                        :page="page"
                        @update:page="changePage"
                        class="flex items-center"
                    >
                        <PaginationList v-slot="{ items }" class="flex items-center gap-1.5">
                            <!-- Mobile Layout: A single unified pill selector -->
                            <div v-if="!isSelectionMode && selectedMediaCount === 0" class="flex sm:hidden items-center p-0.5">
                                <PaginationPrev as-child>
                                    <Button
                                        variant="ghost"
                                        class="w-8 h-8 rounded-full p-0 text-muted-foreground hover:text-foreground"
                                        :disabled="isPrevDisabled"
                                    >
                                        <ChevronLeft class="w-4 h-4" />
                                    </Button>
                                </PaginationPrev>
                                <NumberField v-if="isEditingPage" v-model="mobileJumpPage" :min="1" :max="totalPages" class="w-12 h-6">
                                    <NumberFieldInput
                                        :aria-label="$t('grid.page_number')"
                                        ref="mobileInputRef"
                                        class="w-12 h-6 text-center p-0 bg-muted/50 border-border text-xs font-semibold tabular-nums"
                                        @blur="finishEditingPage"
                                        @keyup.enter="finishEditingPage"
                                    />
                                </NumberField>
                                <span
                                    v-else
                                    @click="startEditingPage"
                                    class="text-xs font-semibold text-foreground px-3 min-w-14 text-center cursor-pointer hover:bg-accent/80 active:bg-accent/50 py-1 rounded-md transition-colors select-none tabular-nums"
                                >
                                    {{ page }} / {{ totalPages }}
                                </span>
                                <PaginationNext as-child>
                                    <Button
                                        variant="ghost"
                                        class="w-8 h-8 rounded-full p-0 text-muted-foreground hover:text-foreground"
                                        :disabled="isNextDisabled"
                                    >
                                        <ChevronRight class="w-4 h-4" />
                                    </Button>
                                </PaginationNext>
                            </div>

                            <!-- Desktop Layout: Standard items -->
                            <div class="hidden sm:flex items-center gap-1.5">
                                <PaginationPrev as-child>
                                    <Button
                                        variant="outline"
                                        class="w-9 h-9 rounded-lg border-border hover:bg-accent text-foreground p-0"
                                        :disabled="isPrevDisabled"
                                    >
                                        <ChevronLeft class="w-4 h-4" />
                                    </Button>
                                </PaginationPrev>

                                <template v-for="(p, index) in items" :key="index">
                                    <PaginationListItem v-if="p.type === 'page'" :value="p.value" as-child>
                                        <Button
                                            :variant="p.value === page ? 'default' : 'outline'"
                                            class="w-9 h-9 rounded-lg border-border text-foreground p-0 tabular-nums"
                                            :class="
                                                p.value === page
                                                    ? 'bg-primary hover:bg-primary/90 text-primary-foreground border-transparent'
                                                    : 'hover:bg-accent'
                                            "
                                        >
                                            {{ p.value }}
                                        </Button>
                                    </PaginationListItem>
                                    <PaginationEllipsis
                                        v-else-if="p.type === 'ellipsis'"
                                        class="w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center"
                                    >
                                        <MoreHorizontal class="w-4 h-4 text-muted-foreground" />
                                    </PaginationEllipsis>
                                </template>

                                <PaginationNext as-child>
                                    <Button
                                        variant="outline"
                                        class="w-9 h-9 rounded-lg border-border hover:bg-accent text-foreground p-0"
                                        :disabled="isNextDisabled"
                                    >
                                        <ChevronRight class="w-4 h-4" />
                                    </Button>
                                </PaginationNext>
                            </div>
                        </PaginationList>
                    </PaginationRoot>

                    <div class="hidden sm:flex items-center gap-3 border-l pl-4 tabular-nums">
                        <i18n-t
                            tag="div"
                            keypath="grid.page_info"
                            scope="global"
                            class="hidden sm:flex items-center gap-1.5 text-muted-foreground text-sm"
                        >
                            <template #current>
                                <NumberField v-model="jumpPage" :min="1" :max="totalPages" class="w-10 h-7">
                                    <NumberFieldInput
                                        :aria-label="$t('grid.page_number')"
                                        class="w-10 h-7 text-center p-0 bg-muted/25 border-border text-sm tabular-nums"
                                        @keyup.enter="handleJump"
                                        @blur="handleJump"
                                    />
                                </NumberField>
                            </template>
                            <template #total>
                                <span class="font-medium text-foreground">{{ totalPages }}</span>
                            </template>
                        </i18n-t>
                    </div>
                </div>
            </div>
        </div>
        <MoveItemsBar
            v-if="isSelectionMode || selectedMediaCount > 0"
            :post-ids="[]"
            :media-ids="selectedMediaIdList"
            :media="selectedMediaItems"
            :all-visible-selected="areAllMovableVisibleMediaSelected"
            :can-select-visible="movableVisibleMediaIds.length > 0"
            @toggle-visible="toggleVisibleMedia"
            @moved="handleMoved"
            @cancel="exitSelectionMode"
        />

        <CreateMediaDialog v-model:open="showCreateDialog" />
        <MediaEditorDialog
            :open="editingMediaId !== null"
            :media-list="editingMediaId ? [{ id: editingMediaId }] : []"
            :initial-media-id="editingMediaId"
            @update:open="!$event && (editingMediaId = null)"
            @changed="refetchMedia()"
        />
    </div>
</template>
