import { computed } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { useApiClient } from "@/composables/useApi";
import { useLibraryStore } from "@/stores/library";
import type { ApiResponse } from "@/types/api";
import { libraryKeys, mediaKeys, postKeys, tagKeys, trashKeys } from "./keys";

export interface LibraryItem {
    id: string;
    name: string;
    description: string;
    is_public: boolean;
}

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
            const res = await api<ApiResponse<{ list: LibraryItem[]; total?: number }>>("/library/list");
            if (!res?.data) throw new Error(res?.message || "Failed to load libraries");
            return res.data.list;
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
            const res = await api<ApiResponse<LibraryItem>>("/library/create", {
                method: "POST",
                body: { name: payload.name, description: payload.description, ai_language: payload.aiLanguage },
            });
            if (!res?.data) throw new Error(res?.message || "Failed to create library");
            return res.data;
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
            const res = await api<ApiResponse<{ posts: number; media: number; post_media: number }>>("/library/move-items", {
                method: "POST",
                body: {
                    post_ids: payload.postIds,
                    media_ids: payload.mediaIds,
                    target_library_id: payload.targetLibraryId,
                },
            });
            if (!res?.data) throw new Error(res?.message || "Failed to move items");
            return res.data;
        },
        onSuccess: () => {
            for (const queryKey of [postKeys.all, mediaKeys.all, tagKeys.all, trashKeys.all]) {
                void queryClient.invalidateQueries({ queryKey });
            }
        },
    });
}
