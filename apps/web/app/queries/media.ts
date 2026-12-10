import { computed } from "vue";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { apiResponseSchema, ApiSuccessResponseSchema, ensureData, ensureSuccess, useApiClient } from "@/composables/useApi";
import { useMediaFilters, useMediaViewState } from "@/composables/useMediaFilters";
import {
    MediaPreviewsSchema,
    RatingSchema,
    SourceErrorKindSchema,
    type MediaPreviews,
    type Rating,
    type SourceErrorKind,
} from "@/types/post";
import { previewPosterUrl, previewSrcset, previewThumbnailUrl } from "@/utils/media";
import { useActiveLibrary } from "./libraries";
import { mediaKeys, postKeys } from "./keys";

export const MatchedDetailsSchema = v.object({
    keyword: v.optional(v.nullable(v.record(v.string(), v.unknown()))),
    text_semantic: v.optional(
        v.nullable(
            v.object({
                distance: v.optional(v.nullable(v.number())),
                caption: v.optional(v.nullable(v.string())),
            }),
        ),
    ),
    visual_semantic: v.optional(
        v.nullable(
            v.object({
                distance: v.optional(v.nullable(v.number())),
                scene: v.optional(v.nullable(v.string())),
                styles: v.optional(v.nullable(v.array(v.string()))),
            }),
        ),
    ),
    /** Reranker relevance score; higher is more relevant. */
    rerank: v.optional(
        v.nullable(
            v.object({
                score: v.number(),
            }),
        ),
    ),
});
export type MatchedDetails = v.InferOutput<typeof MatchedDetailsSchema>;

export const MediaListResponseBodySchema = v.object({
    id: v.string(),
    eid: v.string(),
    post_id: v.nullable(v.string()),
    source: v.string(),
    title: v.nullable(v.string()),
    type: v.string(),
    create_time: v.optional(v.string()),
    published_time: v.nullish(v.string()),
    post_media_count: v.optional(v.nullable(v.number())),
    media_count: v.number(),
    url: v.nullable(v.string()),
    mime_type: v.optional(v.nullable(v.string())),
    previews: MediaPreviewsSchema,
    sync_status: v.optional(v.nullable(v.string())),
    /** The kind that sums up the errors on its imported sources; only `/media/list` items carry it. */
    error_kind: v.optional(v.nullable(SourceErrorKindSchema)),
    ai_status: v.optional(v.nullable(v.string())),
    ai_error: v.optional(v.nullable(v.string())),
    matched_details: v.optional(v.nullable(MatchedDetailsSchema)),
    score: v.optional(v.nullable(v.number())),
    /** The caller's rating; search results do not carry it. */
    rating: v.optional(RatingSchema),
});

export type MediaListItem = v.InferOutput<typeof MediaListResponseBodySchema>;

/** An AI channel that did not take part in a search, as reported by `/search`. */
export const SearchDegradationSchema = v.object({
    channel: v.picklist(["ai", "text_semantic", "visual_semantic", "rerank"]),
    reason: v.string(),
});
export type SearchDegradation = v.InferOutput<typeof SearchDegradationSchema>;

const SearchItemSchema = v.object({
    id: v.string(),
    title: v.nullable(v.string()),
    type: v.optional(v.string()),
    create_time: v.optional(v.nullable(v.string())),
    published_time: v.optional(v.nullable(v.string())),
    media_url: v.optional(v.nullable(v.string())),
    url: v.optional(v.nullable(v.string())),
    previews: MediaPreviewsSchema,
    sync_status: v.optional(v.nullable(v.string())),
    ai_status: v.optional(v.nullable(v.string())),
    ai_error: v.optional(v.nullable(v.string())),
    matched_details: v.optional(v.nullable(MatchedDetailsSchema)),
    score: v.optional(v.nullable(v.number())),
});

const SearchResponseSchema = apiResponseSchema(
    v.object({
        list: v.array(SearchItemSchema),
        total: v.number(),
        degraded: v.optional(v.array(SearchDegradationSchema)),
    }),
);

const MediaListResponseSchema = apiResponseSchema(
    v.object({
        list: v.array(MediaListResponseBodySchema),
        total: v.optional(v.number()),
    }),
);

const RetryMediaSyncResponseSchema = apiResponseSchema(v.object({ retriedCount: v.number() }));

export interface MappedMediaItem {
    id: string;
    eid: string;
    post_id: string | null;
    source: string;
    title: string | null;
    type: string;
    create_time: string;
    published_time: string | null;
    post_media_count: number | null;
    media_count: number;
    url: string | null;
    mime_type: string | null;
    previews: MediaPreviews;
    thumbnail: string | null;
    poster: string | null;
    srcset: string | null;
    sync_status: string;
    error_kind: SourceErrorKind | null;
    ai_status: string;
    ai_error: string | null;
    matched_details?: MatchedDetails;
    score?: number | null;
    tags?: string[];
    rating: Rating;
}

interface MediaListPage {
    list: MediaListItem[];
    total: number;
    /** AI channels the search ran without; non-empty means results may be incomplete. */
    degraded: SearchDegradation[];
}

const toMappedMedia = (item: MediaListItem): MappedMediaItem => ({
    ...item,
    create_time: item.create_time || "",
    published_time: item.published_time ?? null,
    post_media_count: item.post_media_count ?? null,
    mime_type: item.mime_type || null,
    thumbnail: previewThumbnailUrl(item.previews),
    poster: previewPosterUrl(item.previews),
    srcset: previewSrcset(item.previews),
    sync_status: item.sync_status || "PENDING",
    error_kind: item.error_kind ?? null,
    ai_status: item.ai_status || "PENDING",
    ai_error: item.ai_error || null,
    matched_details: item.matched_details ?? undefined,
    rating: item.rating ?? null,
});

const selectMediaPage = (page: MediaListPage) => ({ ...page, list: page.list.map(toMappedMedia) });

/**
 * The page of the active library's media that the URL's filters select. A keyword with AI search on
 * goes to `/search`; `/search` takes none of the AI coverage, sync status and rating filters, so a keyword with one
 * of them falls back to the list's title match. `enabled` lets a component that only sometimes shows the list skip it.
 */
export function useMediaListQuery(options: { enabled?: () => boolean } = {}) {
    const api = useApiClient();
    const filters = useMediaFilters();
    const { useAiSearch } = useMediaViewState();
    const { activeLibraryId } = useActiveLibrary();

    const params = computed(() => ({
        library_id: activeLibraryId.value,
        page: filters.page.value,
        count: filters.count.value,
        keyword: filters.keyword.value,
        source: filters.source.value,
        sort_by: filters.sortBy.value,
        sort_order: filters.sortOrder.value,
        type: filters.mediaType.value,
        sync_status: filters.syncStatus.value,
        display_mode: filters.displayMode.value,
        ai_coverage: filters.aiCoverage.value,
        min_rating: filters.minRating.value,
        ai: useAiSearch.value,
    }));

    const query = useQuery({
        queryKey: computed(() => mediaKeys.list(params.value)),
        enabled: computed(() => !!activeLibraryId.value && (options.enabled?.() ?? true)),
        placeholderData: keepPreviousData,
        queryFn: async (): Promise<MediaListPage> => {
            const { ai, ...listFilters } = params.value;
            if (listFilters.keyword.trim() && ai && !listFilters.ai_coverage && !listFilters.sync_status && !listFilters.min_rating) {
                const res = await api("/search", {
                    query: {
                        page: listFilters.page,
                        count: listFilters.count,
                        keyword: listFilters.keyword,
                        source: listFilters.source,
                        library_id: listFilters.library_id,
                    },
                    schema: SearchResponseSchema,
                });
                const data = ensureData(res, "Failed to search media");
                return {
                    list: data.list.map((item) => ({
                        id: item.id,
                        eid: "",
                        post_id: null,
                        source: listFilters.source || "UNKNOWN",
                        title: item.title,
                        type: item.type || "IMAGE",
                        create_time: item.create_time || "",
                        published_time: item.published_time || null,
                        post_media_count: 1,
                        media_count: 1,
                        url: item.media_url || item.url || null,
                        mime_type: null,
                        previews: item.previews,
                        sync_status: item.sync_status,
                        error_kind: null,
                        ai_status: item.ai_status,
                        ai_error: item.ai_error,
                        matched_details: item.matched_details,
                        score: item.score || null,
                    })),
                    total: data.total || 0,
                    degraded: data.degraded ?? [],
                };
            }
            const res = await api("/media/list", { query: listFilters, schema: MediaListResponseSchema });
            const data = ensureData(res, "Failed to load media");
            return { list: data.list, total: data.total || 0, degraded: [] };
        },
        select: selectMediaPage,
    });

    return {
        ...query,
        medias: computed(() => query.data.value?.list ?? []),
        total: computed(() => query.data.value?.total ?? 0),
        searchDegraded: computed(() => query.data.value?.degraded ?? []),
    };
}

/** Retries the sources of the media that failed for a network or server error; `retriedCount` is how many had one. */
export function useRetryMediaSync() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (mediaIds: string[]) =>
            ensureSuccess(
                await api("/task/retry-sync", {
                    method: "POST",
                    body: { media_ids: mediaIds },
                    schema: RetryMediaSyncResponseSchema,
                }),
                "Failed to retry the sync",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: mediaKeys.lists() }),
    });
}

export function useQueueMediaAi() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (mediaIds: string[]) =>
            ensureSuccess(
                await api("/ai/media/process", {
                    method: "POST",
                    body: { media_ids: mediaIds },
                    schema: ApiSuccessResponseSchema,
                }),
                "Failed to queue AI enrichment",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: mediaKeys.lists() }),
    });
}

/** A media's title and time show in the media lists and in the posts that hold it. */
export function useUpdateMediaInfo() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, ...fields }: { id: string; title?: string; description?: string; published_time?: string | null }) =>
            ensureSuccess(
                await api(`/media/update-info/${id}`, {
                    method: "POST",
                    body: fields,
                    schema: ApiSuccessResponseSchema,
                }),
                "Failed to update media info",
            ),
        onSuccess: () =>
            Promise.all([
                queryClient.invalidateQueries({ queryKey: mediaKeys.all }),
                queryClient.invalidateQueries({ queryKey: postKeys.all }),
            ]),
    });
}

/** The callers update the tags they show optimistically, so only the posts that list them reload. */
export function useReplaceMediaTags() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, tags }: { id: string; tags: string[] }) =>
            ensureSuccess(
                await api(`/media/${id}/tags/replace`, {
                    method: "POST",
                    body: { tags },
                    schema: ApiSuccessResponseSchema,
                }),
                "Failed to replace the tags",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: postKeys.all }),
    });
}
