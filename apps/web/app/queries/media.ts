import { computed } from "vue";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import { useApiClient } from "@/composables/useApi";
import { useMediaStore } from "@/stores/media";
import type { ApiResponse } from "@/types/api";
import { MediaPreviewsSchema, SourceErrorKindSchema, type MediaPreviews, type SourceErrorKind } from "@/types/post";
import { previewPosterUrl, previewSrcset, previewThumbnailUrl } from "@/utils/media";
import { useActiveLibrary } from "./libraries";
import { mediaKeys, postKeys } from "./keys";

export const MediaListResponseBodySchema = v.object({
    id: v.string(),
    eid: v.string(),
    post_id: v.nullable(v.string()),
    source: v.string(),
    title: v.nullable(v.string()),
    type: v.string(),
    create_time: v.string(),
    published_time: v.nullable(v.string()),
    post_media_count: v.nullable(v.number()),
    media_count: v.number(),
    url: v.nullable(v.string()),
    mime_type: v.optional(v.nullable(v.string())),
    previews: MediaPreviewsSchema,
    sync_status: v.optional(v.nullable(v.string())),
    /** The kind that sums up the errors on its imported sources; only `/media/list` items carry it. */
    error_kind: v.optional(v.nullable(SourceErrorKindSchema)),
    ai_status: v.optional(v.nullable(v.string())),
    ai_error: v.optional(v.nullable(v.string())),
    matched_details: v.optional(v.nullable(v.unknown())),
    score: v.optional(v.nullable(v.number())),
});

export type MediaListItem = v.InferOutput<typeof MediaListResponseBodySchema>;

/** An AI channel that did not take part in a search, as reported by `/search`. */
export interface SearchDegradation {
    channel: "ai" | "text_semantic" | "visual_semantic" | "rerank";
    reason: string;
}

export interface MatchedDetails {
    keyword?: Record<string, unknown> | null;
    text_semantic?: {
        distance?: number | null;
        caption?: string | null;
    } | null;
    visual_semantic?: {
        distance?: number | null;
        scene?: string | null;
        styles?: string[] | null;
    } | null;
    /** Reranker relevance score; higher is more relevant. */
    rerank?: { score: number } | null;
}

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
    date: string;
    tags?: string[];
}

interface ApiSearchItem {
    id: string;
    title: string | null;
    type?: string;
    create_time?: string;
    published_time?: string | null;
    media_url?: string | null;
    url?: string | null;
    previews: MediaPreviews;
    sync_status?: string | null;
    ai_status?: string | null;
    ai_error?: string | null;
    matched_details?: unknown;
    score?: number | null;
}

interface MediaListPage {
    list: MediaListItem[];
    total: number;
    /** AI channels the search ran without; non-empty means results may be incomplete. */
    degraded: SearchDegradation[];
}

/** Display fields depend on the viewer's time zone, so they are derived from the cached API items rather than cached. */
const toMappedMedia = (item: MediaListItem): MappedMediaItem => {
    const displayTime = item.published_time ?? item.create_time;
    return {
        ...item,
        mime_type: item.mime_type || null,
        thumbnail: previewThumbnailUrl(item.previews),
        poster: previewPosterUrl(item.previews),
        srcset: previewSrcset(item.previews),
        sync_status: item.sync_status || "PENDING",
        error_kind: item.error_kind ?? null,
        ai_status: item.ai_status || "PENDING",
        ai_error: item.ai_error || null,
        matched_details: (item.matched_details as MatchedDetails) || undefined,
        date: displayTime
            ? Temporal.Instant.from(displayTime).toZonedDateTimeISO(Temporal.Now.timeZoneId()).toLocaleString(undefined, {
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
              })
            : "Unknown",
    };
};

const selectMediaPage = (page: MediaListPage) => ({ ...page, list: page.list.map(toMappedMedia) });

/**
 * The page of the active library's media that the media store's filters select. A keyword with AI search on
 * goes to `/search`; `/search` takes neither the AI coverage nor the sync status filter, so a keyword with one
 * of them falls back to the list's title match.
 */
export function useMediaListQuery() {
    const api = useApiClient();
    const store = useMediaStore();
    const { activeLibraryId } = useActiveLibrary();

    const params = computed(() => ({
        library_id: activeLibraryId.value,
        page: store.page,
        count: store.count,
        keyword: store.searchKeyword,
        source: store.source,
        sort_by: store.sortBy,
        sort_order: store.sortOrder,
        type: store.mediaType,
        sync_status: store.syncStatus,
        display_mode: store.displayMode,
        ai_coverage: store.aiCoverage,
        ai: store.useAiSearch,
    }));

    const query = useQuery({
        queryKey: computed(() => mediaKeys.list(params.value)),
        enabled: computed(() => !!activeLibraryId.value),
        placeholderData: keepPreviousData,
        queryFn: async (): Promise<MediaListPage> => {
            const { ai, ...filters } = params.value;
            if (filters.keyword.trim() && ai && !filters.ai_coverage && !filters.sync_status) {
                const res = await api<ApiResponse<{ list: ApiSearchItem[]; total: number; degraded: SearchDegradation[] }>>("/search", {
                    query: {
                        page: filters.page,
                        count: filters.count,
                        keyword: filters.keyword,
                        source: filters.source,
                        library_id: filters.library_id,
                    },
                });
                if (!res?.data) throw new Error(res?.message || "Failed to search media");
                return {
                    list: res.data.list.map((item) => ({
                        id: item.id,
                        eid: "",
                        post_id: null,
                        source: filters.source || "UNKNOWN",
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
                    total: res.data.total || 0,
                    degraded: res.data.degraded ?? [],
                };
            }
            const res = await api<ApiResponse<{ list: MediaListItem[]; total?: number }>>("/media/list", { query: filters });
            if (!res?.data) throw new Error(res?.message || "Failed to load media");
            return { list: res.data.list, total: res.data.total || 0, degraded: [] };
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

const ensureSuccess = <T>(res: ApiResponse<T> | undefined, message: string) => {
    if (!res?.success) throw new Error(res?.message || message);
    return res;
};

/** Retries the sources of the media that failed for a network or server error; `retriedCount` is how many had one. */
export function useRetryMediaSync() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (mediaIds: string[]) =>
            ensureSuccess(
                await api<ApiResponse<{ retriedCount: number }>>("/task/retry-sync", { method: "POST", body: { media_ids: mediaIds } }),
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
                await api<ApiResponse<unknown>>("/ai/media/process", { method: "POST", body: { media_ids: mediaIds } }),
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
                await api<ApiResponse<unknown>>(`/media/update-info/${id}`, { method: "POST", body: fields }),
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
                await api<ApiResponse<unknown>>(`/media/${id}/tags/replace`, { method: "POST", body: { tags } }),
                "Failed to replace the tags",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: postKeys.all }),
    });
}
