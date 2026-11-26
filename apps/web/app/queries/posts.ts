import { computed, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { useApiClient } from "@/composables/useApi";
import { usePostStore } from "@/stores/posts";
import type { ApiResponse } from "@/types/api";
import type { ApiPostDetail, ApiPostListItem, MediaDetail, MediaType, Platform, Post, PostMedia, PostMediaPage } from "@/types/post";
import { previewLargestUrl, previewPosterUrl, previewSrcset, previewThumbnailUrl } from "@/utils/media";
import { useActiveLibrary } from "./libraries";
import { postKeys } from "./keys";

export interface PostAuthor {
    id: string;
    nickname: string;
    platform: Platform;
    avatar_url: string | null;
}

/** Formats in the viewer's time zone, so it runs in `select` on the cached API data rather than in the query. */
const formatDisplayTime = (time: string | null | undefined) =>
    time
        ? Temporal.Instant.from(time).toZonedDateTimeISO(Temporal.Now.timeZoneId()).toLocaleString(undefined, {
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
          })
        : "Unknown";

const toPost = (apiPost: ApiPostListItem): Post => ({
    ...apiPost,
    id: apiPost.id,
    title: apiPost.title || "Untitled",
    author: apiPost.author_name || "Unknown",
    tags: apiPost.tags || undefined,
    create_time: apiPost.create_time || undefined,
    published_time: apiPost.published_time || undefined,
    date: formatDisplayTime(apiPost.published_time ?? apiPost.create_time),
    platform: (apiPost.source || "UNKNOWN") as Platform,
    type: apiPost.type as "TEXT" | "MULTI_MEDIA",
    url: apiPost.url,
    sync_status: apiPost.sync_status || "PENDING",
    media: apiPost.media.map((m) => ({
        ...m,
        // Post cards play a video from its main original and show every other type by its largest preview.
        url: m.type === "VIDEO" ? m.url : previewLargestUrl(m.previews),
        thumbnail: previewThumbnailUrl(m.previews),
        poster: previewPosterUrl(m.previews),
        srcset: previewSrcset(m.previews),
    })),
});

const toPostFromDetail = (detail: ApiPostDetail): Post =>
    ({
        ...detail,
        id: detail.id || "",
        library_id: detail.library_id || "",
        eid: detail.eid || "",
        source: detail.source || "UNKNOWN",
        title: detail.title || "Untitled",
        description: detail.description || "",
        platform: (detail.source || "UNKNOWN") as Platform,
        author: detail.author_name || "Unknown",
        date: formatDisplayTime(detail.published_time ?? detail.create_time),
        width: 1080,
        height: 1920,
        type: detail.type as "TEXT" | "MULTI_MEDIA",
        originalUrl: detail.url || "",
        sync_status: detail.sync_status || "PENDING",
        error_kind: detail.error_kind,
    }) as Post;

const selectPostPage = (page: { list: ApiPostListItem[]; total: number }) => ({ ...page, list: page.list.map(toPost) });

/** The page of the active library's posts that the post store's filters select. */
export function usePostListQuery(options: { enabled?: MaybeRefOrGetter<boolean> } = {}) {
    const api = useApiClient();
    const store = usePostStore();
    const { activeLibraryId } = useActiveLibrary();

    const params = computed(() => ({
        library_id: activeLibraryId.value,
        page: store.page,
        count: store.count,
        keyword: store.searchKeyword,
        source: store.source,
        sort_by: store.sortBy,
        sort_order: store.sortOrder,
        author_ids: store.authorIds.join(","),
        tag_ids: store.tagIds.join(","),
        media_type: store.mediaType,
        sync_status: store.syncStatus,
    }));

    const query = useQuery({
        queryKey: computed(() => postKeys.list(params.value)),
        enabled: computed(() => !!activeLibraryId.value && toValue(options.enabled ?? true)),
        placeholderData: keepPreviousData,
        queryFn: async () => {
            const res = await api<ApiResponse<{ list: ApiPostListItem[]; total?: number }>>("/post/list", { query: params.value });
            if (!res?.data) throw new Error(res?.message || "Failed to load posts");
            return { list: res.data.list, total: res.data.total || 0 };
        },
        select: selectPostPage,
    });

    return {
        ...query,
        posts: computed(() => query.data.value?.list ?? []),
        total: computed(() => query.data.value?.total ?? 0),
    };
}

/** One post's detail. The detail endpoint leaves out the post's media; `usePostMediaQuery` loads them. */
export function usePostDetailQuery(postId: MaybeRefOrGetter<string | null>) {
    const api = useApiClient();
    return useQuery({
        queryKey: computed(() => postKeys.detail(toValue(postId))),
        enabled: computed(() => !!toValue(postId)),
        staleTime: 5 * 60 * 1000,
        gcTime: 30 * 60 * 1000,
        queryFn: async () => {
            const res = await api<ApiResponse<ApiPostDetail>>(`/post/detail/${toValue(postId)}`);
            if (!res?.data) throw new Error(res?.message || "Failed to load the post");
            return res.data;
        },
        select: toPostFromDetail,
    });
}

const POST_MEDIA_PAGE_SIZE = 50;

/** The post list only carries previews; they stand in for the first page until the full media items load. */
const seedMediaPage = (postId: string, media: PostMedia[]): PostMediaPage => ({
    list: media.map((m, index) => ({
        id: m.id,
        post_id: postId,
        post_url: null,
        type: m.type,
        title: m.title ?? null,
        sort_order: index,
        position: index,
        previews: m.previews,
        url: m.url,
        width: null,
        height: null,
        duration: null,
        cover: null,
        cover_source: null,
        error_kind: null,
        playback: null,
        originals: [],
        captions: [],
    })),
    page: 1,
    limit: POST_MEDIA_PAGE_SIZE,
    total: media.length,
    total_pages: 1,
});

/**
 * A page of a post's media. `page`, `keyword` and `type` select it and reset when the post changes. While a page
 * loads, the post's previous page stays shown, and for the first page of a post the list's preview media do.
 */
export function usePostMediaQuery(postId: MaybeRefOrGetter<string | null>, previewMedia: () => PostMedia[] | undefined) {
    const api = useApiClient();
    const page = ref(1);
    const keyword = ref("");
    const type = ref<MediaType | undefined>(undefined);
    watch(
        () => toValue(postId),
        () => {
            page.value = 1;
            keyword.value = "";
            type.value = undefined;
        },
    );

    const params = computed(() => ({
        page: page.value,
        limit: POST_MEDIA_PAGE_SIZE,
        keyword: keyword.value || undefined,
        type: type.value,
    }));

    const query = useQuery({
        queryKey: computed(() => postKeys.mediaPage(toValue(postId), params.value)),
        enabled: computed(() => !!toValue(postId)),
        queryFn: async () => {
            const res = await api<ApiResponse<PostMediaPage>>(`/post/${toValue(postId)}/media`, { query: params.value });
            if (!res?.data) throw new Error(res?.message || "Failed to load the post's media");
            return res.data;
        },
        placeholderData: (previousData, previousQuery) => {
            const id = toValue(postId);
            if (!id) return undefined;
            if (previousData && previousQuery?.queryKey[2] === id) return previousData;
            const media = previewMedia();
            const unfiltered = !keyword.value && !type.value;
            return page.value === 1 && unfiltered && media?.length ? seedMediaPage(id, media) : undefined;
        },
    });

    return {
        ...query,
        page,
        keyword,
        type,
        list: computed<MediaDetail[]>(() => query.data.value?.list ?? []),
        total: computed(() => query.data.value?.total ?? 0),
        totalPages: computed(() => query.data.value?.total_pages ?? 0),
    };
}

/**
 * The authors the author filter offers (matching its search and the platform filter), and every author by ID,
 * including the selected ones the search does not show.
 */
export function usePostAuthors() {
    const api = useApiClient();
    const store = usePostStore();
    const { activeLibraryId } = useActiveLibrary();

    const fetchAuthors = async (query: object) => {
        const res = await api<ApiResponse<PostAuthor[]>>("/post/authors", { query });
        if (!res?.data) throw new Error(res?.message || "Failed to load authors");
        return res.data;
    };

    const searchParams = computed(() => ({
        library_id: activeLibraryId.value,
        keyword: store.authorSearchKeyword || undefined,
        platform: store.source || undefined,
    }));
    const searchQuery = useQuery({
        queryKey: computed(() => postKeys.authors(searchParams.value)),
        enabled: computed(() => !!activeLibraryId.value),
        queryFn: () => fetchAuthors(searchParams.value),
    });

    const selectedParams = computed(() => ({ library_id: activeLibraryId.value, author_ids: store.authorIds.join(",") }));
    const selectedAuthorsQuery = useQuery({
        queryKey: computed(() => postKeys.authors(selectedParams.value)),
        enabled: computed(() => !!activeLibraryId.value && store.authorIds.length > 0),
        placeholderData: keepPreviousData,
        queryFn: () => fetchAuthors(selectedParams.value),
    });

    return {
        selectedAuthorsQuery,
        authors: computed(() => searchQuery.data.value ?? []),
        authorById: computed(
            () =>
                new Map(
                    [...(selectedAuthorsQuery.data.value ?? []), ...(searchQuery.data.value ?? [])].map((author) => [author.id, author]),
                ),
        ),
    };
}

const ensureSuccess = <T>(res: ApiResponse<T> | undefined, message: string) => {
    if (!res?.success) throw new Error(res?.message || message);
    return res;
};

/** Retries the sources of the posts' media that failed for a network or server error; `retriedCount` is how many media had one. */
export function useRetryPostSync() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (postIds: string[]) =>
            ensureSuccess(
                await api<ApiResponse<{ retriedCount: number }>>("/task/retry-sync", { method: "POST", body: { post_ids: postIds } }),
                "Failed to retry the sync",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: postKeys.lists() }),
    });
}

export function useQueuePostAi() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (postIds: string[]) =>
            ensureSuccess(
                await api<ApiResponse<unknown>>("/ai/media/process", { method: "POST", body: { post_ids: postIds } }),
                "Failed to queue AI enrichment",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: postKeys.lists() }),
    });
}

export function useUpdatePostInfo() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            id,
            ...fields
        }: {
            id: string;
            title?: string;
            description?: string;
            published_time?: string | null;
            url?: string | null;
        }) =>
            ensureSuccess(
                await api<ApiResponse<unknown>>(`/post/update-info/${id}`, { method: "POST", body: fields }),
                "Failed to update the post",
            ),
        onSuccess: (_res, { id }) =>
            Promise.all([
                queryClient.invalidateQueries({ queryKey: postKeys.detail(id) }),
                queryClient.invalidateQueries({ queryKey: postKeys.lists() }),
            ]),
    });
}

/**
 * The callers update the post's tags in place and in its detail, so only the lists reload; reloading the detail
 * would reset what the detail view shows, such as the carousel position.
 */
export function useReplacePostTags() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, tags }: { id: string; tags: string[] }) =>
            ensureSuccess(
                await api<ApiResponse<unknown>>(`/post/${id}/tags/replace`, { method: "POST", body: { tags } }),
                "Failed to replace the tags",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: postKeys.lists() }),
    });
}
