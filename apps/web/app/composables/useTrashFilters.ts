import * as v from "valibot";
import { computed } from "vue";
import type { LocationQuery, Router } from "vue-router";
import { TrashListQuerySchema, type TrashType, updateRouteQuery } from "@/utils/filter-schemas";

/** Reads and writes trash page filters directly from `route.query`, resetting `page` when a filter changes. */
export function useTrashFilters(context?: { route: { query: LocationQuery }; router: Pick<Router, "push"> }) {
    const route = context?.route ?? useRoute();
    const router = context?.router ?? useRouter();

    const parsed = computed(() => v.parse(TrashListQuerySchema, route.query));

    const update = (patch: Record<string, string | undefined>) => updateRouteQuery(router, route.query, patch);

    const activeTab = computed<TrashType>({
        get: () => parsed.value.tab,
        set: (value) => update({ tab: value === "all" ? undefined : value, page: undefined }),
    });

    const keyword = computed({
        get: () => parsed.value.keyword,
        set: (value: string) => update({ keyword: value || undefined, page: undefined }),
    });

    const page = computed({
        get: () => parsed.value.page,
        set: (value: number) => update({ page: value > 1 ? String(value) : undefined }),
    });

    const count = computed({
        get: () => parsed.value.count,
        set: (value: number) => update({ count: value !== 20 ? String(value) : undefined, page: undefined }),
    });

    return {
        activeTab,
        keyword,
        page,
        count,
    };
}
