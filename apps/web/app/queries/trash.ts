import { computed } from "vue";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { useApiClient } from "@/composables/useApi";
import { useTrashFilters } from "@/composables/useTrashFilters";
import type { ApiResponse } from "@/types/api";
import type { MediaPreviews } from "@/types/post";
import { useActiveLibrary } from "./libraries";
import { mediaKeys, postKeys, tagKeys, trashKeys } from "./keys";

export interface TrashPostItem {
    item_type: "post";
    id: string;
    library_id: string;
    eid: string;
    title: string;
    description: string;
    source: string;
    author_name: string;
    author_avatar_url: string | null;
    create_time: string | null;
    published_time: string | null;
    recycle_time: string | null;
    media_count: number;
    previews: MediaPreviews;
    tags: string[];
}

export interface TrashMediaItem {
    item_type: "media";
    id: string;
    library_id: string;
    eid: string;
    title: string | null;
    description: string | null;
    source: string;
    type: string;
    create_time: string | null;
    published_time: string | null;
    recycle_time: string | null;
    previews: MediaPreviews;
    url: string | null;
}

export type TrashItem = TrashPostItem | TrashMediaItem;

/** The page of the active library's trash that the URL's tab, search and pagination select. */
export function useTrashListQuery() {
    const api = useApiClient();
    const filters = useTrashFilters();
    const { activeLibraryId } = useActiveLibrary();

    const params = computed(() => ({
        library_id: activeLibraryId.value,
        type: filters.activeTab.value,
        keyword: filters.keyword.value || undefined,
        page: filters.page.value,
        count: filters.count.value,
    }));

    const query = useQuery({
        queryKey: computed(() => trashKeys.list(params.value)),
        enabled: computed(() => !!activeLibraryId.value),
        placeholderData: keepPreviousData,
        queryFn: async () => {
            const res = await api<ApiResponse<{ list: TrashItem[]; total: number; page: number; count: number }>>("/trash/list", {
                query: params.value,
            });
            if (!res?.data) throw new Error(res?.message || "Failed to load the trash");
            return { list: res.data.list, total: res.data.total || 0 };
        },
    });

    return {
        ...query,
        items: computed(() => query.data.value?.list ?? []),
        total: computed(() => query.data.value?.total ?? 0),
    };
}

const splitIds = (items: TrashItem[]) => ({
    post_ids: items.filter((item) => item.item_type === "post").map((item) => item.id),
    media_ids: items.filter((item) => item.item_type === "media").map((item) => item.id),
});

/** Restored items come back to the posts and media lists and to the tag counts. */
function useInvalidateRestored() {
    const queryClient = useQueryClient();
    return () =>
        Promise.all(
            [trashKeys.all, postKeys.all, mediaKeys.all, tagKeys.all].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        );
}

function useInvalidateTrash() {
    const queryClient = useQueryClient();
    return () => queryClient.invalidateQueries({ queryKey: trashKeys.all });
}

const ensureSuccess = (res: ApiResponse<unknown> | undefined, message: string) => {
    if (!res?.success) throw new Error(res?.message || message);
};

/** Restores one item through its own endpoint, or several through the trash's batch endpoint. */
export function useRestoreTrashItems() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const invalidate = useInvalidateRestored();
    return useMutation({
        mutationFn: async (items: TrashItem[]) => {
            const [only] = items;
            if (items.length === 1 && only) {
                const res = await api<ApiResponse<unknown>>(`/${only.item_type}/restore/${only.id}`, { method: "POST" });
                return ensureSuccess(res, "Failed to restore");
            }
            const { post_ids, media_ids } = splitIds(items);
            const res = await api<ApiResponse<unknown>>("/trash/restore", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    post_ids: post_ids.length > 0 ? post_ids : undefined,
                    media_ids: media_ids.length > 0 ? media_ids : undefined,
                },
            });
            ensureSuccess(res, "Failed to restore");
        },
        onSuccess: invalidate,
    });
}

/** Deletes items permanently: one through its own endpoint, several through the trash's batch endpoint. */
export function useDeleteTrashItems() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const invalidate = useInvalidateTrash();
    return useMutation({
        mutationFn: async (items: TrashItem[]) => {
            const [only] = items;
            if (items.length === 1 && only) {
                const res = await api<ApiResponse<unknown>>(`/${only.item_type}/delete/${only.id}`, { method: "POST" });
                return ensureSuccess(res, "Failed to delete");
            }
            const { post_ids, media_ids } = splitIds(items);
            const res = await api<ApiResponse<unknown>>("/trash/delete", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    post_ids: post_ids.length > 0 ? post_ids : undefined,
                    media_ids: media_ids.length > 0 ? media_ids : undefined,
                },
            });
            ensureSuccess(res, "Failed to delete");
        },
        onSuccess: invalidate,
    });
}

export function useEmptyTrash() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const invalidate = useInvalidateTrash();
    return useMutation({
        mutationFn: async () => {
            const res = await api<ApiResponse<unknown>>("/trash/empty", { method: "POST", body: { library_id: activeLibraryId.value } });
            ensureSuccess(res, "Failed to empty the trash");
        },
        onSuccess: invalidate,
    });
}
