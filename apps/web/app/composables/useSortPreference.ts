import { computed, type Ref } from "vue";
import * as v from "valibot";
import { SortOrderSchema, type SortOrder, type SortPreference } from "@/utils/filter-schemas";

/**
 * Resolves a list's sort field and direction from URL query parameters first, falling back to the
 * persisted user preference cookie, and saves any explicit user change back to both.
 */
export function useSortPreference<TBy extends string>(options: {
    bySchema: v.BaseSchema<unknown, TBy, v.BaseIssue<unknown>>;
    defaultBy: TBy;
    urlBy: Ref<TBy | undefined>;
    urlOrder: Ref<SortOrder | undefined>;
    savedPreference: Ref<SortPreference<TBy> | null>;
    updateQuery: (patch: Record<string, string | undefined>) => unknown;
}) {
    const preferenceSchema = v.object({ by: options.bySchema, order: SortOrderSchema });

    const saved = computed<SortPreference<TBy> | null>(() => {
        const parsed = v.safeParse(preferenceSchema, options.savedPreference.value);
        return parsed.success ? parsed.output : null;
    });

    const sortBy = computed<TBy>({
        get: () => options.urlBy.value ?? saved.value?.by ?? options.defaultBy,
        set: (value) => {
            const order = sortOrder.value;
            options.savedPreference.value = { by: value, order };
            options.updateQuery({
                sort_by: value === options.defaultBy ? undefined : value,
                page: undefined,
            });
        },
    });

    const sortOrder = computed<SortOrder>({
        get: () => {
            if (options.urlOrder.value) return options.urlOrder.value;
            if (options.urlBy.value) return "desc";
            return saved.value?.order ?? "desc";
        },
        set: (value) => {
            const by = sortBy.value;
            options.savedPreference.value = { by, order: value };
            options.updateQuery({
                sort_order: value === "desc" ? undefined : value,
                page: undefined,
            });
        },
    });

    const setSort = (by: TBy, order: SortOrder) => {
        options.savedPreference.value = { by, order };
        options.updateQuery({
            sort_by: by === options.defaultBy ? undefined : by,
            sort_order: order === "desc" ? undefined : order,
            page: undefined,
        });
    };

    return { sortBy, sortOrder, setSort };
}
