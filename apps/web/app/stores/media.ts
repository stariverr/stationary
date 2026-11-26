import { defineStore } from "pinia";
import { useLibraryStore } from "@/stores/library";

/** The media grid's filters and pagination (mirrored in the URL) and the media open in the lightbox. */
export const useMediaStore = defineStore("media", () => {
    const route = useRoute();
    const router = useRouter();
    const libraryStore = useLibraryStore();

    // State
    const keyword = ref((route.query.keyword as string) || "");
    const searchKeyword = ref(keyword.value);
    const source = ref<string | undefined>((route.query.source as string) || undefined);
    const sortBy = ref<"create_time" | "published_time">((route.query.sort_by as "create_time" | "published_time") || "create_time");
    const sortOrder = ref<"asc" | "desc">((route.query.sort_order as "asc" | "desc") || "desc");
    const mediaType = ref<string | undefined>((route.query.type as string) || undefined);
    const syncStatus = ref<string | undefined>((route.query.sync_status as string) || undefined);
    const displayMode = ref<"flat" | "stacked">((route.query.display_mode as "flat" | "stacked") || "flat");
    const page = ref(parseInt(route.query.page as string) || 1);
    const count = ref(parseInt(route.query.count as string) || 20);
    const useAiSearch = ref(true);
    /** Set from the library AI settings: only items AI search does not cover yet, or cannot cover. */
    const aiCoverage = computed(() => {
        const value = route.query.ai_coverage;
        return value === "incomplete" || value === "unprocessable" ? value : undefined;
    });
    const clearAiCoverage = () => {
        const { ai_coverage: _, ...query } = route.query;
        router.push({ query });
    };

    const selectedMediaId = ref<string | null>(null);

    // Debounce keyword search to prevent spamming backend requests
    let debounceTimeout: ReturnType<typeof setTimeout> | null = null;
    watch(keyword, (newVal) => {
        if (debounceTimeout) clearTimeout(debounceTimeout);
        if (!newVal) {
            searchKeyword.value = "";
            page.value = 1;
            return;
        }
        debounceTimeout = setTimeout(() => {
            searchKeyword.value = newVal;
            page.value = 1;
        }, 500);
    });

    // Reset page to 1 when search filters change
    watch([source, displayMode, useAiSearch, sortBy, sortOrder, mediaType, syncStatus, aiCoverage], () => {
        page.value = 1;
    });

    // Reset page to 1 when library changes
    watch(
        () => libraryStore.selectedLibraryId,
        () => {
            page.value = 1;
        },
    );

    // Sync URL
    watch(
        () => ({
            keyword: keyword.value,
            source: source.value,
            sortBy: sortBy.value,
            sortOrder: sortOrder.value,
            mediaType: mediaType.value,
            syncStatus: syncStatus.value,
            page: page.value,
            display_mode: displayMode.value,
            count: count.value,
        }),
        ({
            keyword: newKeyword,
            source: newSource,
            sortBy: newSortBy,
            sortOrder: newSortOrder,
            mediaType: newMediaType,
            syncStatus: newSyncStatus,
            page: newPage,
            display_mode: newDisplayMode,
            count: newCount,
        }) => {
            const query = { ...route.query };
            let changed = false;

            if ("is_ai" in query) {
                delete query.is_ai;
                changed = true;
            }

            const updateParam = (key: string, value: string | undefined) => {
                if (value !== undefined) {
                    if (query[key] !== value) {
                        query[key] = value;
                        changed = true;
                    }
                } else {
                    if (query[key] !== undefined) {
                        delete query[key];
                        changed = true;
                    }
                }
            };

            updateParam("keyword", newKeyword || undefined);
            updateParam("source", newSource);
            updateParam("sort_by", newSortBy !== "create_time" ? newSortBy : undefined);
            updateParam("sort_order", newSortOrder !== "desc" ? newSortOrder : undefined);
            updateParam("type", newMediaType);
            updateParam("sync_status", newSyncStatus);
            updateParam("page", newPage && newPage > 1 ? newPage.toString() : undefined);
            updateParam("display_mode", newDisplayMode && newDisplayMode !== "flat" ? newDisplayMode : undefined);
            updateParam("count", newCount && newCount !== 20 ? newCount.toString() : undefined);

            if (changed) {
                router.push({ query });
            }
        },
    );

    watch(
        () => route.query,
        (newQuery) => {
            if ("is_ai" in newQuery) {
                const query = { ...newQuery };
                delete query.is_ai;
                router.replace({ query });
                return;
            }
            const queryKeyword = (newQuery.keyword as string) || "";
            if (queryKeyword !== keyword.value) {
                keyword.value = queryKeyword;
            }
            const querySource = (newQuery.source as string) || undefined;
            if (querySource !== source.value) {
                source.value = querySource;
            }
            const querySortBy = (newQuery.sort_by as "create_time" | "published_time") || "create_time";
            if (querySortBy !== sortBy.value) {
                sortBy.value = querySortBy;
            }
            const querySortOrder = (newQuery.sort_order as "asc" | "desc") || "desc";
            if (querySortOrder !== sortOrder.value) {
                sortOrder.value = querySortOrder;
            }
            const queryType = (newQuery.type as string) || undefined;
            if (queryType !== mediaType.value) {
                mediaType.value = queryType;
            }
            const querySyncStatus = (newQuery.sync_status as string) || undefined;
            if (querySyncStatus !== syncStatus.value) {
                syncStatus.value = querySyncStatus;
            }
            const queryDisplayMode = (newQuery.display_mode as "flat" | "stacked") || "flat";
            if (queryDisplayMode !== displayMode.value) {
                displayMode.value = queryDisplayMode;
            }
            const queryPage = parseInt(newQuery.page as string) || 1;
            if (queryPage !== page.value) {
                page.value = queryPage;
            }
            const queryCount = parseInt(newQuery.count as string) || 20;
            if (queryCount !== count.value) {
                count.value = queryCount;
            }
        },
        { deep: true },
    );

    const selectMedia = (id: string | null) => {
        selectedMediaId.value = id;
    };

    return {
        keyword,
        source,
        sortBy,
        sortOrder,
        mediaType,
        syncStatus,
        displayMode,
        page,
        count,
        searchKeyword,
        useAiSearch,
        aiCoverage,
        clearAiCoverage,
        selectedMediaId,
        selectMedia,
    };
});
