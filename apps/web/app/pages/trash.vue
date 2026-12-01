<script setup lang="ts">
import { ref, computed, watch } from "vue";
import * as v from "valibot";
import { useDebouncedSearch } from "@/composables/useDebouncedSearch";
import { useTrashFilters } from "@/composables/useTrashFilters";
import { useLibraryStore } from "@/stores/library";
import { TrashTypeSchema, type TrashType } from "@/utils/filter-schemas";
import { useDeleteTrashItems, useEmptyTrash, useRestoreTrashItems, useTrashListQuery, type TrashItem } from "@/queries/trash";
import { useActiveLibrary } from "@/queries/libraries";
import {
    Trash2,
    RotateCcw,
    Search,
    AlertTriangle,
    Layers,
    FileText,
    Image as ImageIcon,
    Video,
    Music,
    FileCode,
    CheckSquare,
    Square,
    Loader2,
    Inbox,
    X,
    LayoutGrid,
    List,
    Check,
    Eye,
} from "@lucide/vue";
import LocalTime from "@/components/LocalTime.vue";
import TrashPostPreviewDialog from "@/components/TrashPostPreviewDialog.vue";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import PageHeader from "@/components/PageHeader.vue";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PaginationRoot, PaginationList, PaginationListItem, PaginationPrev, PaginationNext, PaginationEllipsis } from "reka-ui";
import { toast } from "vue-sonner";
import { getMediaTypeLabel } from "@/utils/media";

const { t, te } = useI18n();
useHead({ title: () => t("trash.title") });
const { activeTab, keyword, page, count } = useTrashFilters();
const { input: keywordInput, clear: clearKeyword } = useDebouncedSearch(keyword, 400);
const libraryStore = useLibraryStore();

const selectedItemIds = ref<Set<string>>(new Set());
const selectedItemsCount = computed(() => selectedItemIds.value.size);
const toggleSelectItem = (id: string) => {
    const next = new Set(selectedItemIds.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedItemIds.value = next;
};
const deselectAll = () => {
    selectedItemIds.value = new Set();
};

watch(activeTab, () => {
    deselectAll();
});

watch(
    () => libraryStore.selectedLibraryId,
    () => {
        deselectAll();
        if (page.value !== 1) page.value = 1;
    },
);

const setActiveTab = (value: string | number) => {
    const parsed = v.safeParse(TrashTypeSchema, value);
    if (parsed.success) {
        activeTab.value = parsed.output;
    }
};

const trashQuery = useTrashListQuery();
const { items, total, isLoading, isLoadingError, refetch: refetchTrash } = trashQuery;
useServerPrefetch(trashQuery);
const { mutateAsync: restoreItems } = useRestoreTrashItems();
const { mutateAsync: deleteItems } = useDeleteTrashItems();
const { mutateAsync: emptyTrash } = useEmptyTrash();

const selectedItems = computed(() => items.value.filter((item) => selectedItemIds.value.has(item.id)));
const areAllVisibleSelected = computed(() => items.value.length > 0 && items.value.every((item) => selectedItemIds.value.has(item.id)));
const selectAllVisible = () => {
    const next = new Set(selectedItemIds.value);
    for (const item of items.value) next.add(item.id);
    selectedItemIds.value = next;
};

const formatTrashItemType = (item: TrashItem): string => {
    if (item.item_type === "post") {
        return t("trash.item_type.post");
    }
    const typeKey = item.type?.toLowerCase();
    const key = `trash.item_type.${typeKey}`;
    if (te(key)) {
        return t(key);
    }
    return getMediaTypeLabel(item.type, t);
};

const formatSource = (source?: string | null): string => {
    if (!source) return "";
    const key = `platforms.${source}`;
    return te(key) ? t(key) : source;
};

const getItemTitle = (item: TrashItem | null): string => {
    if (!item) return "";
    const title = item.title?.trim();
    if (title && title.toLowerCase() !== "untitled") return title;
    const desc = item.description?.trim();
    if (desc) return desc;
    return item.item_type === "post" ? t("trash.untitled_post") : t("trash.untitled_media");
};

// View Mode: grid or table
const viewMode = ref<"grid" | "table">("grid");

// Modal States
const isSingleDeleteOpen = ref(false);
const singleDeleteItem = ref<TrashItem | null>(null);

const isBatchDeleteOpen = ref(false);
const isEmptyTrashOpen = ref(false);

const isPreviewOpen = ref(false);
const previewItem = ref<TrashItem | null>(null);

const isActionLoading = ref(false);

const openPreview = (item: TrashItem) => {
    previewItem.value = item;
    isPreviewOpen.value = true;
};

const handlePreviewRestore = async (item: TrashItem) => {
    await handleSingleRestore(item);
    isPreviewOpen.value = false;
    previewItem.value = null;
};

const handlePreviewDelete = (item: TrashItem) => {
    openSingleDeleteModal(item);
};

const tabs: Array<{ key: TrashType; label: string }> = [
    { key: "all", label: "trash.tabs.all" },
    { key: "post", label: "trash.tabs.posts" },
    { key: "media", label: "trash.tabs.media" },
];

const { activeLibrary } = useActiveLibrary();
const subtitleText = computed(() => {
    const libName = activeLibrary.value?.name;
    if (!libName || libName === "Default Library") {
        return "";
    }
    return libName;
});

const totalPages = computed(() => Math.ceil((total.value || 0) / (count.value || 20)));

const getItemCover = (item: TrashItem): string | null => previewThumbnailUrl(item.previews);

// Single Item Actions
const handleSingleRestore = async (item: TrashItem) => {
    isActionLoading.value = true;
    try {
        await restoreItems([item]);
        const next = new Set(selectedItemIds.value);
        next.delete(item.id);
        selectedItemIds.value = next;
        toast.success(t("trash.toasts.restore_success"));
    } catch {
        toast.error(t("trash.toasts.restore_failed"));
    } finally {
        isActionLoading.value = false;
    }
};

const openSingleDeleteModal = (item: TrashItem) => {
    singleDeleteItem.value = item;
    isSingleDeleteOpen.value = true;
};

const confirmSingleDelete = async () => {
    if (!singleDeleteItem.value) return;
    isActionLoading.value = true;
    try {
        const deletedId = singleDeleteItem.value.id;
        await deleteItems([singleDeleteItem.value]);
        const next = new Set(selectedItemIds.value);
        next.delete(deletedId);
        selectedItemIds.value = next;
        toast.success(t("trash.toasts.delete_success"));
        if (previewItem.value?.id === deletedId) {
            isPreviewOpen.value = false;
            previewItem.value = null;
        }
        isSingleDeleteOpen.value = false;
        singleDeleteItem.value = null;
    } catch {
        toast.error(t("trash.toasts.delete_failed"));
    } finally {
        isActionLoading.value = false;
    }
};

// Batch Actions
const handleBatchRestore = async () => {
    if (selectedItemsCount.value === 0) return;
    isActionLoading.value = true;
    try {
        await restoreItems(selectedItems.value);
        deselectAll();
        toast.success(t("trash.toasts.restore_success"));
    } catch {
        toast.error(t("trash.toasts.restore_failed"));
    } finally {
        isActionLoading.value = false;
    }
};

const confirmBatchDelete = async () => {
    if (selectedItemsCount.value === 0) return;
    isActionLoading.value = true;
    try {
        await deleteItems(selectedItems.value);
        deselectAll();
        toast.success(t("trash.toasts.delete_success"));
        isBatchDeleteOpen.value = false;
    } catch {
        toast.error(t("trash.toasts.delete_failed"));
    } finally {
        isActionLoading.value = false;
    }
};

// Empty Trash
const confirmEmptyTrash = async () => {
    isActionLoading.value = true;
    try {
        await emptyTrash();
        deselectAll();
        toast.success(t("trash.toasts.empty_success"));
        isEmptyTrashOpen.value = false;
    } catch {
        toast.error(t("trash.toasts.empty_failed"));
    } finally {
        isActionLoading.value = false;
    }
};
</script>

<template>
    <div class="h-full flex flex-col bg-background select-none overflow-hidden">
        <!-- Top Clean Header (Strictly matching tags.vue header) -->
        <PageHeader :title="$t('trash.title')" :subtitle="subtitleText">
            <div class="relative min-w-24 flex-1 sm:max-w-64">
                <Search class="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                    v-model="keywordInput"
                    type="text"
                    :aria-label="$t('trash.search_placeholder')"
                    :placeholder="$t('trash.search_placeholder')"
                    class="pl-8 pr-9 h-9 w-full bg-muted/50 hover:bg-accent/50 focus:bg-background text-base md:text-xs rounded-lg border focus:ring-1 focus:ring-ring transition-[color,background-color,border-color,box-shadow] duration-200 placeholder:text-muted-foreground text-foreground"
                />
                <Button
                    v-if="keywordInput"
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="absolute right-0.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    :aria-label="$t('common.clear_search')"
                    @click="clearKeyword"
                >
                    <X class="size-3.5" />
                </Button>
            </div>

            <Button variant="destructive" class="shrink-0" :disabled="total === 0 || isActionLoading" @click="isEmptyTrashOpen = true">
                <Trash2 />
                <span class="sr-only sm:not-sr-only">{{ $t("trash.actions.empty_trash") }}</span>
            </Button>
        </PageHeader>

        <!-- Main Workplace (Seamless Split-Pane) -->
        <div class="flex-1 flex flex-col min-w-0 min-h-0 bg-background relative overflow-hidden">
            <!-- Unified Card Toolbar Strip -->
            <div
                class="px-4 md:px-6 py-2.5 sm:py-0 border-b bg-background flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 sm:h-12 shrink-0 select-none"
            >
                <Tabs :model-value="activeTab" class="h-10 min-w-0 sm:h-full" @update:model-value="setActiveTab($event)">
                    <TabsList variant="line" class="w-full">
                        <TabsTrigger v-for="tab in tabs" :key="tab.key" :value="tab.key">
                            <span>{{ $t(tab.label) }}</span>
                            <span
                                v-if="activeTab === tab.key && total !== undefined"
                                class="rounded-full bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground tabular-nums"
                            >
                                {{ total }}
                            </span>
                        </TabsTrigger>
                    </TabsList>
                </Tabs>

                <!-- Right: Select All & View Switcher -->
                <div class="flex items-center justify-between sm:justify-end gap-3 sm:gap-4 text-xs font-semibold w-full sm:w-auto">
                    <!-- Select All Checkbox -->
                    <div
                        v-if="items.length > 0"
                        class="flex items-center gap-2 select-none cursor-pointer group"
                        @click="areAllVisibleSelected ? deselectAll() : selectAllVisible()"
                    >
                        <Checkbox
                            :model-value="areAllVisibleSelected"
                            :aria-label="areAllVisibleSelected ? $t('trash.actions.deselect_all') : $t('trash.actions.select_all')"
                            class="w-4 h-4 text-foreground focus-visible:ring-ring pointer-events-none"
                        />
                        <span class="text-xs sm:text-sm font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                            {{ areAllVisibleSelected ? $t("trash.actions.deselect_all") : $t("trash.actions.select_all") }}
                        </span>
                    </div>

                    <div v-if="selectedItemsCount > 0" class="h-3.5 w-px bg-border" />

                    <!-- Batch Action Button -->
                    <div v-if="selectedItemsCount > 0" class="flex items-center gap-1.5">
                        <Button
                            @click="handleBatchRestore"
                            variant="outline"
                            :disabled="isActionLoading"
                            class="h-8 gap-1.5 px-2.5 border-border bg-muted/50 hover:bg-accent text-foreground font-bold text-xs cursor-pointer shadow-xs rounded-lg"
                        >
                            <RotateCcw class="w-3.5 h-3.5 text-muted-foreground" />
                            <span>{{ $t("trash.actions.batch_restore") }} ({{ selectedItemsCount }})</span>
                        </Button>
                        <Button
                            @click="isBatchDeleteOpen = true"
                            variant="destructive"
                            :disabled="isActionLoading"
                            class="h-8 gap-1.5 px-2.5 font-bold text-xs cursor-pointer shadow-xs rounded-lg"
                        >
                            <Trash2 class="w-3.5 h-3.5" />
                            <span>{{ $t("trash.actions.batch_delete") }}</span>
                        </Button>
                    </div>

                    <div class="h-3.5 w-px bg-border" />

                    <!-- View Switcher (Grid vs Table) -->
                    <div class="flex items-center bg-muted p-0.5 rounded-lg border">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            class="cursor-pointer"
                            :class="
                                viewMode === 'grid'
                                    ? 'bg-background text-foreground shadow-xs hover:bg-background dark:hover:bg-background'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                            :title="$t('trash.views.grid')"
                            :aria-label="$t('trash.views.grid')"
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
                                    ? 'bg-background text-foreground shadow-xs hover:bg-background dark:hover:bg-background'
                                    : 'text-muted-foreground hover:text-foreground'
                            "
                            :title="$t('trash.views.table')"
                            :aria-label="$t('trash.views.table')"
                            :aria-pressed="viewMode === 'table'"
                            @click="viewMode = 'table'"
                        >
                            <List aria-hidden="true" />
                        </Button>
                    </div>
                </div>
            </div>

            <!-- Main Scroll Content Area -->
            <div class="flex-1 min-h-0 overflow-y-auto p-4 md:p-6 bg-background">
                <!-- Loading Skeletons -->
                <div v-if="isLoading" class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                    <div v-for="i in 10" :key="i" class="bg-card rounded-xl p-2.5 border shadow-xs flex flex-col gap-2.5 animate-pulse">
                        <div class="aspect-4/3 bg-muted rounded-lg w-full" />
                        <div class="space-y-2 mt-1">
                            <div class="h-3.5 bg-muted rounded-sm w-3/4" />
                            <div class="h-3 bg-muted rounded-sm w-1/2" />
                        </div>
                    </div>
                </div>

                <LoadError v-else-if="isLoadingError" :message="$t('common.load_error.trash')" @retry="refetchTrash()" />

                <!-- Empty State -->
                <div v-else-if="items.length === 0" class="h-full min-h-[360px] flex flex-col items-center justify-center p-8 text-center">
                    <div
                        class="w-12 h-12 rounded-xl bg-muted/50 border shadow-xs flex items-center justify-center text-muted-foreground mb-3"
                    >
                        <Inbox class="w-6 h-6 stroke-[1.5] text-muted-foreground" aria-hidden="true" />
                    </div>
                    <h2 class="text-sm font-semibold text-foreground tracking-tight">
                        {{ $t("trash.empty_state.title") }}
                    </h2>
                    <p class="text-xs text-muted-foreground mt-1 max-w-xs leading-relaxed">
                        {{ $t("trash.empty_state.desc") }}
                    </p>
                </div>

                <!-- View 1: Grid View -->
                <div
                    v-else-if="viewMode === 'grid'"
                    class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4"
                >
                    <ContextMenu v-for="item in items" :key="item.id">
                        <ContextMenuTrigger as-child>
                            <div
                                class="group relative bg-card rounded-xl p-2.5 border shadow-xs hover:shadow-sm hover:border-foreground/20 transition-[background-color,border-color,box-shadow] duration-200 flex flex-col justify-between cursor-pointer"
                                :class="selectedItemIds.has(item.id) ? 'ring-2 ring-primary border-transparent bg-muted/20' : ''"
                                @click="openPreview(item)"
                            >
                                <!-- Checkbox Overlay -->
                                <div
                                    class="absolute top-4 left-4 z-20 transition-opacity"
                                    :class="
                                        selectedItemIds.has(item.id)
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                                    "
                                    @click.stop
                                >
                                    <Checkbox
                                        :model-value="selectedItemIds.has(item.id)"
                                        :aria-label="$t('common.select_item', { name: getItemTitle(item) })"
                                        class="size-4.5 border-white/90 bg-white/95 shadow-sm data-[state=checked]:bg-primary data-[state=checked]:border-primary rounded-sm"
                                        @update:model-value="toggleSelectItem(item.id)"
                                    />
                                </div>

                                <!-- Hover Quick Actions (Top Right) -->
                                <div
                                    class="absolute top-4 right-4 z-20 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity"
                                    @click.stop
                                >
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon-sm"
                                        class="bg-background/95 hover:bg-background text-muted-foreground hover:text-foreground cursor-pointer"
                                        :title="$t('trash.actions.preview')"
                                        :aria-label="$t('trash.actions.preview')"
                                        @click="openPreview(item)"
                                    >
                                        <Eye class="size-3.5" />
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon-sm"
                                        class="bg-background/95 hover:bg-background text-muted-foreground hover:text-foreground cursor-pointer"
                                        :title="$t('trash.actions.restore')"
                                        :aria-label="$t('trash.actions.restore')"
                                        :disabled="isActionLoading"
                                        @click="handleSingleRestore(item)"
                                    >
                                        <RotateCcw class="size-3.5" />
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon-sm"
                                        class="bg-background/95 hover:bg-destructive/10 text-destructive hover:text-destructive cursor-pointer"
                                        :title="$t('trash.actions.permanent_delete')"
                                        :aria-label="$t('trash.actions.permanent_delete')"
                                        :disabled="isActionLoading"
                                        @click="openSingleDeleteModal(item)"
                                    >
                                        <Trash2 class="size-3.5" />
                                    </Button>
                                </div>

                                <!-- Preview Image / Poster Container -->
                                <div class="relative aspect-4/3 rounded-lg overflow-hidden bg-muted ring-1 ring-black/5 shrink-0">
                                    <img
                                        v-if="getItemCover(item)"
                                        :src="getItemCover(item)!"
                                        :alt="getItemTitle(item)"
                                        class="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                                        loading="lazy"
                                    />
                                    <div v-else class="w-full h-full flex items-center justify-center text-muted-foreground">
                                        <FileText v-if="item.item_type === 'post'" class="w-8 h-8" />
                                        <ImageIcon v-else-if="item.type === 'IMAGE'" class="w-8 h-8" />
                                        <Video v-else class="w-8 h-8" />
                                    </div>

                                    <!-- Badge overlay -->
                                    <div
                                        class="absolute top-1.5 right-1.5 flex items-center gap-1 z-10 pointer-events-none group-hover:opacity-0 transition-opacity"
                                    >
                                        <span
                                            v-if="item.item_type === 'post' && item.media_count > 1"
                                            class="bg-black/60 text-white text-xs font-medium px-1.5 py-0.5 rounded-sm flex items-center gap-1 backdrop-blur-sm shadow-xs tabular-nums"
                                        >
                                            <Layers class="w-3 h-3" />
                                            <span>{{ item.media_count }}</span>
                                        </span>

                                        <span
                                            class="text-xs font-medium px-1.5 py-0.5 rounded-sm backdrop-blur-md shadow-xs border bg-card/90 border-tone/27"
                                            :class="
                                                item.item_type === 'post'
                                                    ? 'tone-amber-500'
                                                    : item.type === 'VIDEO'
                                                      ? 'tone-purple-500'
                                                      : item.type === 'AUDIO'
                                                        ? 'tone-emerald-500'
                                                        : 'tone-blue-500'
                                            "
                                        >
                                            {{ formatTrashItemType(item) }}
                                        </span>
                                    </div>
                                </div>

                                <!-- Card Info -->
                                <div class="flex flex-col mt-2.5 mb-0.5 px-0.5 flex-1 justify-between">
                                    <div>
                                        <h2
                                            class="text-xs font-semibold text-foreground line-clamp-1 group-hover:text-foreground transition-colors"
                                        >
                                            {{ getItemTitle(item) }}
                                        </h2>

                                        <div class="flex items-center gap-1.5 mt-1 text-xs text-muted-foreground">
                                            <span
                                                v-if="item.item_type === 'post' && item.author_name"
                                                class="font-medium text-muted-foreground truncate max-w-[120px]"
                                            >
                                                {{ item.author_name }}
                                            </span>
                                            <span
                                                v-if="item.source && item.source !== 'UNKNOWN'"
                                                class="text-xs px-1 py-0.5 bg-muted text-muted-foreground rounded-sm border"
                                            >
                                                {{ formatSource(item.source) }}
                                            </span>
                                        </div>
                                    </div>

                                    <div class="text-xs text-muted-foreground mt-2 font-medium font-mono tabular-nums">
                                        <i18n-t keypath="trash.recycled_at" scope="global">
                                            <template #time><LocalTime :value="item.recycle_time" /></template>
                                        </i18n-t>
                                    </div>
                                </div>
                            </div>
                        </ContextMenuTrigger>

                        <ContextMenuContent class="w-44 rounded-lg shadow-xl border-border">
                            <ContextMenuItem class="flex items-center gap-2 text-xs py-1.5 cursor-pointer" @click="openPreview(item)">
                                <Eye class="w-3.5 h-3.5 text-muted-foreground" />
                                <span>{{ $t("trash.actions.preview") }}</span>
                            </ContextMenuItem>
                            <ContextMenuItem
                                class="flex items-center gap-2 text-xs py-1.5 cursor-pointer"
                                @click="handleSingleRestore(item)"
                            >
                                <RotateCcw class="w-3.5 h-3.5 text-muted-foreground" />
                                <span>{{ $t("trash.actions.restore") }}</span>
                            </ContextMenuItem>
                            <ContextMenuItem
                                class="flex items-center gap-2 text-xs py-1.5 text-destructive focus:text-destructive focus:bg-destructive/10 cursor-pointer"
                                @click="openSingleDeleteModal(item)"
                            >
                                <Trash2 class="w-3.5 h-3.5 text-destructive" />
                                <span>{{ $t("trash.actions.permanent_delete") }}</span>
                            </ContextMenuItem>
                        </ContextMenuContent>
                    </ContextMenu>
                </div>

                <!-- View 2: Table View -->
                <div v-else class="w-full overflow-x-auto border rounded-xl shadow-xs">
                    <table class="w-full text-left border-collapse text-xs min-w-[640px]">
                        <thead>
                            <tr class="text-xs font-medium text-muted-foreground bg-muted/35 border-b whitespace-nowrap">
                                <th class="w-10 px-4 py-2.5 text-center">
                                    <Checkbox
                                        :model-value="areAllVisibleSelected"
                                        :aria-label="$t('trash.actions.select_all')"
                                        class="size-4 rounded-sm"
                                        @update:model-value="areAllVisibleSelected ? deselectAll() : selectAllVisible()"
                                    />
                                </th>
                                <th class="w-16 px-3 py-2.5">{{ $t("trash.table.preview") }}</th>
                                <th class="min-w-48 px-4 py-2.5">{{ $t("trash.table.name") }}</th>
                                <th class="w-28 px-4 py-2.5">{{ $t("trash.table.type") }}</th>
                                <th class="w-40 px-4 py-2.5">{{ $t("trash.table.author_source") }}</th>
                                <th class="w-44 px-4 py-2.5">{{ $t("trash.table.recycled_time") }}</th>
                                <th class="w-32 px-4 py-2.5 text-right">{{ $t("trash.table.actions") }}</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y">
                            <tr
                                v-for="item in items"
                                :key="item.id"
                                class="hover:bg-accent/70 transition-colors group cursor-pointer"
                                :class="selectedItemIds.has(item.id) ? 'bg-accent' : ''"
                                @click="openPreview(item)"
                            >
                                <td class="px-4 py-2.5 text-center" @click.stop>
                                    <Checkbox
                                        :model-value="selectedItemIds.has(item.id)"
                                        :aria-label="$t('common.select_item', { name: getItemTitle(item) })"
                                        class="size-4 rounded-sm"
                                        @update:model-value="toggleSelectItem(item.id)"
                                    />
                                </td>
                                <td class="px-3 py-2">
                                    <div
                                        class="w-9 h-9 rounded-md overflow-hidden bg-muted ring-1 ring-black/5 shrink-0 flex items-center justify-center"
                                    >
                                        <img
                                            v-if="getItemCover(item)"
                                            :src="getItemCover(item)!"
                                            :alt="getItemTitle(item)"
                                            class="w-full h-full object-cover"
                                            loading="lazy"
                                        />
                                        <FileText v-else-if="item.item_type === 'post'" class="w-4 h-4 text-muted-foreground" />
                                        <ImageIcon v-else-if="item.type === 'IMAGE'" class="w-4 h-4 text-muted-foreground" />
                                        <Video v-else class="w-4 h-4 text-muted-foreground" />
                                    </div>
                                </td>
                                <td class="px-4 py-2.5">
                                    <div class="font-semibold text-foreground group-hover:text-foreground line-clamp-1">
                                        {{ getItemTitle(item) }}
                                    </div>
                                    <div v-if="item.description && item.title" class="text-xs text-muted-foreground line-clamp-1 mt-0.5">
                                        {{ item.description }}
                                    </div>
                                </td>
                                <td class="px-4 py-2.5">
                                    <span
                                        class="text-xs font-medium px-1.5 py-0.5 rounded-sm border bg-tone/12 border-tone/27"
                                        :class="
                                            item.item_type === 'post'
                                                ? 'tone-amber-500'
                                                : item.type === 'VIDEO'
                                                  ? 'tone-purple-500'
                                                  : item.type === 'AUDIO'
                                                    ? 'tone-emerald-500'
                                                    : 'tone-blue-500'
                                        "
                                    >
                                        {{ formatTrashItemType(item) }}
                                    </span>
                                </td>
                                <td class="px-4 py-2.5">
                                    <div class="flex items-center gap-1.5">
                                        <span
                                            v-if="item.item_type === 'post' && item.author_name"
                                            class="font-medium text-muted-foreground truncate max-w-[100px]"
                                        >
                                            {{ item.author_name }}
                                        </span>
                                        <span
                                            v-if="item.source && item.source !== 'UNKNOWN'"
                                            class="text-xs px-1 py-0.2 bg-muted text-muted-foreground rounded-sm border"
                                        >
                                            {{ formatSource(item.source) }}
                                        </span>
                                    </div>
                                </td>
                                <td class="px-4 py-2.5 text-muted-foreground font-mono text-xs tabular-nums">
                                    <LocalTime :value="item.recycle_time" />
                                </td>
                                <td class="px-4 py-2.5 text-right" @click.stop>
                                    <div class="flex items-center justify-end gap-1">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                                            :title="$t('trash.actions.preview')"
                                            :aria-label="$t('trash.actions.preview')"
                                            @click="openPreview(item)"
                                        >
                                            <Eye />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="text-muted-foreground hover:text-foreground cursor-pointer"
                                            :title="$t('trash.actions.restore')"
                                            :aria-label="$t('trash.actions.restore')"
                                            :disabled="isActionLoading"
                                            @click="handleSingleRestore(item)"
                                        >
                                            <RotateCcw />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            class="text-muted-foreground hover:text-destructive hover:bg-destructive/10 cursor-pointer"
                                            :title="$t('trash.actions.permanent_delete')"
                                            :aria-label="$t('trash.actions.permanent_delete')"
                                            :disabled="isActionLoading"
                                            @click="openSingleDeleteModal(item)"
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

            <!-- Card Bottom Pagination Strip -->
            <div v-if="totalPages > 1" class="px-6 py-2.5 shrink-0 bg-muted/50 border-t flex items-center justify-between text-xs">
                <div class="text-muted-foreground font-medium tabular-nums">
                    {{ $t("grid.showing_items", { count: total }) }}
                </div>

                <PaginationRoot
                    :page="page"
                    :items-per-page="count"
                    :total="total"
                    :sibling-count="1"
                    show-edges
                    @update:page="page = $event"
                >
                    <PaginationList v-slot="{ items: paginationItems }" class="flex items-center gap-1">
                        <PaginationPrev
                            class="h-7.5 w-7.5 rounded-lg flex items-center justify-center hover:bg-accent/70 text-muted-foreground disabled:opacity-40 cursor-pointer transition-colors"
                        />

                        <template v-for="(pageItem, index) in paginationItems">
                            <PaginationListItem
                                v-if="pageItem.type === 'page'"
                                :key="index"
                                :value="pageItem.value"
                                class="h-7.5 min-w-7.5 px-2 rounded-lg flex items-center justify-center text-xs font-bold font-mono tabular-nums cursor-pointer transition-colors"
                                :class="
                                    pageItem.value === page
                                        ? 'bg-primary text-primary-foreground shadow-xs'
                                        : 'text-muted-foreground hover:bg-accent'
                                "
                            >
                                {{ pageItem.value }}
                            </PaginationListItem>
                            <PaginationEllipsis
                                v-else
                                :key="pageItem.type"
                                :index="index"
                                class="h-7.5 w-7.5 flex items-center justify-center text-muted-foreground"
                            >
                                &#8230;
                            </PaginationEllipsis>
                        </template>

                        <PaginationNext
                            class="h-7.5 w-7.5 rounded-lg flex items-center justify-center hover:bg-accent/70 text-muted-foreground disabled:opacity-40 cursor-pointer transition-colors"
                        />
                    </PaginationList>
                </PaginationRoot>
            </div>
        </div>

        <!-- Modal: Single Permanent Delete Confirmation -->
        <AlertDialog v-model:open="isSingleDeleteOpen">
            <AlertDialogContent class="sm:max-w-md rounded-xl p-5">
                <AlertDialogHeader>
                    <div
                        class="w-8 h-8 rounded-lg bg-destructive/10 text-destructive border border-destructive/20 flex items-center justify-center mb-2"
                    >
                        <AlertTriangle class="w-4 h-4 text-destructive" aria-hidden="true" />
                    </div>
                    <AlertDialogTitle class="text-base font-semibold text-foreground">
                        {{ $t("trash.dialogs.delete_single_title") }}
                    </AlertDialogTitle>
                    <AlertDialogDescription class="text-xs text-muted-foreground mt-1 leading-relaxed">
                        {{ $t("trash.dialogs.delete_single_desc") }}
                    </AlertDialogDescription>
                </AlertDialogHeader>

                <AlertDialogFooter class="mt-4 flex gap-2 sm:justify-end">
                    <AlertDialogCancel :disabled="isActionLoading" class="text-xs h-8.5 rounded-lg border-border mt-0">
                        {{ $t("common.cancel") }}
                    </AlertDialogCancel>
                    <AlertDialogAction
                        :class="buttonVariants({ variant: 'destructive', size: 'sm' })"
                        class="text-xs h-8.5 rounded-lg shadow-xs active:scale-[0.96] transition-transform"
                        :disabled="isActionLoading"
                        @click.prevent="confirmSingleDelete"
                    >
                        <Loader2 v-if="isActionLoading" class="w-3.5 h-3.5 animate-spin mr-1" aria-hidden="true" />
                        <span>{{ $t("trash.dialogs.confirm_delete") }}</span>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>

        <!-- Modal: Batch Permanent Delete Confirmation -->
        <AlertDialog v-model:open="isBatchDeleteOpen">
            <AlertDialogContent class="sm:max-w-md rounded-xl p-5">
                <AlertDialogHeader>
                    <div
                        class="w-8 h-8 rounded-lg bg-destructive/10 text-destructive border border-destructive/20 flex items-center justify-center mb-2"
                    >
                        <AlertTriangle class="w-4 h-4 text-destructive" aria-hidden="true" />
                    </div>
                    <AlertDialogTitle class="text-base font-semibold text-foreground">
                        {{ $t("trash.dialogs.delete_batch_title", { count: selectedItemsCount }) }}
                    </AlertDialogTitle>
                    <AlertDialogDescription class="text-xs text-muted-foreground mt-1 leading-relaxed">
                        {{ $t("trash.dialogs.delete_batch_desc") }}
                    </AlertDialogDescription>
                </AlertDialogHeader>

                <AlertDialogFooter class="mt-4 flex gap-2 sm:justify-end">
                    <AlertDialogCancel :disabled="isActionLoading" class="text-xs h-8.5 rounded-lg border-border mt-0">
                        {{ $t("common.cancel") }}
                    </AlertDialogCancel>
                    <AlertDialogAction
                        :class="buttonVariants({ variant: 'destructive', size: 'sm' })"
                        class="text-xs h-8.5 rounded-lg shadow-xs active:scale-[0.96] transition-transform"
                        :disabled="isActionLoading"
                        @click.prevent="confirmBatchDelete"
                    >
                        <Loader2 v-if="isActionLoading" class="w-3.5 h-3.5 animate-spin mr-1" aria-hidden="true" />
                        <span>{{ $t("trash.dialogs.confirm_delete") }}</span>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>

        <!-- Modal: Empty Trash Confirmation -->
        <AlertDialog v-model:open="isEmptyTrashOpen">
            <AlertDialogContent class="sm:max-w-md rounded-xl p-5">
                <AlertDialogHeader>
                    <div
                        class="w-8 h-8 rounded-lg bg-destructive/10 text-destructive border border-destructive/20 flex items-center justify-center mb-2"
                    >
                        <AlertTriangle class="w-4 h-4 text-destructive" aria-hidden="true" />
                    </div>
                    <AlertDialogTitle class="text-base font-semibold text-foreground">
                        {{ $t("trash.dialogs.empty_title") }}
                    </AlertDialogTitle>
                    <AlertDialogDescription class="text-xs text-muted-foreground mt-1 leading-relaxed">
                        {{ $t("trash.dialogs.empty_desc") }}
                    </AlertDialogDescription>
                </AlertDialogHeader>

                <AlertDialogFooter class="mt-4 flex gap-2 sm:justify-end">
                    <AlertDialogCancel :disabled="isActionLoading" class="text-xs h-8.5 rounded-lg border-border mt-0">
                        {{ $t("common.cancel") }}
                    </AlertDialogCancel>
                    <AlertDialogAction
                        :class="buttonVariants({ variant: 'destructive', size: 'sm' })"
                        class="text-xs h-8.5 rounded-lg shadow-xs active:scale-[0.96] transition-transform"
                        :disabled="isActionLoading"
                        @click.prevent="confirmEmptyTrash"
                    >
                        <Loader2 v-if="isActionLoading" class="w-3.5 h-3.5 animate-spin mr-1" aria-hidden="true" />
                        <span>{{ $t("trash.dialogs.confirm_empty") }}</span>
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>

        <!-- Modal: Trash Post / Media Preview Dialog -->
        <TrashPostPreviewDialog
            v-model:open="isPreviewOpen"
            :item="previewItem"
            @restore="handlePreviewRestore"
            @delete="handlePreviewDelete"
        />
    </div>
</template>
