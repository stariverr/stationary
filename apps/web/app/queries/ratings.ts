import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { useMutation, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import * as v from "valibot";
import { apiErrorMessage, apiResponseSchema, ensureData, useApiClient } from "@/composables/useApi";
import type { MediaAiView } from "@/types/ai";
import {
    MediaDetailSchema,
    RatingSchema,
    type ApiPostDetail,
    type ApiPostListItem,
    type MediaDetail,
    type PostMediaPage,
    type Rating,
} from "@/types/post";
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

const MEDIA_DETAIL_STALE_TIME = 5 * 60 * 1000;
const MEDIA_DETAIL_GC_TIME = 30 * 60 * 1000;

const toMediaDetailPlaceholder = (media: MediaDetail): MediaDetailWithExtras => ({
    ...media,
    tags: [],
    ai: null,
});

function findCachedMediaPlaceholder(queryClient: QueryClient, mediaId: string): MediaDetailWithExtras | undefined {
    const cachedPages = queryClient.getQueriesData<PostMediaPage>({ queryKey: [...postKeys.all, "media"] });
    for (const [, page] of cachedPages) {
        const match = page?.list.find((item) => item.id === mediaId);
        if (match) return toMediaDetailPlaceholder(match);
    }
    return undefined;
}

function mediaDetailQueryOptions(api: ReturnType<typeof useApiClient>, mediaId: string) {
    return {
        queryKey: mediaKeys.detail(mediaId),
        staleTime: MEDIA_DETAIL_STALE_TIME,
        gcTime: MEDIA_DETAIL_GC_TIME,
        queryFn: async () => {
            const res = await api(`/media/detail/${mediaId}`, { schema: MediaDetailResponseSchema });
            return ensureData(res, "Failed to load the media");
        },
    };
}

/** One media item's detail, shared by every view that shows it so a change in one (such as its rating) shows in all. */
export function useMediaDetailQuery(mediaId: MaybeRefOrGetter<string | null | undefined>) {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useQuery({
        queryKey: computed(() => mediaKeys.detail(toValue(mediaId) ?? null)),
        enabled: computed(() => !!toValue(mediaId)),
        staleTime: MEDIA_DETAIL_STALE_TIME,
        gcTime: MEDIA_DETAIL_GC_TIME,
        placeholderData: () => {
            const id = toValue(mediaId);
            return id ? findCachedMediaPlaceholder(queryClient, id) : undefined;
        },
        queryFn: async () => {
            const id = toValue(mediaId);
            if (!id) throw new Error("Media ID is required");
            return mediaDetailQueryOptions(api, id).queryFn();
        },
    });
}

/** Prefetches `/media/detail/:id` into the shared query cache, skipping items that are still fresh or in flight. */
export function usePrefetchMediaDetail() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return (mediaId: string | null | undefined) => {
        if (!mediaId) return;
        void queryClient.prefetchQuery(mediaDetailQueryOptions(api, mediaId));
    };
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

/** Lists filtered or sorted by rating may gain, lose, or reorder the item; other lists already show the new rating. */
const dependsOnRating = (query: Query) => {
    const params = query.queryKey[2];
    if (typeof params !== "object" || params === null) return false;
    const hasMinRating = "min_rating" in params && !!params.min_rating;
    const sortedByRating = "sort_by" in params && params.sort_by === "rating";
    return hasMinRating || sortedByRating;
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
            queryClient.invalidateQueries({ queryKey: type === "post" ? postKeys.lists() : mediaKeys.lists(), predicate: dependsOnRating }),
    });
}
