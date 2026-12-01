import { computed } from "vue";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { apiResponseSchema, ApiSuccessResponseSchema, ensureData, ensureSuccess, useApiClient } from "@/composables/useApi";
import { useTrashFilters } from "@/composables/useTrashFilters";
import { MediaPreviewsSchema } from "@/types/post";
import { useActiveLibrary } from "./libraries";
import { mediaKeys, postKeys, tagKeys, trashKeys } from "./keys";

export const TrashPostItemSchema = v.object({
    item_type: v.literal("post"),
    id: v.string(),
    library_id: v.string(),
    eid: v.string(),
    title: v.string(),
    description: v.string(),
    source: v.string(),
    author_name: v.string(),
    author_avatar_url: v.nullable(v.string()),
    create_time: v.nullable(v.string()),
    published_time: v.nullable(v.string()),
    recycle_time: v.nullable(v.string()),
    media_count: v.number(),
    previews: MediaPreviewsSchema,
    tags: v.array(v.string()),
});
export type TrashPostItem = v.InferOutput<typeof TrashPostItemSchema>;

export const TrashMediaItemSchema = v.object({
    item_type: v.literal("media"),
    id: v.string(),
    library_id: v.string(),
    eid: v.string(),
    title: v.nullable(v.string()),
    description: v.nullable(v.string()),
    source: v.string(),
    type: v.string(),
    create_time: v.nullable(v.string()),
    published_time: v.nullable(v.string()),
    recycle_time: v.nullable(v.string()),
    previews: MediaPreviewsSchema,
    url: v.nullable(v.string()),
});
export type TrashMediaItem = v.InferOutput<typeof TrashMediaItemSchema>;

export const TrashItemSchema = v.variant("item_type", [TrashPostItemSchema, TrashMediaItemSchema]);
export type TrashItem = v.InferOutput<typeof TrashItemSchema>;

const TrashListResponseSchema = apiResponseSchema(
    v.object({
        list: v.array(TrashItemSchema),
        total: v.number(),
        page: v.number(),
        count: v.number(),
    }),
);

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
            const res = await api("/trash/list", { query: params.value, schema: TrashListResponseSchema });
            const data = ensureData(res, "Failed to load the trash");
            return { list: data.list, total: data.total || 0 };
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

/** Restores one item through its own endpoint, or several through the trash's batch endpoint. */
export function useRestoreTrashItems() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const invalidate = useInvalidateRestored();
    return useMutation({
        mutationFn: async (items: TrashItem[]) => {
            const [only] = items;
            if (items.length === 1 && only) {
                const res = await api(`/${only.item_type}/restore/${only.id}`, {
                    method: "POST",
                    schema: ApiSuccessResponseSchema,
                });
                ensureSuccess(res, "Failed to restore");
                return;
            }
            const { post_ids, media_ids } = splitIds(items);
            const res = await api("/trash/restore", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    post_ids: post_ids.length > 0 ? post_ids : undefined,
                    media_ids: media_ids.length > 0 ? media_ids : undefined,
                },
                schema: ApiSuccessResponseSchema,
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
                const res = await api(`/${only.item_type}/delete/${only.id}`, {
                    method: "POST",
                    schema: ApiSuccessResponseSchema,
                });
                ensureSuccess(res, "Failed to delete");
                return;
            }
            const { post_ids, media_ids } = splitIds(items);
            const res = await api("/trash/delete", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    post_ids: post_ids.length > 0 ? post_ids : undefined,
                    media_ids: media_ids.length > 0 ? media_ids : undefined,
                },
                schema: ApiSuccessResponseSchema,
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
            const res = await api("/trash/empty", {
                method: "POST",
                body: { library_id: activeLibraryId.value },
                schema: ApiSuccessResponseSchema,
            });
            ensureSuccess(res, "Failed to empty the trash");
        },
        onSuccess: invalidate,
    });
}
