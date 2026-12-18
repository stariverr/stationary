import { computed, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import { keepPreviousData, partialMatchKey, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import * as v from "valibot";
import {
    apiErrorStatus,
    apiResponseSchema,
    ApiSuccessResponseSchema,
    ensureData,
    ensureSuccess,
    useApiClient,
    type ApiClient,
} from "@/composables/useApi";
import { usePostFilters } from "@/composables/usePostFilters";
import {
    Platform,
    PlatformSchema,
    PostAnswersPageSchema,
    PostContextSchema,
    PostConversationPageSchema,
    PostConversationRepliesPageSchema,
    PostDetailResponseBodySchema,
    PostListItemSchema,
    PostMediaPageSchema,
    type ApiPostDetail,
    type ApiPostListItem,
    type MediaDetail,
    type MediaType,
    type Post,
    type PostMedia,
    type PostMediaPage,
} from "@/types/post";
import { previewLargestUrl, previewPosterUrl, previewSrcset, previewThumbnailUrl } from "@/utils/media";
import { useActiveLibrary } from "./libraries";
import { postKeys } from "./keys";

export const PostAuthorSchema = v.object({
    id: v.string(),
    nickname: v.string(),
    platform: PlatformSchema,
    avatar_url: v.nullable(v.string()),
});
export type PostAuthor = v.InferOutput<typeof PostAuthorSchema>;

const PostListResponseSchema = apiResponseSchema(
    v.object({
        list: v.array(PostListItemSchema),
        total: v.optional(v.number()),
    }),
);
const PostDetailResponseSchema = apiResponseSchema(PostDetailResponseBodySchema);
const PostContextResponseSchema = apiResponseSchema(PostContextSchema);
const PostAnswersResponseSchema = apiResponseSchema(PostAnswersPageSchema);
const PostConversationRepliesResponseSchema = apiResponseSchema(PostConversationRepliesPageSchema);
const PostConversationResponseSchema = apiResponseSchema(PostConversationPageSchema);
const PostMediaPageResponseSchema = apiResponseSchema(PostMediaPageSchema);
const PostAuthorsResponseSchema = apiResponseSchema(v.array(PostAuthorSchema));
const RetrySyncResponseSchema = apiResponseSchema(v.object({ retriedCount: v.number() }));
const PostImageOriginalUrlResponseSchema = apiResponseSchema(v.object({ url: v.nullable(v.string()) }));

/** Fetches the presigned URL of an inline image's original on demand; returns null when not yet downloaded. */
export async function fetchInlineImageOriginalUrl(api: ApiClient, postId: string, eid: string): Promise<string | null> {
    const res = await api(`/post/${postId}/inline-image/${encodeURIComponent(eid)}/original-url`, {
        schema: PostImageOriginalUrlResponseSchema,
    });
    return ensureData(res, "Failed to load the original image").url;
}

/** Fetches the presigned URL of a post cover's original on demand; returns null when not yet downloaded. */
export async function fetchPostCoverOriginalUrl(api: ApiClient, postId: string): Promise<string | null> {
    const res = await api(`/post/${postId}/cover/original-url`, {
        schema: PostImageOriginalUrlResponseSchema,
    });
    return ensureData(res, "Failed to load the cover image").url;
}

const parsePlatform = (source?: string | null): Platform => v.parse(v.fallback(PlatformSchema, Platform.UNKNOWN), source);

const toPost = (apiPost: ApiPostListItem): Post => ({
    ...apiPost,
    id: apiPost.id,
    // A summary names neither; the detail does.
    eid: "",
    title: apiPost.title || "Untitled",
    author: apiPost.author_name || "Unknown",
    tags: apiPost.tags || undefined,
    create_time: apiPost.create_time || undefined,
    published_time: apiPost.published_time || undefined,
    platform: parsePlatform(apiPost.source),
    type: apiPost.type,
    url: null,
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

export const toPostFromDetail = (detail: ApiPostDetail): Post => ({
    id: detail.id || "",
    library_id: detail.library_id || "",
    eid: detail.eid || "",
    kind: detail.kind,
    title: detail.title || "Untitled",
    excerpt: detail.excerpt,
    description: detail.description || "",
    format: detail.format,
    inline_images: detail.inline_images,
    source: detail.source || "UNKNOWN",
    tags: detail.tags ?? undefined,
    author_name: detail.author_name ?? null,
    author_avatar_url: detail.author_avatar_url ?? null,
    author_external_id: detail.author_external_id ?? null,
    create_time: detail.create_time ?? undefined,
    published_time: detail.published_time ?? null,
    media_count: detail.media_count,
    url: detail.url || "",
    sync_status: detail.sync_status || "PENDING",
    error_kind: detail.error_kind,
    rating: detail.rating,
    cover: detail.cover,
    quote_cover: detail.quote_cover,
    reply_to: detail.reply_to,
    platform: parsePlatform(detail.source),
    author: detail.author_name || "Unknown",
    type: detail.type,
    originalUrl: detail.url || "",
});

const selectPostPage = (page: { list: ApiPostListItem[]; total: number }) => ({ ...page, list: page.list.map(toPost) });

/** The page of the active library's posts that the URL's filters select. */
export function usePostListQuery(options: { enabled?: MaybeRefOrGetter<boolean> } = {}) {
    const api = useApiClient();
    const filters = usePostFilters();
    const { activeLibraryId } = useActiveLibrary();

    const params = computed(() => ({
        library_id: activeLibraryId.value,
        page: filters.page.value,
        count: filters.count.value,
        keyword: filters.keyword.value,
        source: filters.source.value,
        sort_by: filters.sortBy.value,
        sort_order: filters.sortOrder.value,
        author_ids: filters.authorIds.value.join(","),
        tag_ids: filters.tagIds.value.join(","),
        media_type: filters.mediaType.value,
        sync_status: filters.syncStatus.value,
        min_rating: filters.minRating.value,
    }));

    const query = useQuery({
        queryKey: computed(() => postKeys.list(params.value)),
        enabled: computed(() => !!activeLibraryId.value && toValue(options.enabled ?? true)),
        placeholderData: keepPreviousData,
        queryFn: async () => {
            const res = await api("/post/list", { query: params.value, schema: PostListResponseSchema });
            const data = ensureData(res, "Failed to load posts");
            return { list: data.list, total: data.total || 0 };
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
        retry: (failureCount, error) => {
            if (v.isValiError(error)) return false;
            const status = apiErrorStatus(error);
            return status !== 404 && status !== 400 && failureCount < 3;
        },
        queryFn: async () => {
            const res = await api(`/post/detail/${toValue(postId)}`, { schema: PostDetailResponseSchema });
            return ensureData(res, "Failed to load the post");
        },
        select: toPostFromDetail,
    });
}

/** What a post depends on (quoted post, root, parent chain) and its same-author thread. */
export function usePostContextQuery(postId: MaybeRefOrGetter<string | null>) {
    const api = useApiClient();
    return useQuery({
        queryKey: computed(() => postKeys.context(toValue(postId))),
        enabled: computed(() => !!toValue(postId)),
        staleTime: 5 * 60 * 1000,
        queryFn: async () => {
            const res = await api(`/post/${toValue(postId)}/context`, { schema: PostContextResponseSchema });
            return ensureData(res, "Failed to load the post's context");
        },
    });
}

const CONVERSATION_REPLIES_PAGE_SIZE = 10;
const QUESTION_ANSWERS_PAGE_SIZE = 20;

/**
 * The saved answers pointing to a question, oldest first and a page at a time (docs/content_model.zh-Hans.md "4.1"):
 * each item is a summary without the full body, which loads on demand when expanded in place.
 */
export function usePostAnswersQuery(postId: MaybeRefOrGetter<string | null>, enabled: MaybeRefOrGetter<boolean> = true) {
    const api = useApiClient();
    return useInfiniteQuery({
        queryKey: computed(() => postKeys.answers(toValue(postId))),
        enabled: computed(() => !!toValue(postId) && toValue(enabled)),
        staleTime: 5 * 60 * 1000,
        initialPageParam: 1,
        queryFn: async ({ pageParam }) => {
            const res = await api(`/post/${toValue(postId)}/answers`, {
                query: { page: pageParam, page_size: QUESTION_ANSWERS_PAGE_SIZE },
                schema: PostAnswersResponseSchema,
            });
            return ensureData(res, "Failed to load the question's answers");
        },
        getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
    });
}

/**
 * The other saved replies in the post's conversation, a page at a time (docs/content_model.zh-Hans.md "4.1"): a root
 * can gather any number of them, so the list shows the first few and loads the rest on request.
 */
export function usePostConversationRepliesQuery(postId: MaybeRefOrGetter<string | null>, enabled: MaybeRefOrGetter<boolean> = true) {
    const api = useApiClient();
    return useInfiniteQuery({
        queryKey: computed(() => postKeys.conversationReplies(toValue(postId))),
        enabled: computed(() => !!toValue(postId) && toValue(enabled)),
        staleTime: 5 * 60 * 1000,
        initialPageParam: 1,
        queryFn: async ({ pageParam }) => {
            const res = await api(`/post/${toValue(postId)}/conversation-replies`, {
                query: { page: pageParam, page_size: CONVERSATION_REPLIES_PAGE_SIZE },
                schema: PostConversationRepliesResponseSchema,
            });
            return ensureData(res, "Failed to load the other replies in the conversation");
        },
        getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
    });
}

const CONVERSATION_PAGE_SIZE = 10;

/**
 * The whole conversation below a root, a page of branches at a time (docs/content_model.zh-Hans.md "4.1"): a root can
 * gather any number of replies, so the first branches show and the rest load on request. A reply has none, and shows
 * its own path instead.
 */
export function usePostConversationQuery(postId: MaybeRefOrGetter<string | null>) {
    const api = useApiClient();
    return useInfiniteQuery({
        queryKey: computed(() => postKeys.conversation(toValue(postId))),
        enabled: computed(() => !!toValue(postId)),
        staleTime: 5 * 60 * 1000,
        initialPageParam: 1,
        queryFn: async ({ pageParam }) => {
            const res = await api(`/post/${toValue(postId)}/conversation`, {
                query: { page: pageParam, page_size: CONVERSATION_PAGE_SIZE },
                schema: PostConversationResponseSchema,
            });
            return ensureData(res, "Failed to load the post's conversation");
        },
        getNextPageParam: (last) => (last.page * last.page_size < last.total ? last.page + 1 : undefined),
    });
}

const POST_MEDIA_PAGE_SIZE = 50;

/** What a post summary knows of a media: enough to stand in for it until the full item loads. */
export type SeedMedia = Pick<PostMedia, "id" | "type" | "previews" | "url"> & { title?: string | null };

/** The post list only carries previews; they stand in for the first page until the full media items load. */
const seedMediaPage = (postId: string, media: SeedMedia[]): PostMediaPage => ({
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
        rating: null,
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
export function usePostMediaQuery(postId: MaybeRefOrGetter<string | null>, previewMedia: () => SeedMedia[] | undefined) {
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
            const res = await api(`/post/${toValue(postId)}/media`, {
                query: params.value,
                schema: PostMediaPageResponseSchema,
            });
            return ensureData(res, "Failed to load the post's media");
        },
        placeholderData: (previousData, previousQuery) => {
            const id = toValue(postId);
            if (!id) return undefined;
            if (previousData && previousQuery && partialMatchKey(previousQuery.queryKey, postKeys.media(id))) return previousData;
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
    const filters = usePostFilters();
    const { activeLibraryId } = useActiveLibrary();
    const authorSearchKeyword = ref("");

    const fetchAuthors = async (query: object) => {
        const res = await api("/post/authors", { query, schema: PostAuthorsResponseSchema });
        return ensureData(res, "Failed to load authors");
    };

    const searchParams = computed(() => ({
        library_id: activeLibraryId.value,
        keyword: authorSearchKeyword.value || undefined,
        platform: filters.source.value || undefined,
    }));
    const searchQuery = useQuery({
        queryKey: computed(() => postKeys.authors(searchParams.value)),
        enabled: computed(() => !!activeLibraryId.value),
        queryFn: () => fetchAuthors(searchParams.value),
    });

    const selectedParams = computed(() => ({ library_id: activeLibraryId.value, author_ids: filters.authorIds.value.join(",") }));
    const selectedAuthorsQuery = useQuery({
        queryKey: computed(() => postKeys.authors(selectedParams.value)),
        enabled: computed(() => !!activeLibraryId.value && filters.authorIds.value.length > 0),
        placeholderData: keepPreviousData,
        queryFn: () => fetchAuthors(selectedParams.value),
    });

    return {
        authorSearchKeyword,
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

/** Retries the sources of the posts' media that failed for a network or server error; `retriedCount` is how many had one. */
export function useRetryPostSync() {
    const api = useApiClient();
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (postIds: string[]) =>
            ensureSuccess(
                await api("/task/retry-sync", {
                    method: "POST",
                    body: { post_ids: postIds },
                    schema: RetrySyncResponseSchema,
                }),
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
                await api("/ai/media/process", {
                    method: "POST",
                    body: { post_ids: postIds },
                    schema: ApiSuccessResponseSchema,
                }),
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
                await api(`/post/update-info/${id}`, {
                    method: "POST",
                    body: fields,
                    schema: ApiSuccessResponseSchema,
                }),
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
                await api(`/post/${id}/tags/replace`, {
                    method: "POST",
                    body: { tags },
                    schema: ApiSuccessResponseSchema,
                }),
                "Failed to replace the tags",
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: postKeys.lists() }),
    });
}
