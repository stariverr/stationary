import { computed } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { apiResponseSchema, ensureData, useApiClient } from "@/composables/useApi";
import { useLibraryStore } from "@/stores/library";
import { libraryKeys, mediaKeys, postKeys, tagKeys, trashKeys } from "./keys";

export const LibraryItemSchema = v.object({
    id: v.string(),
    name: v.string(),
    description: v.string(),
    is_public: v.boolean(),
});
export type LibraryItem = v.InferOutput<typeof LibraryItemSchema>;

const LibraryListResponseSchema = apiResponseSchema(
    v.object({
        list: v.array(LibraryItemSchema),
        total: v.optional(v.number()),
    }),
);
const LibraryCreateResponseSchema = apiResponseSchema(LibraryItemSchema);
const MoveItemsResponseSchema = apiResponseSchema(
    v.object({
        posts: v.number(),
        media: v.number(),
        post_media: v.number(),
    }),
);

export interface MoveItemsPayload {
    postIds: string[];
    mediaIds: string[];
    targetLibraryId: string;
}

export function useLibrariesQuery() {
    const api = useApiClient();
    return useQuery({
        queryKey: libraryKeys.list(),
        // Libraries change only through this app, which invalidates them, so the server-rendered list stays fresh.
        staleTime: 5 * 60 * 1000,
        queryFn: async () => {
            const res = await api("/library/list", { schema: LibraryListResponseSchema });
            return ensureData(res, "Failed to load libraries").list;
        },
    });
}

/**
 * The libraries and the one the user works in: the selected one while it is still accessible, else the first.
 * Until the list has loaded the selection is trusted, so library-scoped queries start without waiting for it.
 */
export function useActiveLibrary() {
    const store = useLibraryStore();
    const { data, isLoading, isLoadingError } = useLibrariesQuery();

    const libraries = computed(() => data.value ?? []);
    const activeLibrary = computed(() => libraries.value.find((l) => l.id === store.selectedLibraryId) ?? libraries.value[0] ?? null);
    const activeLibraryId = computed(() => (data.value ? (activeLibrary.value?.id ?? null) : store.selectedLibraryId));

    return { libraries, activeLibrary, activeLibraryId, isLoading, isLoadingError, setActiveLibrary: store.setActiveLibrary };
}

/** `aiLanguage` (BCP 47) is the language AI image descriptions are written in, normally the UI locale. */
export function useCreateLibrary() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    const store = useLibraryStore();
    return useMutation({
        mutationFn: async (payload: { name: string; description: string; aiLanguage: string }) => {
            const res = await api("/library/create", {
                method: "POST",
                body: { name: payload.name, description: payload.description, ai_language: payload.aiLanguage },
                schema: LibraryCreateResponseSchema,
            });
            return ensureData(res, "Failed to create library");
        },
        onSuccess: async (library) => {
            await queryClient.invalidateQueries({ queryKey: libraryKeys.all });
            store.setActiveLibrary(library.id);
        },
    });
}

export function useMoveItems() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (payload: MoveItemsPayload) => {
            const res = await api("/library/move-items", {
                method: "POST",
                body: {
                    post_ids: payload.postIds,
                    media_ids: payload.mediaIds,
                    target_library_id: payload.targetLibraryId,
                },
                schema: MoveItemsResponseSchema,
            });
            return ensureData(res, "Failed to move items");
        },
        onSuccess: () => {
            for (const queryKey of [postKeys.all, mediaKeys.all, tagKeys.all, trashKeys.all]) {
                void queryClient.invalidateQueries({ queryKey });
            }
        },
    });
}
