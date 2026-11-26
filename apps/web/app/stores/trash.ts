import { defineStore } from "pinia";
import { ref, computed, watch } from "vue";
import { useLibraryStore } from "@/stores/library";

export type TrashType = "all" | "post" | "media";

/** The trash page's tab, search, pagination (mirrored in the URL) and selection. */
export const useTrashStore = defineStore("trash", () => {
    const route = useRoute();
    const router = useRouter();
    const libraryStore = useLibraryStore();

    // Filter & Pagination state
    const activeTab = ref<TrashType>((route.query.tab as TrashType) || "all");
    const keyword = ref((route.query.keyword as string) || "");
    const searchKeyword = ref(keyword.value);
    const page = ref(parseInt(route.query.page as string) || 1);
    const count = ref(parseInt(route.query.count as string) || 20);

    // Multi-select state
    const selectedItemIds = ref<Set<string>>(new Set());
    const isSelectionMode = ref(false);

    // Debounce keyword search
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
        }, 400);
    });

    // Reset pagination and clear selection on filter changes
    watch([activeTab, () => libraryStore.selectedLibraryId], () => {
        page.value = 1;
        selectedItemIds.value.clear();
    });

    // Sync URL queries
    watch(
        () => ({
            tab: activeTab.value,
            keyword: keyword.value,
            page: page.value,
            count: count.value,
        }),
        ({ tab: newTab, keyword: newKeyword, page: newPage, count: newCount }) => {
            if (!route.path.startsWith("/trash")) return;
            const query = { ...route.query };
            let changed = false;

            if (newTab !== "all") {
                if (query.tab !== newTab) {
                    query.tab = newTab;
                    changed = true;
                }
            } else if (query.tab) {
                delete query.tab;
                changed = true;
            }

            if (newKeyword) {
                if (query.keyword !== newKeyword) {
                    query.keyword = newKeyword;
                    changed = true;
                }
            } else if (query.keyword) {
                delete query.keyword;
                changed = true;
            }

            if (newPage > 1) {
                if (query.page !== String(newPage)) {
                    query.page = String(newPage);
                    changed = true;
                }
            } else if (query.page) {
                delete query.page;
                changed = true;
            }

            if (newCount !== 20) {
                if (query.count !== String(newCount)) {
                    query.count = String(newCount);
                    changed = true;
                }
            } else if (query.count) {
                delete query.count;
                changed = true;
            }

            if (changed) {
                router.push({ query });
            }
        },
    );

    const selectedItemsCount = computed(() => selectedItemIds.value.size);
    const toggleSelectItem = (id: string) => {
        if (selectedItemIds.value.has(id)) {
            selectedItemIds.value.delete(id);
        } else {
            selectedItemIds.value.add(id);
        }
    };

    const deselectAll = () => {
        selectedItemIds.value.clear();
    };

    return {
        activeTab,
        keyword,
        searchKeyword,
        page,
        count,
        selectedItemIds,
        isSelectionMode,
        selectedItemsCount,
        toggleSelectItem,
        deselectAll,
    };
});
