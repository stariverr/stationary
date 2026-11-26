import { defineStore } from "pinia";
import { useLibraryStore } from "@/stores/library";

/** The post grid's filters and pagination (mirrored in the URL) and the open post, which lives in the URL (/posts/:id). */
export const usePostStore = defineStore("posts", () => {
    const route = useRoute();
    const router = useRouter();
    const libraryStore = useLibraryStore();

    const selectedPostId = computed(() => {
        const id = route.name === "posts-id" ? route.params.id : undefined;
        return typeof id === "string" && id ? id : null;
    });
    const keyword = ref((route.query.keyword as string) || "");
    const searchKeyword = ref(keyword.value);
    const source = ref<string | undefined>((route.query.source as string) || undefined);
    const page = ref(parseInt(route.query.page as string) || 1);
    const count = ref(parseInt(route.query.count as string) || 20);
    const sortBy = ref((route.query.sort_by as string) || "import_time");
    const sortOrder = ref((route.query.sort_order as string) || "desc");
    const authorIds = ref<string[]>(
        (route.query.author_ids as string)
            ? (route.query.author_ids as string).split(",").filter(Boolean)
            : (route.query.author_id as string)
              ? [route.query.author_id as string]
              : [],
    );
    const mediaType = ref<string | undefined>((route.query.media_type as string) || undefined);
    const syncStatus = ref<string | undefined>((route.query.sync_status as string) || undefined);
    const tagIds = ref<string[]>((route.query.tag_ids as string) ? (route.query.tag_ids as string).split(",").filter(Boolean) : []);
    const authorSearchKeyword = ref("");

    // Debounce keyword search to prevent spamming backend requests
    let debounceTimeout: any = null;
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
    watch(
        () => [source.value, sortBy.value, sortOrder.value, [...authorIds.value], [...tagIds.value], mediaType.value, syncStatus.value],
        () => {
            page.value = 1;
        },
    );

    // Reset page to 1 when library changes
    watch(
        () => libraryStore.selectedLibraryId,
        () => {
            page.value = 1;
        },
    );

    // Synchronize URL query parameters with internal state
    watch(
        () => ({
            keyword: keyword.value,
            source: source.value,
            page: page.value,
            count: count.value,
            sort_by: sortBy.value,
            sort_order: sortOrder.value,
            author_ids: authorIds.value.length ? authorIds.value.join(",") : undefined,
            tag_ids: tagIds.value.length ? tagIds.value.join(",") : undefined,
            media_type: mediaType.value,
            sync_status: syncStatus.value,
        }),
        ({
            keyword: newKeyword,
            source: newSource,
            page: newPage,
            count: newCount,
            sort_by: newSortBy,
            sort_order: newSortOrder,
            author_ids: newAuthorIds,
            tag_ids: newTagIds,
            media_type: newMediaType,
            sync_status: newSyncStatus,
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
            updateParam("page", newPage && newPage > 1 ? newPage.toString() : undefined);
            updateParam("count", newCount && newCount !== 20 ? newCount.toString() : undefined);
            updateParam("sort_by", newSortBy === "import_time" ? undefined : newSortBy);
            updateParam("sort_order", newSortOrder === "desc" ? undefined : newSortOrder);
            updateParam("author_ids", newAuthorIds);
            updateParam("tag_ids", newTagIds);
            updateParam("media_type", newMediaType);
            updateParam("sync_status", newSyncStatus);

            if (query.author_id !== undefined) {
                delete query.author_id;
                changed = true;
            }

            if (changed) {
                router.push({ query });
            }
        },
    );

    // Watch for external URL changes (e.g. back button)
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
            const queryPage = parseInt(newQuery.page as string) || 1;
            if (queryPage !== page.value) {
                page.value = queryPage;
            }
            const queryCount = parseInt(newQuery.count as string) || 20;
            if (queryCount !== count.value) {
                count.value = queryCount;
            }
            const querySortBy = (newQuery.sort_by as string) || "import_time";
            if (querySortBy !== sortBy.value) {
                sortBy.value = querySortBy;
            }
            const querySortOrder = (newQuery.sort_order as string) || "desc";
            if (querySortOrder !== sortOrder.value) {
                sortOrder.value = querySortOrder;
            }
            const queryAuthorIds = (newQuery.author_ids as string) || (newQuery.author_id as string) || "";
            const parsedAuthorIds = queryAuthorIds ? queryAuthorIds.split(",").filter(Boolean) : [];
            if (JSON.stringify(parsedAuthorIds) !== JSON.stringify(authorIds.value)) {
                authorIds.value = parsedAuthorIds;
            }
            const queryMediaType = (newQuery.media_type as string) || undefined;
            if (queryMediaType !== mediaType.value) {
                mediaType.value = queryMediaType;
            }
            const querySyncStatus = (newQuery.sync_status as string) || undefined;
            if (querySyncStatus !== syncStatus.value) {
                syncStatus.value = querySyncStatus;
            }
            const queryTagIds = (newQuery.tag_ids as string) || "";
            const parsedTagIds = queryTagIds ? queryTagIds.split(",").filter(Boolean) : [];
            if (JSON.stringify(parsedTagIds) !== JSON.stringify(tagIds.value)) {
                tagIds.value = parsedTagIds;
            }
        },
        { deep: true },
    );

    // Keep the list filters (query) when moving between the list and a post.
    const selectPost = (id: string | number, options: { replace?: boolean } = {}) => {
        return router[options.replace ? "replace" : "push"]({ path: `/posts/${id}`, query: route.query });
    };

    const closePost = () => {
        return router.push({ path: "/posts", query: route.query });
    };

    return {
        // State
        selectedPostId,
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
        authorSearchKeyword,
        searchKeyword,
        selectPost,
        closePost,
    };
});
