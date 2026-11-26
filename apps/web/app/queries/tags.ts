import { computed } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { useApiClient } from "@/composables/useApi";
import type { ApiResponse } from "@/types/api";
import { useActiveLibrary } from "./libraries";
import { mediaKeys, postKeys, tagKeys } from "./keys";

export interface TagItem {
    id: string;
    name: string;
    normalized_name: string;
    aliases: string[];
    color: string | null;
    status: "ACTIVE" | "CANDIDATE" | "IGNORED";
    source: "SCRAPER" | "AI" | "USER" | "IMPORT";
    post_count: number;
    media_count: number;
}

/** Tags of the active library, also split by status. */
export function useTagsQuery() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();

    const query = useQuery({
        queryKey: computed(() => tagKeys.list(activeLibraryId.value)),
        enabled: computed(() => !!activeLibraryId.value),
        queryFn: async () => {
            const res = await api<ApiResponse<TagItem[]>>("/tag/list", { query: { library_id: activeLibraryId.value } });
            if (!res?.data) throw new Error(res?.message || "Failed to load tags");
            return res.data;
        },
    });

    const tags = computed(() => query.data.value ?? []);
    return {
        ...query,
        tags,
        activeTags: computed(() => tags.value.filter((t) => t.status === "ACTIVE")),
        candidateTags: computed(() => tags.value.filter((t) => t.status === "CANDIDATE")),
        ignoredTags: computed(() => tags.value.filter((t) => t.status === "IGNORED")),
    };
}

/** A tag change shows on the tags page and on the posts and media that carry the tag. */
function useInvalidateTagged() {
    const queryClient = useQueryClient();
    return () => Promise.all([tagKeys.all, postKeys.all, mediaKeys.all].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export function useCreateTag() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const invalidate = useInvalidateTagged();
    return useMutation({
        mutationFn: async (payload: { name: string; color?: string; aliases?: string[] }) => {
            if (!activeLibraryId.value) throw new Error("No active library selected");
            const res = await api<ApiResponse<TagItem>>("/tag/create", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    name: payload.name,
                    color: payload.color || undefined,
                    aliases: payload.aliases || undefined,
                },
            });
            if (!res?.data) throw new Error(res?.message || "Failed to create tag");
            return res.data;
        },
        onSuccess: invalidate,
    });
}

/** Renames, recolors, promotes, ignores or re-aliases a tag. */
export function useUpdateTag() {
    const api = useApiClient();
    const invalidate = useInvalidateTagged();
    return useMutation({
        mutationFn: async (payload: {
            id: string;
            name?: string;
            color?: string | null;
            status?: TagItem["status"];
            aliases?: string[];
        }) => {
            const res = await api<ApiResponse<TagItem>>("/tag/update", { method: "POST", body: payload });
            if (!res?.data) throw new Error(res?.message || "Failed to update tag");
            return res.data;
        },
        onSuccess: invalidate,
    });
}

export function useDeleteTag() {
    const api = useApiClient();
    const invalidate = useInvalidateTagged();
    return useMutation({
        mutationFn: async (tagId: string) => {
            const res = await api<ApiResponse<unknown>>(`/tag/delete/${tagId}`, { method: "POST" });
            if (!res?.success) throw new Error(res?.message || "Failed to delete tag");
        },
        onSuccess: invalidate,
    });
}

export function useMergeTags() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();
    const invalidate = useInvalidateTagged();
    return useMutation({
        mutationFn: async (payload: { sourceTagId: string; targetTagId: string; retainAsAlias: boolean }) => {
            if (!activeLibraryId.value) throw new Error("No active library selected");
            const res = await api<ApiResponse<unknown>>("/tag/merge", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    source_tag_id: payload.sourceTagId,
                    target_tag_id: payload.targetTagId,
                    retain_as_alias: payload.retainAsAlias,
                },
            });
            if (!res?.success) throw new Error(res?.message || "Failed to merge tags");
        },
        onSuccess: invalidate,
    });
}
