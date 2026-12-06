import * as v from "valibot";
import { computed } from "vue";
import type { LocationQuery, RouteLocationNormalizedLoaded, Router } from "vue-router";
import { PostListQuerySchema, type PostSortBy, type SortOrder, updateRouteQuery } from "@/utils/filter-schemas";
import type { MediaType, Platform, SyncStatus } from "@/types/post";

export interface RouteContext {
    route: Pick<RouteLocationNormalizedLoaded, "query" | "name" | "params">;
    router: Pick<Router, "push" | "replace">;
}

/** Reads and writes post list filters directly from `route.query`, resetting `page` when a filter changes. */
export function usePostFilters(context?: { route: { query: LocationQuery }; router: Pick<Router, "push"> }) {
    const route = context?.route ?? useRoute();
    const router = context?.router ?? useRouter();

    const parsed = computed(() => v.parse(PostListQuerySchema, route.query));

    const update = (patch: Record<string, string | undefined>) => updateRouteQuery(router, route.query, patch);

    const keyword = computed({
        get: () => parsed.value.keyword,
        set: (value: string) => update({ keyword: value || undefined, page: undefined }),
    });

    const source = computed<Platform | undefined>({
        get: () => parsed.value.source,
        set: (value) => update({ source: value, page: undefined }),
    });

    const page = computed({
        get: () => parsed.value.page,
        set: (value: number) => update({ page: value > 1 ? String(value) : undefined }),
    });

    const count = computed({
        get: () => parsed.value.count,
        set: (value: number) => update({ count: value !== 20 ? String(value) : undefined, page: undefined }),
    });

    const sortBy = computed<PostSortBy>({
        get: () => parsed.value.sort_by,
        set: (value) => update({ sort_by: value === "import_time" ? undefined : value, page: undefined }),
    });

    const sortOrder = computed<SortOrder>({
        get: () => parsed.value.sort_order,
        set: (value) => update({ sort_order: value === "desc" ? undefined : value, page: undefined }),
    });

    const authorIds = computed<string[]>({
        get: () => parsed.value.author_ids,
        set: (value) => update({ author_ids: value.length ? value.join(",") : undefined, page: undefined }),
    });

    const tagIds = computed<string[]>({
        get: () => parsed.value.tag_ids,
        set: (value) => update({ tag_ids: value.length ? value.join(",") : undefined, page: undefined }),
    });

    const mediaType = computed<MediaType | undefined>({
        get: () => parsed.value.media_type,
        set: (value) => update({ media_type: value, page: undefined }),
    });

    const syncStatus = computed<SyncStatus | undefined>({
        get: () => parsed.value.sync_status,
        set: (value) => update({ sync_status: value, page: undefined }),
    });

    const minRating = computed<number | undefined>({
        get: () => parsed.value.min_rating,
        set: (value) => update({ min_rating: value ? String(value) : undefined, page: undefined }),
    });

    const setSort = (by: PostSortBy, order: SortOrder) =>
        update({
            sort_by: by === "import_time" ? undefined : by,
            sort_order: order === "desc" ? undefined : order,
            page: undefined,
        });

    const patch = (updates: { source?: Platform | undefined; authorIds?: string[] }) => {
        const next: Record<string, string | undefined> = { page: undefined };
        if ("source" in updates) next.source = updates.source;
        if ("authorIds" in updates) next.author_ids = updates.authorIds?.length ? updates.authorIds.join(",") : undefined;
        return update(next);
    };

    const reset = () =>
        update({
            keyword: undefined,
            source: undefined,
            page: undefined,
            sort_by: undefined,
            sort_order: undefined,
            author_ids: undefined,
            tag_ids: undefined,
            media_type: undefined,
            sync_status: undefined,
            min_rating: undefined,
        });

    return {
        keyword,
        source,
        page,
        count,
        sortBy,
        sortOrder,
        authorIds,
        tagIds,
        mediaType,
        syncStatus,
        minRating,
        setSort,
        patch,
        reset,
    };
}

/** The currently open post (`/posts/:id`) and navigation between the post grid and detail panel, preserving filters. */
export function usePostRoute(context?: RouteContext) {
    const route = context?.route ?? useRoute();
    const router = context?.router ?? useRouter();

    const selectedPostId = computed(() => {
        const id = route.name === "posts-id" && "id" in route.params ? route.params.id : undefined;
        return typeof id === "string" && id ? id : null;
    });

    const selectPost = (id: string | number, options: { replace?: boolean } = {}) => {
        return router[options.replace ? "replace" : "push"]({ path: `/posts/${id}`, query: route.query });
    };

    const closePost = () => {
        return router.push({ path: "/posts", query: route.query });
    };

    return { selectedPostId, selectPost, closePost };
}
