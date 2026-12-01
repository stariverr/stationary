import { computed } from "vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { apiResponseSchema, ApiSuccessResponseSchema, ensureData, ensureSuccess, useApiClient } from "@/composables/useApi";
import { useActiveLibrary } from "./libraries";
import { mediaKeys, postKeys, tagKeys } from "./keys";

export const TagStatusSchema = v.picklist(["ACTIVE", "CANDIDATE", "IGNORED"]);
export const TagSourceSchema = v.picklist(["SCRAPER", "AI", "USER", "IMPORT"]);

export const TagItemSchema = v.object({
    id: v.string(),
    name: v.string(),
    normalized_name: v.string(),
    aliases: v.array(v.string()),
    color: v.nullable(v.string()),
    status: TagStatusSchema,
    source: TagSourceSchema,
    post_count: v.optional(v.number(), 0),
    media_count: v.optional(v.number(), 0),
});
export type TagItem = v.InferOutput<typeof TagItemSchema>;

const TagListResponseSchema = apiResponseSchema(v.array(TagItemSchema));
const TagItemResponseSchema = apiResponseSchema(TagItemSchema);

/** Tags of the active library, also split by status. */
export function useTagsQuery() {
    const api = useApiClient();
    const { activeLibraryId } = useActiveLibrary();

    const query = useQuery({
        queryKey: computed(() => tagKeys.list(activeLibraryId.value)),
        enabled: computed(() => !!activeLibraryId.value),
        queryFn: async () => {
            const res = await api("/tag/list", {
                query: { library_id: activeLibraryId.value },
                schema: TagListResponseSchema,
            });
            return ensureData(res, "Failed to load tags");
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
            const res = await api("/tag/create", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    name: payload.name,
                    color: payload.color || undefined,
                    aliases: payload.aliases || undefined,
                },
                schema: TagItemResponseSchema,
            });
            return ensureData(res, "Failed to create tag");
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
            const res = await api("/tag/update", {
                method: "POST",
                body: payload,
                schema: TagItemResponseSchema,
            });
            return ensureData(res, "Failed to update tag");
        },
        onSuccess: invalidate,
    });
}

export function useDeleteTag() {
    const api = useApiClient();
    const invalidate = useInvalidateTagged();
    return useMutation({
        mutationFn: async (tagId: string) => {
            const res = await api(`/tag/delete/${tagId}`, {
                method: "POST",
                schema: ApiSuccessResponseSchema,
            });
            ensureSuccess(res, "Failed to delete tag");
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
            const res = await api("/tag/merge", {
                method: "POST",
                body: {
                    library_id: activeLibraryId.value,
                    source_tag_id: payload.sourceTagId,
                    target_tag_id: payload.targetTagId,
                    retain_as_alias: payload.retainAsAlias,
                },
                schema: ApiSuccessResponseSchema,
            });
            ensureSuccess(res, "Failed to merge tags");
        },
        onSuccess: invalidate,
    });
}
