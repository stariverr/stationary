import * as v from "valibot";
import { computed, inject, provide, ref, type InjectionKey, type Ref } from "vue";
import type { LocationQuery, Router } from "vue-router";
import { MediaListQuerySchema, type MediaDisplayMode, type MediaSortBy, type SortOrder, updateRouteQuery } from "@/utils/filter-schemas";
import type { MediaType, Platform, SyncStatus } from "@/types/post";

export interface MediaViewState {
    selectedMediaId: Ref<string | null>;
    selectMedia: (id: string | null) => void;
    useAiSearch: Ref<boolean>;
}

const mediaViewStateKey: InjectionKey<MediaViewState> = Symbol("mediaViewState");

/** Provides page-local lightbox selection and AI-search toggle shared by MediaGrid and MediaLightbox. */
export function provideMediaViewState(): MediaViewState {
    const selectedMediaId = ref<string | null>(null);
    const useAiSearch = ref(true);
    const selectMedia = (id: string | null) => {
        selectedMediaId.value = id;
    };
    const state: MediaViewState = { selectedMediaId, selectMedia, useAiSearch };
    provide(mediaViewStateKey, state);
    return state;
}

export function useMediaViewState(): MediaViewState {
    const injected = inject(mediaViewStateKey, null);
    if (injected) return injected;
    const selectedMediaId = ref<string | null>(null);
    return {
        selectedMediaId,
        selectMedia: (id: string | null) => {
            selectedMediaId.value = id;
        },
        useAiSearch: ref(true),
    };
}

/** Reads and writes media list filters directly from `route.query`, resetting `page` when a filter changes. */
export function useMediaFilters(context?: { route: { query: LocationQuery }; router: Pick<Router, "push"> }) {
    const route = context?.route ?? useRoute();
    const router = context?.router ?? useRouter();

    const parsed = computed(() => v.parse(MediaListQuerySchema, route.query));

    const update = (patch: Record<string, string | undefined>) => updateRouteQuery(router, route.query, patch);

    const keyword = computed({
        get: () => parsed.value.keyword,
        set: (value: string) => update({ keyword: value || undefined, page: undefined }),
    });

    const source = computed<Platform | undefined>({
        get: () => parsed.value.source,
        set: (value) => update({ source: value, page: undefined }),
    });

    const sortBy = computed<MediaSortBy>({
        get: () => parsed.value.sort_by,
        set: (value) => update({ sort_by: value === "create_time" ? undefined : value, page: undefined }),
    });

    const sortOrder = computed<SortOrder>({
        get: () => parsed.value.sort_order,
        set: (value) => update({ sort_order: value === "desc" ? undefined : value, page: undefined }),
    });

    const mediaType = computed<MediaType | undefined>({
        get: () => parsed.value.type,
        set: (value) => update({ type: value, page: undefined }),
    });

    const syncStatus = computed<SyncStatus | undefined>({
        get: () => parsed.value.sync_status,
        set: (value) => update({ sync_status: value, page: undefined }),
    });

    const minRating = computed<number | undefined>({
        get: () => parsed.value.min_rating,
        set: (value) => update({ min_rating: value ? String(value) : undefined, page: undefined }),
    });

    const displayMode = computed<MediaDisplayMode>({
        get: () => parsed.value.display_mode,
        set: (value) => update({ display_mode: value === "flat" ? undefined : value, page: undefined }),
    });

    const page = computed({
        get: () => parsed.value.page,
        set: (value: number) => update({ page: value > 1 ? String(value) : undefined }),
    });

    const count = computed({
        get: () => parsed.value.count,
        set: (value: number) => update({ count: value !== 20 ? String(value) : undefined, page: undefined }),
    });

    const aiCoverage = computed(() => parsed.value.ai_coverage);

    const clearAiCoverage = () => update({ ai_coverage: undefined, page: undefined });

    const setSort = (by: MediaSortBy, order: SortOrder) =>
        update({
            sort_by: by === "create_time" ? undefined : by,
            sort_order: order === "desc" ? undefined : order,
            page: undefined,
        });

    const reset = () =>
        update({
            keyword: undefined,
            source: undefined,
            type: undefined,
            sync_status: undefined,
            min_rating: undefined,
            sort_by: undefined,
            sort_order: undefined,
            page: undefined,
        });

    return {
        keyword,
        source,
        sortBy,
        sortOrder,
        mediaType,
        syncStatus,
        minRating,
        displayMode,
        page,
        count,
        aiCoverage,
        clearAiCoverage,
        setSort,
        reset,
    };
}
