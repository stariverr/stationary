import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { useMutation, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import * as v from "valibot";
import { apiErrorMessage, apiResponseSchema, ensureData, useApiClient } from "@/composables/useApi";
import type { MediaAiView } from "@/types/ai";
import { MediaDetailSchema, RatingSchema, type ApiPostDetail, type ApiPostListItem, type PostMediaPage, type Rating } from "@/types/post";
import type { MediaListItem } from "./media";
import { mediaKeys, postKeys } from "./keys";

/** `/media/detail/:id`: the media with its tags and AI view. */
export const MediaDetailWithExtrasSchema = v.object({
    ...MediaDetailSchema.entries,
    tags: v.array(v.string()),
    ai: v.nullable(v.custom<MediaAiView>((value) => typeof value === "object" && value !== null)),
});
export type MediaDetailWithExtras = v.InferOutput<typeof MediaDetailWithExtrasSchema>;

const MediaDetailResponseSchema = apiResponseSchema(MediaDetailWithExtrasSchema);
const RatingResponseSchema = apiResponseSchema(v.object({ rating: RatingSchema }));

/** One media item's detail, shared by every view that shows it so a change in one (such as its rating) shows in all. */
export function useMediaDetailQuery(mediaId: MaybeRefOrGetter<string | null | undefined>) {
    const api = useApiClient();
    return useQuery({
        queryKey: computed(() => mediaKeys.detail(toValue(mediaId) ?? null)),
        enabled: computed(() => !!toValue(mediaId)),
        queryFn: async () => {
            const res = await api(`/media/detail/${toValue(mediaId)}`, { schema: MediaDetailResponseSchema });
            return ensureData(res, "Failed to load the media");
        },
    });
}

export type RatingTarget = { type: "post" | "media"; id: string };

const withRating = <T extends { id: string; rating?: Rating }>(items: T[], id: string, rating: Rating) =>
    items.map((item) => (item.id === id ? { ...item, rating } : item));

/** Writes a rating into every cached view of its item, so the stars, badges and lists agree before the server answers. */
function patchCachedRating(queryClient: QueryClient, { type, id }: RatingTarget, rating: Rating) {
    if (type === "post") {
        queryClient.setQueryData<ApiPostDetail>(postKeys.detail(id), (old) => (old ? { ...old, rating } : old));
        queryClient.setQueriesData<{ list: ApiPostListItem[]; total: number }>({ queryKey: postKeys.lists() }, (old) =>
            old ? { ...old, list: withRating(old.list, id, rating) } : old,
        );
        return;
    }
    queryClient.setQueryData<MediaDetailWithExtras>(mediaKeys.detail(id), (old) => (old ? { ...old, rating } : old));
    queryClient.setQueriesData<PostMediaPage>({ queryKey: [...postKeys.all, "media"] }, (old) =>
        old ? { ...old, list: withRating(old.list, id, rating) } : old,
    );
    queryClient.setQueriesData<{ list: MediaListItem[] }>({ queryKey: mediaKeys.lists() }, (old) =>
        old ? { ...old, list: withRating(old.list, id, rating) } : old,
    );
}

/** Lists filtered by rating may gain or lose the item; other lists already show the new rating. */
const filtersByRating = (query: Query) => {
    const params = query.queryKey[2];
    return typeof params === "object" && params !== null && "min_rating" in params && !!params.min_rating;
};

/** Sets or, with `value: null`, clears the caller's rating of a post or media item. */
export function useSetRating() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    const { t } = useI18n();
    return useMutation({
        mutationFn: async ({ type, id, value }: RatingTarget & { value: Rating }) => {
            const path = `/${type}/${id}/rating`;
            const res =
                value === null
                    ? await api(`${path}/delete`, { method: "POST", schema: RatingResponseSchema })
                    : await api(path, { method: "POST", body: { value }, schema: RatingResponseSchema });
            return ensureData(res, "Failed to save the rating").rating;
        },
        onMutate: ({ value, ...target }) => patchCachedRating(queryClient, target, value),
        onSuccess: (rating, { value: _value, ...target }) => patchCachedRating(queryClient, target, rating),
        onError: (error, { type, id }) => {
            toast.error(t("rating.save_failed"), { description: apiErrorMessage(error, t("common.load_error.hint")) });
            // Puts back what the server holds.
            void queryClient.invalidateQueries({ queryKey: type === "post" ? postKeys.all : mediaKeys.detail(id) });
            if (type === "media") {
                void queryClient.invalidateQueries({ queryKey: [...postKeys.all, "media"] });
                void queryClient.invalidateQueries({ queryKey: mediaKeys.lists() });
            }
        },
        onSettled: (_rating, _error, { type }) =>
            queryClient.invalidateQueries({ queryKey: type === "post" ? postKeys.lists() : mediaKeys.lists(), predicate: filtersByRating }),
    });
}
