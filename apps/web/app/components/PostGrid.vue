<script setup lang="ts">
import * as v from "valibot";
import { MediaTypeSchema, Platform, SyncStatusSchema, type Post } from "@/types/post";
import {
    Check,
    CheckSquare,
    ChevronLeft,
    ChevronRight,
    LayoutGrid,
    List,
    Search,
    X,
    MoreHorizontal,
    Filter,
    ChevronDown,
    User,
    Tag as TagIcon,
    Plus,
    SlidersHorizontal,
    Grid2x2,
    Square,
} from "@lucide/vue";
import { refDebounced, onClickOutside, useElementSize, useWindowSize } from "@vueuse/core";
import { PaginationRoot, PaginationList, PaginationListItem, PaginationPrev, PaginationNext, PaginationEllipsis } from "reka-ui";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/PageHeader.vue";
import RatingFilterSelect from "@/components/rating/RatingFilterSelect.vue";
import { NumberField, NumberFieldInput } from "@/components/ui/number-field";
import { useDebouncedSearch } from "@/composables/useDebouncedSearch";
import { usePostFilters, usePostRoute } from "@/composables/usePostFilters";
import { useVisualViewportBottomOffset } from "@/composables/useVisualViewportBottomOffset";
import { useActiveLibrary } from "@/queries/libraries";
import { useTagsQuery } from "@/queries/tags";
import { usePostAuthors, usePostListQuery } from "@/queries/posts";
import { useLibraryStore } from "@/stores/library";
import { PostSortBySchema, SortOrderSchema } from "@/utils/filter-schemas";

const { t } = useI18n();
const {
    keyword,
    source,
    page,
    count,
    sortBy,
    sortOrder,
    authorIds,
    tagIds,
    mediaType,
    syncStatus,
    minRating,
    setSort,
    patch: patchFilters,
    reset: resetFilters,
} = usePostFilters();
const { selectedPostId, selectPost } = usePostRoute();
const { input: keywordInput, clear: clearSearch } = useDebouncedSearch(keyword, 500);
const postListQuery = usePostListQuery();
const { posts, total, isLoading, isLoadingError, refetch: refetchPosts } = postListQuery;
const { authors, authorById, selectedAuthorsQuery, authorSearchKeyword } = usePostAuthors();
const tagsQuery = useTagsQuery();
const { tags, activeTags } = tagsQuery;
// The filter chips name the selected authors and tags.
useServerPrefetch(postListQuery, selectedAuthorsQuery, tagsQuery);

const libraryStore = useLibraryStore();
watch(
    () => libraryStore.selectedLibraryId,
    () => {
        if (page.value !== 1) page.value = 1;
    },
);

const selectSource = (newSource: Platform | undefined) => {
    if (!newSource) {
        source.value = undefined;
        return;
    }
    // A platform filter keeps only the selected authors from that platform.
    const filteredAuthors = authorIds.value.filter((id) => {
        const author = authorById.value.get(id);
        return !author || author.platform === newSource;
    });
    if (filteredAuthors.length !== authorIds.value.length) {
        patchFilters({ source: newSource, authorIds: filteredAuthors });
    } else {
        source.value = newSource;
    }
};
const { isCreatePostOpen, postItemAspectRatio, postItemColumns, postItemTargetWidth, postLayoutMode } = useAppLayout();
const { activeLibraryId } = useActiveLibrary();

const showViewOptions = ref(false);
const viewOptionsRef = ref<HTMLElement | null>(null);
onClickOutside(viewOptionsRef, () => {
    showViewOptions.value = false;
});
const { isMultiSelectClick } = useMultiSelectModifier();
const visualViewportBottomOffsetStyle = useVisualViewportBottomOffset();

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
const selectedPostIds = ref<Set<string>>(new Set());
const isSelectionMode = ref(false);
const showFilters = ref(false);
const selectedPostIdList = computed(() => Array.from(selectedPostIds.value));
const selectedPosts = computed(() => ((posts.value as Post[]) || []).filter((post) => selectedPostIds.value.has(String(post.id))));
const selectedPostCount = computed(() => selectedPostIds.value.size);
const visiblePostIds = computed(() => ((posts.value as Post[]) || []).map((post) => String(post.id)));
const areAllVisiblePostsSelected = computed(
    () => visiblePostIds.value.length > 0 && visiblePostIds.value.every((id) => selectedPostIds.value.has(id)),
);

const sortValue = computed({
    get: () => (sortBy.value === "rating" ? "rating_desc" : `${sortBy.value}_${sortOrder.value}`),
    set: (val) => {
        const parts = val.split("_");
        const parsedOrder = v.safeParse(SortOrderSchema, parts.pop());
        const parsedBy = v.safeParse(PostSortBySchema, parts.join("_"));
        setSort(parsedBy.success ? parsedBy.output : "import_time", parsedOrder.success ? parsedOrder.output : "desc");
    },
});

const showAuthorDropdown = ref(false);
const authorDropdownRef = ref<HTMLElement | null>(null);
const localAuthorSearch = ref("");
const debouncedAuthorSearch = refDebounced(localAuthorSearch, 300);

watch(debouncedAuthorSearch, (newVal) => {
    authorSearchKeyword.value = newVal;
});

onClickOutside(authorDropdownRef, () => {
    showAuthorDropdown.value = false;
});

const toggleAuthor = (id: string) => {
    const index = authorIds.value.indexOf(id);
    if (index > -1) {
        authorIds.value = authorIds.value.filter((aid) => aid !== id);
    } else {
        authorIds.value = [...authorIds.value, id];
    }
};

const removeAuthor = (id: string) => {
    authorIds.value = authorIds.value.filter((aid) => aid !== id);
};

const getAuthorName = (id: string) => {
    const auth = authorById.value.get(id);
    return auth ? auth.nickname : t("common.loading");
};

const getAuthorPlatform = (id: string) => {
    const auth = authorById.value.get(id);
    return auth ? auth.platform : "";
};

const getPlatformStyle = (platform: string) => {
    switch (platform) {
        case "XHS":
            return "tone-red-500 bg-tone/12 border border-tone/27";
        case "DOUYIN":
            return "bg-foreground/5 text-foreground border border-border";
        case "BILIBILI":
            return "tone-pink-500 bg-tone/12 border border-tone/27";
        case "X":
            return "bg-muted text-foreground border border-border";
        case "TIKTOK":
            return "tone-teal-500 bg-tone/12 border border-tone/27";
        case "INSTAGRAM":
            return "tone-purple-500 bg-tone/12 border border-tone/27";
        case "YOUTUBE":
            return "tone-rose-500 bg-tone/12 border border-tone/27";
        case "ZHIHU":
            return "tone-blue-500 bg-tone/12 border border-tone/27";
        default:
            return "bg-muted text-muted-foreground border border-border";
    }
};

// Tag Dropdown States and Handlers
const showTagDropdown = ref(false);
const tagDropdownRef = ref<HTMLElement | null>(null);
const localTagSearch = ref("");

const filteredTags = computed(() => {
    const search = localTagSearch.value.trim().toLowerCase();
    if (!search) return activeTags.value;
    return activeTags.value.filter((tag) => tag.name.toLowerCase().includes(search));
});

onClickOutside(tagDropdownRef, () => {
    showTagDropdown.value = false;
});

const toggleTag = (id: string) => {
    const index = tagIds.value.indexOf(id);
    if (index > -1) {
        tagIds.value = tagIds.value.filter((tid) => tid !== id);
    } else {
        tagIds.value = [...tagIds.value, id];
    }
};

const removeTag = (id: string) => {
    tagIds.value = tagIds.value.filter((tid) => tid !== id);
};

const getTagName = (id: string) => {
    const tag = tags.value.find((item) => item.id === id);
    return tag ? tag.name : t("common.loading");
};

const getTagColor = (id: string) => {
    const tag = tags.value.find((item) => item.id === id);
    return tag ? tag.color : null;
};

const hasActiveFilters = computed(() => {
    return (
        !!source.value ||
        authorIds.value.length > 0 ||
        tagIds.value.length > 0 ||
        !!mediaType.value ||
        !!syncStatus.value ||
        !!minRating.value
    );
});

watch(
    () => [
        keyword.value,
        source.value,
        sortBy.value,
        sortOrder.value,
        [...authorIds.value],
        [...tagIds.value],
        mediaType.value,
        syncStatus.value,
        minRating.value,
        activeLibraryId.value,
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
const { width: scrollWidth } = useElementSize(scrollContainer);
const { width: windowWidth } = useWindowSize();

// Column range per scroll-container width. The grid applies every tier at once through
// container queries (see `gridColumnVars` and the grid's classes), so the server and the
// first client render agree without measuring anything. Only the view options popover reads
// the measured width, and it is never server-rendered.
const COLUMN_TIERS = [
    { minWidth: 0, minCols: 1, maxCols: 3, defaultCols: 2 },
    { minWidth: 640, minCols: 2, maxCols: 4, defaultCols: 4 },
    { minWidth: 900, minCols: 3, maxCols: 6, defaultCols: 4 },
    { minWidth: 1300, minCols: 4, maxCols: 8, defaultCols: 4 },
] as const;
type ColumnTier = (typeof COLUMN_TIERS)[number];

const columnsForTier = (tier: ColumnTier, pref: number) =>
    pref > 0 ? Math.min(Math.max(tier.minCols, pref), tier.maxCols) : tier.defaultCols;

const gridColumnVars = computed(() =>
    Object.fromEntries(COLUMN_TIERS.map((tier, i) => [`--post-grid-cols-${i}`, columnsForTier(tier, postItemColumns.value)])),
);

const currentWidth = computed(() => scrollWidth.value || windowWidth.value || 1200);
const columnBounds = computed(() => COLUMN_TIERS.findLast((tier) => currentWidth.value >= tier.minWidth) ?? COLUMN_TIERS[0]);

const activeCols = computed({
    get: () => columnsForTier(columnBounds.value, postItemColumns.value),
    set: (val: number) => {
        const { minCols, maxCols } = columnBounds.value;
        postItemColumns.value = Math.min(Math.max(minCols, val), maxCols);
    },
});

const colTicks = computed(() => {
    const { minCols, maxCols } = columnBounds.value;
    const range = maxCols - minCols;
    const ticks: { col: number; percent: number }[] = [];

    for (let c = minCols; c <= maxCols; c++) {
        const percent = range > 0 ? ((maxCols - c) / range) * 100 : 50;
        ticks.push({ col: c, percent });
    }
    return ticks.sort((a, b) => b.col - a.col);
});

const changePage = async (newPage: number) => {
    if (newPage < 1 || newPage > totalPages.value) return;
    page.value = newPage;
    if (scrollContainer.value) {
        scrollContainer.value.scrollTop = 0;
    }
};

const isPrevDisabled = computed(() => page.value <= 1 || isLoading.value);
const isNextDisabled = computed(() => page.value >= totalPages.value || isLoading.value);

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

const gridContainer = ref<HTMLElement | null>(null);

const isPostChecked = (id: string | number) => selectedPostIds.value.has(String(id));

const setPostChecked = (id: string | number, checked: boolean) => {
    const next = new Set(selectedPostIds.value);
    if (checked) {
        next.add(String(id));
        isSelectionMode.value = true;
    } else {
        next.delete(String(id));
    }
    selectedPostIds.value = next;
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

const clearSelectedPosts = () => {
    selectedPostIds.value = new Set();
};

const exitSelectionMode = () => {
    clearSelectedPosts();
    isSelectionMode.value = false;
};

const toggleVisiblePosts = () => {
    if (areAllVisiblePostsSelected.value) {
        const next = new Set(selectedPostIds.value);
        for (const id of visiblePostIds.value) {
            next.delete(id);
        }
        selectedPostIds.value = next;
        if (next.size === 0) {
            isSelectionMode.value = false;
        }
        return;
    }

    const next = new Set(selectedPostIds.value);
    for (const id of visiblePostIds.value) {
        next.add(id);
    }
    selectedPostIds.value = next;
    if (next.size > 0) {
        isSelectionMode.value = true;
    }
};

const handleMoved = () => {
    exitSelectionMode();
};

const handlePostClick = (post: Post, event: MouseEvent) => {
    if (isMultiSelectClick(event) || isSelectionMode.value || isPostChecked(post.id)) {
        event.preventDefault();
        setPostChecked(post.id, !isPostChecked(post.id));
        return;
    }

    selectPost(post.id);
};

const getColumns = () => {
    if (!gridContainer.value) return 1;
    const children = Array.from(gridContainer.value.children) as HTMLElement[];
    if (children.length < 2) return children.length || 1;

    const firstChild = children[0];
    if (!firstChild) return 1;

    const top0 = firstChild.offsetTop;
    let cols = 0;
    for (const child of children) {
        if (child.offsetTop === top0) cols++;
        else break;
    }
    return cols || 1;
};

const handleKeydown = (e: KeyboardEvent) => {
    // A menu, list or tab strip that handled the arrow key owns it.
    if (e.defaultPrevented) return;
    const target = e.target;
    // The post detail and other dialogs own their keys: while focus is inside one, and while a modal one covers the
    // grid (focus can fall to the page body). This holds whichever window listener runs first.
    if (target instanceof Element && target.closest('[role="dialog"]')) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;

    e.preventDefault();

    const postsArray = posts.value as Post[];
    const currentIndex = postsArray.findIndex((p) => p.id === selectedPostId.value);

    if (currentIndex === -1) {
        const firstPost = postsArray[0];
        if (firstPost) {
            selectPost(firstPost.id, { replace: true });
        }
        return;
    }

    const columns = getColumns();
    let nextIndex = currentIndex;

    if (e.key === "ArrowRight") nextIndex++;
    if (e.key === "ArrowLeft") nextIndex--;
    if (e.key === "ArrowDown") nextIndex += columns;
    if (e.key === "ArrowUp") nextIndex -= columns;

    if (nextIndex >= 0 && nextIndex < postsArray.length) {
        const nextPost = postsArray[nextIndex];
        if (nextPost) {
            selectPost(nextPost.id, { replace: true });

            nextTick(() => {
                const container = gridContainer.value;
                if (!container) return;

                const child = container.children[nextIndex] as HTMLElement | undefined;
                if (child) {
                    child.scrollIntoView({ block: "nearest" });
                }
            });
        }
    }
};

onMounted(() => {
    window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
    window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
    <div :style="visualViewportBottomOffsetStyle" class="flex-1 min-h-0 flex flex-col bg-background md:overflow-hidden relative">
        <PageHeader :title="$t('common.post_collections')" :count="total || undefined" class="z-30">
            <!-- Search Input (Unified height and border radius, remove shadow-sm) -->
            <div class="relative min-w-24 flex-1 sm:max-w-55 group">
                <Search
                    class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground group-focus-within:text-foreground transition-colors"
                />
                <input
                    v-model="keywordInput"
                    type="text"
                    :aria-label="$t('common.search_posts', 'Search posts')"
                    :placeholder="$t('common.search', 'Search...')"
                    class="w-full h-9 rounded-full bg-muted/45 border text-foreground text-base md:text-sm font-medium focus:outline-none focus:border-ring focus:ring-2 focus:ring-ring/50 block pl-9 pr-9 hover:bg-background focus:bg-background transition-[color,background-color,border-color,box-shadow] placeholder:text-muted-foreground"
                />
                <Button
                    v-if="keywordInput"
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="absolute right-0.5 top-1/2 -translate-y-1/2 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                    :aria-label="$t('common.clear_search', 'Clear search')"
                    @click="clearSearch"
                >
                    <X class="size-3.5" />
                </Button>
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

            <!-- Create Post Button moved to Left Sidebar -->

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

            <!-- View Options Dropdown -->
            <div ref="viewOptionsRef" class="relative shrink-0">
                <button
                    @click="showViewOptions = !showViewOptions"
                    :class="[
                        showViewOptions
                            ? 'bg-accent border-foreground/20 text-foreground hover:bg-accent'
                            : 'bg-background border-border text-muted-foreground hover:bg-accent hover:border-foreground/20 hover:text-foreground',
                    ]"
                    class="flex h-9 w-9 rounded-full sm:h-9 sm:w-auto sm:rounded-full items-center justify-center gap-1.5 px-0 sm:px-2.5 lg:px-3 border text-xs font-semibold transition-[color,background-color,border-color,transform] cursor-pointer select-none whitespace-nowrap shrink-0 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    :title="$t('grid.view_options')"
                    :aria-label="$t('grid.view_options')"
                >
                    <SlidersHorizontal class="w-3.5 h-3.5" />
                    <span class="hidden lg:inline">{{ $t("grid.view_options") }}</span>
                    <ChevronDown class="w-3 h-3 text-muted-foreground hidden lg:inline" />
                </button>

                <div
                    v-if="showViewOptions"
                    class="absolute right-0 mt-2 w-72 sm:w-80 bg-popover border rounded-2xl shadow-[0_12px_30px_-4px_rgba(15,23,42,0.16),0_4px_12px_-2px_rgba(15,23,42,0.06)] z-50 p-4 flex flex-col gap-4 animate-in fade-in slide-in-from-top-2 duration-200"
                >
                    <div class="flex items-center justify-between border-b pb-2.5">
                        <span class="text-xs font-bold text-foreground flex items-center gap-1.5">
                            <SlidersHorizontal class="w-3.5 h-3.5 text-muted-foreground" />
                            {{ $t("grid.view_options") }}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="-my-1 -mr-1.5 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                            :aria-label="$t('common.close')"
                            @click="showViewOptions = false"
                        >
                            <X />
                        </Button>
                    </div>

                    <!-- 1. Aspect Ratio Options -->
                    <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-medium text-muted-foreground">
                                {{ $t("grid.aspect_ratio") }}
                            </span>
                        </div>
                        <div class="grid grid-cols-4 gap-1.5">
                            <button
                                v-for="ratio in ['4:3', '3:4', '16:9', '1:1', '3:2', '9:16', 'auto'] as const"
                                :key="ratio"
                                @click="postItemAspectRatio = ratio"
                                :class="[
                                    postItemAspectRatio === ratio
                                        ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                                        : 'bg-muted/50 text-foreground border-border hover:bg-accent hover:text-foreground',
                                ]"
                                class="h-8 rounded-lg border text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center"
                            >
                                {{ ratio === "auto" ? $t("grid.aspect_auto") : ratio }}
                            </button>
                        </div>
                    </div>

                    <!-- 2. Discrete Card Size Segmented Control Bar -->
                    <div class="flex flex-col gap-2 border-t pt-3.5">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-medium text-muted-foreground">
                                {{ $t("grid.card_size") }}
                            </span>
                            <span class="text-xs font-bold text-foreground bg-muted px-2.5 py-0.5 rounded-full border tabular-nums">
                                {{ $t("grid.columns_count", { count: activeCols }, `${activeCols} 列`) }}
                            </span>
                        </div>
                        <div
                            class="grid gap-1 bg-muted/80 p-1 rounded-xl border"
                            :style="{ gridTemplateColumns: `repeat(${colTicks.length}, minmax(0, 1fr))` }"
                        >
                            <button
                                v-for="tick in colTicks"
                                :key="tick.col"
                                type="button"
                                @click="activeCols = tick.col"
                                :class="[
                                    activeCols === tick.col
                                        ? 'bg-background text-foreground font-bold shadow-sm border-border'
                                        : 'text-muted-foreground font-medium hover:text-foreground border-transparent hover:bg-accent/50',
                                ]"
                                class="h-7 rounded-lg text-xs transition-colors cursor-pointer flex items-center justify-center border select-none"
                            >
                                {{ $t("grid.columns_count", { count: tick.col }) }}
                            </button>
                        </div>
                    </div>

                    <!-- 3. Layout Mode Options -->
                    <div class="flex flex-col gap-2 border-t pt-3">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-medium text-muted-foreground">
                                {{ $t("grid.layout_mode") }}
                            </span>
                        </div>
                        <div class="grid grid-cols-2 gap-1.5">
                            <button
                                @click="postLayoutMode = 'grid'"
                                :class="[
                                    postLayoutMode === 'grid'
                                        ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                                        : 'bg-muted/50 text-foreground border-border hover:bg-accent hover:text-foreground',
                                ]"
                                class="h-8 rounded-lg border text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                            >
                                <LayoutGrid class="w-3.5 h-3.5" />
                                <span>{{ $t("grid.layout_grid") }}</span>
                            </button>
                            <button
                                @click="postLayoutMode = 'list'"
                                :class="[
                                    postLayoutMode === 'list'
                                        ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                                        : 'bg-muted/50 text-foreground border-border hover:bg-accent hover:text-foreground',
                                ]"
                                class="h-8 rounded-lg border text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                            >
                                <List class="w-3.5 h-3.5" />
                                <span>{{ $t("grid.layout_list") }}</span>
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </PageHeader>

        <!-- Main Workplace (Seamless Split-Pane) -->
        <div class="flex-1 flex flex-col min-h-0 min-w-0 bg-background relative overflow-hidden">
            <div
                class="transition-[max-height,padding,opacity] duration-300 ease-in-out border-b bg-muted/35 flex flex-col shrink-0"
                :class="[
                    showFilters ? 'max-h-90 p-4 sm:p-5 opacity-100 overflow-visible' : 'max-h-0 py-0! opacity-0 border-b-0 overflow-hidden',
                ]"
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
                            @click="selectSource(p.value)"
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

                    <!-- Sorting and Dropdowns row -->
                    <div class="flex flex-wrap items-center gap-4 sm:gap-6 text-xs border-t pt-3.5">
                        <!-- Sort by Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="post-sort-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("common.sort_by", "Sort by") }}:</label
                            >
                            <Select v-model="sortValue">
                                <SelectTrigger
                                    id="post-sort-select"
                                    size="sm"
                                    :aria-label="$t('common.sort_by', 'Sort by')"
                                    class="bg-background text-xs font-medium cursor-pointer"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="import_time_desc">
                                        {{ $t("common.sort_import_time_desc", "Import Time (New -> Old)") }}
                                    </SelectItem>
                                    <SelectItem value="import_time_asc">
                                        {{ $t("common.sort_import_time_asc", "Import Time (Old -> New)") }}
                                    </SelectItem>
                                    <SelectItem value="published_time_desc">
                                        {{ $t("common.sort_published_time_desc", "Creation Time (New -> Old)") }}
                                    </SelectItem>
                                    <SelectItem value="published_time_asc">
                                        {{ $t("common.sort_published_time_asc", "Creation Time (Old -> New)") }}
                                    </SelectItem>
                                    <SelectSeparator />
                                    <SelectItem value="rating_desc">
                                        {{ $t("common.sort_rating_desc", "Rating (Highest)") }}
                                    </SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <!-- Author Dropdown -->
                        <div ref="authorDropdownRef" class="flex items-center gap-2 relative">
                            <span class="text-muted-foreground font-semibold select-none">{{ $t("common.author", "Author") }}:</span>
                            <div class="relative">
                                <button
                                    @click="showAuthorDropdown = !showAuthorDropdown"
                                    type="button"
                                    class="flex items-center flex-wrap gap-1.5 bg-background hover:bg-accent/10 border hover:border-foreground/20 text-foreground rounded-lg py-2 px-2.5 text-xs font-semibold outline-none focus:ring-2 focus:ring-[#0058be]/10 cursor-pointer transition-[color,background-color,border-color,box-shadow] select-none min-h-9 min-w-48 max-w-md w-auto shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
                                >
                                    <div class="flex items-center gap-1.5 pl-1 pr-1 py-0.5 text-muted-foreground shrink-0 select-none">
                                        <User class="w-3.5 h-3.5 text-muted-foreground" />
                                        <span v-if="authorIds.length === 0" class="text-foreground font-semibold">{{
                                            $t("common.all_authors", "All Authors")
                                        }}</span>
                                    </div>
                                    <div v-if="authorIds.length > 0" class="flex flex-wrap gap-1.5 items-center">
                                        <template v-if="authorIds.length <= 2">
                                            <span
                                                v-for="id in authorIds"
                                                :key="id"
                                                class="inline-flex items-center gap-1.5 bg-muted/90 border text-foreground pl-2 pr-1 py-1 rounded text-xs font-semibold transition-colors hover:bg-accent/50 hover:text-foreground"
                                                @click.stop
                                            >
                                                <span class="truncate max-w-16 text-foreground">{{ getAuthorName(id) }}</span>
                                                <span
                                                    class="text-xs leading-3 font-bold border px-1 py-px rounded scale-95 origin-left shrink-0 animate-in fade-in"
                                                    :class="getPlatformStyle(getAuthorPlatform(id))"
                                                >
                                                    {{ $t(`platforms.${getAuthorPlatform(id)}`, getAuthorPlatform(id)) }}
                                                </span>
                                                <span
                                                    @click.stop="removeAuthor(id)"
                                                    class="text-muted-foreground hover:text-foreground transition-colors hover:bg-accent/80 p-0.5 rounded cursor-pointer shrink-0"
                                                >
                                                    <X class="w-3 h-3 stroke-[2.5]" />
                                                </span>
                                            </span>
                                        </template>
                                        <template v-else>
                                            <span
                                                class="bg-muted border text-foreground px-2 py-0.5 rounded text-xs font-bold shrink-0 animate-in fade-in"
                                            >
                                                {{
                                                    $t(
                                                        "common.n_authors_selected",
                                                        { count: authorIds.length },
                                                        `${authorIds.length} Selected`,
                                                    )
                                                }}
                                            </span>
                                        </template>
                                    </div>
                                    <ChevronDown class="w-3.5 h-3.5 text-muted-foreground shrink-0 ml-auto mr-1" />
                                </button>

                                <!-- Combobox Dropdown Card -->
                                <div
                                    v-if="showAuthorDropdown"
                                    class="absolute left-0 mt-1.5 w-64 bg-popover border rounded-xl shadow-[0_12px_30px_-4px_rgba(15,23,42,0.12),0_4px_12px_-2px_rgba(15,23,42,0.04)] z-40 p-1.5 flex flex-col gap-1.5 animate-in fade-in slide-in-from-top-1 duration-200"
                                >
                                    <div
                                        class="flex items-center border rounded-md bg-muted/25 px-2 h-8 gap-1.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50 transition-[color,background-color,border-color,box-shadow]"
                                    >
                                        <Search class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                                        <input
                                            v-model="localAuthorSearch"
                                            type="text"
                                            :placeholder="$t('common.search_authors_placeholder', 'Search authors...')"
                                            class="w-full text-base md:text-xs font-semibold bg-transparent border-0 outline-none text-foreground placeholder:text-muted-foreground"
                                        />
                                        <Button
                                            v-if="localAuthorSearch"
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="-mr-2 shrink-0 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                                            :aria-label="$t('common.clear_search', 'Clear search')"
                                            @click="localAuthorSearch = ''"
                                        >
                                            <X class="size-3.5" />
                                        </Button>
                                    </div>
                                    <div class="max-h-48 overflow-y-auto flex flex-col gap-0.5 pr-0.5 scrollbar-thin">
                                        <div
                                            v-for="author in authors"
                                            :key="author.id"
                                            @click="toggleAuthor(author.id)"
                                            class="flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-accent cursor-pointer select-none transition-colors group"
                                        >
                                            <div class="flex items-center gap-2 min-w-0">
                                                <div
                                                    class="w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 transition-colors duration-150"
                                                    :class="[
                                                        authorIds.includes(author.id)
                                                            ? 'border-primary bg-primary text-primary-foreground'
                                                            : 'border-input bg-background group-hover:border-foreground/30',
                                                    ]"
                                                >
                                                    <Check v-if="authorIds.includes(author.id)" class="w-2.5 h-2.5 stroke-3" />
                                                </div>
                                                <span class="text-xs font-semibold text-foreground truncate">
                                                    {{ author.nickname }}
                                                </span>
                                            </div>
                                            <span
                                                class="text-xs font-bold border px-1.5 py-0.5 rounded shrink-0 ml-2 shadow-[0_1px_1px_rgba(0,0,0,0.01)] transition-colors duration-150"
                                                :class="getPlatformStyle(author.platform)"
                                            >
                                                {{ $t(`platforms.${author.platform}`, author.platform) }}
                                            </span>
                                        </div>
                                        <div
                                            v-if="authors.length === 0"
                                            class="text-center py-4 text-xs text-muted-foreground font-medium select-none"
                                        >
                                            {{ $t("common.no_authors_found", "No authors found") }}
                                        </div>
                                    </div>
                                    <div
                                        v-if="authorIds.length > 0"
                                        class="border-t pt-1.5 px-1 pb-0.5 shrink-0 flex items-center justify-between"
                                    >
                                        <span class="text-xs text-muted-foreground font-semibold pl-1 select-none">
                                            {{ $t("common.n_authors_selected", { count: authorIds.length }) }}
                                        </span>
                                        <button
                                            @click="authorIds = []"
                                            type="button"
                                            class="text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-accent px-2 py-0.5 rounded transition-colors cursor-pointer"
                                        >
                                            {{ $t("common.clear_all", "Clear") }}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- Tag Dropdown -->
                        <div ref="tagDropdownRef" class="flex items-center gap-2 relative">
                            <span class="text-muted-foreground font-semibold select-none">{{ $t("common.tags", "Tags") }}:</span>
                            <div class="relative">
                                <button
                                    @click="showTagDropdown = !showTagDropdown"
                                    type="button"
                                    class="flex items-center flex-wrap gap-1.5 bg-background hover:bg-accent/10 border hover:border-foreground/20 text-foreground rounded-lg py-2 px-2.5 text-xs font-semibold outline-none focus:ring-2 focus:ring-[#0058be]/10 cursor-pointer transition-[color,background-color,border-color,box-shadow] select-none min-h-9 min-w-48 max-w-md w-auto shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
                                >
                                    <div class="flex items-center gap-1.5 pl-1 pr-1 py-0.5 text-muted-foreground shrink-0 select-none">
                                        <TagIcon class="w-3.5 h-3.5 text-muted-foreground" />
                                        <span v-if="tagIds.length === 0" class="text-foreground font-semibold">{{
                                            $t("common.all_tags", "All Tags")
                                        }}</span>
                                    </div>
                                    <div v-if="tagIds.length > 0" class="flex flex-wrap gap-1.5 items-center">
                                        <template v-if="tagIds.length <= 2">
                                            <span
                                                v-for="id in tagIds"
                                                :key="id"
                                                class="inline-flex items-center gap-1.5 border px-2 py-1 rounded text-xs font-semibold transition-opacity hover:opacity-85"
                                                :style="tagBadgeStyle(getTagColor(id))"
                                                @click.stop
                                            >
                                                <span class="truncate max-w-16 text-foreground">{{ getTagName(id) }}</span>
                                                <span
                                                    @click.stop="removeTag(id)"
                                                    class="text-muted-foreground hover:text-foreground transition-colors hover:bg-accent/80 p-0.5 rounded cursor-pointer shrink-0"
                                                >
                                                    <X class="w-3 h-3 stroke-[2.5]" />
                                                </span>
                                            </span>
                                        </template>
                                        <template v-else>
                                            <span
                                                class="bg-muted border text-foreground px-2 py-0.5 rounded text-xs font-bold shrink-0 animate-in fade-in"
                                            >
                                                {{ $t("common.n_tags_selected", { count: tagIds.length }, `${tagIds.length} Selected`) }}
                                            </span>
                                        </template>
                                    </div>
                                    <ChevronDown class="w-3.5 h-3.5 text-muted-foreground shrink-0 ml-auto mr-1" />
                                </button>

                                <!-- Combobox Dropdown Card -->
                                <div
                                    v-if="showTagDropdown"
                                    class="absolute right-0 mt-1.5 w-64 bg-popover border rounded-xl shadow-[0_12px_30px_-4px_rgba(15,23,42,0.12),0_4px_12px_-2px_rgba(15,23,42,0.04)] z-40 p-1.5 flex flex-col gap-1.5 animate-in fade-in slide-in-from-top-1 duration-200"
                                >
                                    <div
                                        class="flex items-center border rounded-md bg-muted/25 px-2 h-8 gap-1.5 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50 transition-[color,background-color,border-color,box-shadow]"
                                    >
                                        <Search class="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                                        <input
                                            v-model="localTagSearch"
                                            type="text"
                                            :placeholder="$t('common.search_tags_placeholder', 'Search tags...')"
                                            class="w-full text-base md:text-xs font-semibold bg-transparent border-0 outline-none text-foreground placeholder:text-muted-foreground"
                                        />
                                        <Button
                                            v-if="localTagSearch"
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="-mr-2 shrink-0 rounded-full text-muted-foreground hover:text-foreground cursor-pointer"
                                            :aria-label="$t('common.clear_search', 'Clear search')"
                                            @click="localTagSearch = ''"
                                        >
                                            <X class="size-3.5" />
                                        </Button>
                                    </div>
                                    <div class="max-h-48 overflow-y-auto flex flex-col gap-0.5 pr-0.5 scrollbar-thin">
                                        <div
                                            v-for="tag in filteredTags"
                                            :key="tag.id"
                                            @click="toggleTag(tag.id)"
                                            class="flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-accent cursor-pointer select-none transition-colors group"
                                        >
                                            <div class="flex items-center gap-2 min-w-0">
                                                <div
                                                    class="w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 transition-colors duration-150"
                                                    :class="[
                                                        tagIds.includes(tag.id)
                                                            ? 'border-primary bg-primary text-primary-foreground'
                                                            : 'border-input bg-background group-hover:border-foreground/30',
                                                    ]"
                                                >
                                                    <Check v-if="tagIds.includes(tag.id)" class="w-2.5 h-2.5 stroke-3" />
                                                </div>
                                                <span class="text-xs font-semibold text-foreground truncate">
                                                    {{ tag.name }}
                                                </span>
                                            </div>
                                            <span
                                                v-if="tag.color"
                                                class="w-2 h-2 rounded-full shrink-0 ml-2 shadow-[0_1px_1px_rgba(0,0,0,0.01)]"
                                                :style="{ backgroundColor: normalizeTagColor(tag.color) }"
                                            ></span>
                                        </div>
                                        <div
                                            v-if="filteredTags.length === 0"
                                            class="text-center py-4 text-xs text-muted-foreground font-medium select-none"
                                        >
                                            {{ $t("common.no_tags_found", "No tags found") }}
                                        </div>
                                    </div>
                                    <div
                                        v-if="tagIds.length > 0"
                                        class="border-t pt-1.5 px-1 pb-0.5 shrink-0 flex items-center justify-between"
                                    >
                                        <span class="text-xs text-muted-foreground font-semibold pl-1 select-none">
                                            {{ $t("common.n_tags_selected", { count: tagIds.length }) }}
                                        </span>
                                        <button
                                            @click="tagIds = []"
                                            type="button"
                                            class="text-xs font-bold text-muted-foreground hover:text-foreground hover:bg-accent px-2 py-0.5 rounded transition-colors cursor-pointer"
                                        >
                                            {{ $t("common.clear_all", "Clear") }}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- Media Type Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="post-media-type-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("common.media_type", "Media Type") }}:</label
                            >
                            <Select v-model="mediaTypeValue">
                                <SelectTrigger
                                    id="post-media-type-select"
                                    size="sm"
                                    :aria-label="$t('common.media_type', 'Media Type')"
                                    class="bg-background text-xs font-medium cursor-pointer"
                                >
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="ALL">{{ $t("common.all_media_types", "All Types") }}</SelectItem>
                                    <SelectItem value="IMAGE">{{ $t("common.media_type_image", "Image") }}</SelectItem>
                                    <SelectItem value="VIDEO">{{ $t("common.media_type_video", "Video") }}</SelectItem>
                                    <SelectItem value="LIVE_PHOTO">{{ $t("common.media_type_live_photo", "Live Photo") }}</SelectItem>
                                    <SelectItem value="AUDIO">{{ $t("common.media_type_audio", "Audio") }}</SelectItem>
                                    <SelectItem value="PDF">{{ $t("common.media_type_pdf", "PDF") }}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        <!-- Sync Status Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="post-sync-status-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("sync.filter.label") }}:</label
                            >
                            <Select v-model="syncStatusValue">
                                <SelectTrigger
                                    id="post-sync-status-select"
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

                        <RatingFilterSelect id="post-rating-select" v-model="minRating" />

                        <!-- Items per Page Dropdown -->
                        <div class="flex items-center gap-2">
                            <label for="post-page-size-select" class="text-muted-foreground font-semibold select-none cursor-pointer"
                                >{{ $t("grid.items_per_page_label", "Page size") }}:</label
                            >
                            <Select v-model="pageSizeValue">
                                <SelectTrigger
                                    id="post-page-size-select"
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

            <!-- Content -->
            <div ref="scrollContainer" class="@container flex-1 overflow-y-auto p-4 sm:p-6 bg-muted/15">
                <!-- Skeletons when loading -->
                <div v-if="isLoading" class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
                    <div v-for="i in 8" :key="i" class="rounded-2xl border bg-card p-3.5 flex flex-col gap-3 animate-pulse">
                        <div class="aspect-4/3 rounded-xl bg-muted w-full"></div>
                        <div class="h-4 bg-muted/80 rounded w-3/4"></div>
                        <div class="h-3 bg-muted rounded w-1/2"></div>
                    </div>
                </div>

                <LoadError v-else-if="isLoadingError" :message="$t('common.load_error.posts')" @retry="refetchPosts()" />

                <!-- Empty State -->
                <div
                    v-else-if="!posts || posts.length === 0"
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
                                : $t("common.no_posts_title", "No posts yet")
                        }}
                    </h2>
                    <p class="text-xs text-muted-foreground max-w-sm mb-4">
                        {{
                            keyword || hasActiveFilters
                                ? $t("common.no_results_desc", "Try adjusting your search query or filters.")
                                : $t("common.no_posts_desc", "Create or import posts to get started.")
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

                <!-- Posts Grid / List -->
                <div
                    v-else
                    ref="gridContainer"
                    class="pb-[calc(3.75rem+env(safe-area-inset-bottom)+var(--visual-viewport-bottom-offset,0))] sm:pb-0 transition-[padding] duration-300"
                    :class="
                        postLayoutMode === 'list'
                            ? 'flex flex-col gap-3'
                            : 'grid gap-2.5 sm:gap-4 grid-cols-[repeat(var(--post-grid-cols-0),minmax(0,1fr))] @min-[640px]:grid-cols-[repeat(var(--post-grid-cols-1),minmax(0,1fr))] @min-[900px]:grid-cols-[repeat(var(--post-grid-cols-2),minmax(0,1fr))] @min-[1300px]:grid-cols-[repeat(var(--post-grid-cols-3),minmax(0,1fr))]'
                    "
                    :style="postLayoutMode === 'list' ? undefined : gridColumnVars"
                >
                    <PostCard
                        v-for="(post, index) in posts"
                        :key="post.id"
                        :post="post"
                        :is-selected="selectedPostId === post.id"
                        :is-checked="isPostChecked(post.id)"
                        :show-checkbox="isSelectionMode || isPostChecked(post.id)"
                        :data-index="index"
                        @toggle-checked="setPostChecked(post.id, $event)"
                        @click="handlePostClick(post, $event)"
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
                            <div v-if="!isSelectionMode && selectedPostCount === 0" class="flex sm:hidden items-center p-0.5">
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
                                    <PaginationEllipsis v-else-if="p.type === 'ellipsis'" class="w-9 h-9 flex items-center justify-center">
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
            v-if="isSelectionMode || selectedPostCount > 0"
            :post-ids="selectedPostIdList"
            :posts="selectedPosts"
            :media-ids="[]"
            :all-visible-selected="areAllVisiblePostsSelected"
            :can-select-visible="visiblePostIds.length > 0"
            @toggle-visible="toggleVisiblePosts"
            @moved="handleMoved"
            @cancel="exitSelectionMode"
        />

        <PostCreateDialog v-model:open="isCreatePostOpen" @created="refetchPosts()" />
    </div>
</template>
