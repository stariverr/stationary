import * as v from "valibot";
import type { LocationQuery, LocationQueryValue, Router } from "vue-router";
import { MediaTypeSchema, PlatformSchema, SyncStatusSchema } from "@/types/post";

export const PostSortBySchema = v.picklist(["import_time", "published_time", "rating"]);
export const MediaSortBySchema = v.picklist(["create_time", "published_time", "rating"]);
export const SortOrderSchema = v.picklist(["asc", "desc"]);
export const MediaDisplayModeSchema = v.picklist(["flat", "stacked"]);
export const AiCoverageFilterSchema = v.picklist(["incomplete", "unprocessable"]);
export const TrashTypeSchema = v.picklist(["all", "post", "media"]);
/** The lowest rating a list shows; 1 keeps every rated item. */
export const MinRatingSchema = v.pipe(
    v.unknown(),
    v.transform((val) => Number(val)),
    v.number(),
    v.integer(),
    v.minValue(1),
    v.maxValue(5),
);

export type PostSortBy = v.InferOutput<typeof PostSortBySchema>;
export type MediaSortBy = v.InferOutput<typeof MediaSortBySchema>;
export type SortOrder = v.InferOutput<typeof SortOrderSchema>;
export type MediaDisplayMode = v.InferOutput<typeof MediaDisplayModeSchema>;
export type AiCoverageFilter = v.InferOutput<typeof AiCoverageFilterSchema>;
export type TrashType = v.InferOutput<typeof TrashTypeSchema>;

export interface SortPreference<TBy extends string> {
    by: TBy;
    order: SortOrder;
}

export const PostSortPreferenceSchema = v.object({
    by: PostSortBySchema,
    order: SortOrderSchema,
});
export const MediaSortPreferenceSchema = v.object({
    by: MediaSortBySchema,
    order: SortOrderSchema,
});
export type PostSortPreference = v.InferOutput<typeof PostSortPreferenceSchema>;
export type MediaSortPreference = v.InferOutput<typeof MediaSortPreferenceSchema>;

const firstQueryValue = (val: unknown): string | undefined => {
    if (typeof val === "string") return val;
    if (Array.isArray(val)) return val.find((item): item is string => typeof item === "string");
    return undefined;
};

const queryKeyword = v.optional(
    v.fallback(
        v.pipe(
            v.unknown(),
            v.transform((val) => firstQueryValue(val) ?? ""),
            v.string(),
        ),
        "",
    ),
    "",
);

const queryPage = v.optional(
    v.fallback(
        v.pipe(
            v.unknown(),
            v.transform((val) => {
                const s = firstQueryValue(val);
                return s === undefined || s === "" ? NaN : Number(s);
            }),
            v.number(),
            v.integer(),
            v.minValue(1),
        ),
        1,
    ),
    1,
);

const queryCount = v.optional(
    v.fallback(
        v.pipe(
            v.unknown(),
            v.transform((val) => {
                const s = firstQueryValue(val);
                return s === undefined || s === "" ? NaN : Number(s);
            }),
            v.number(),
            v.integer(),
            v.minValue(10),
            v.maxValue(100),
        ),
        20,
    ),
    20,
);

const queryIdList = v.optional(
    v.fallback(
        v.pipe(
            v.unknown(),
            v.transform((val) => {
                const s = firstQueryValue(val);
                return s
                    ? s
                          .split(",")
                          .map((item) => item.trim())
                          .filter(Boolean)
                    : [];
            }),
            v.array(v.string()),
        ),
        [] as string[],
    ),
    [] as string[],
);

const queryOptional = <TOutput>(schema: v.BaseSchema<unknown, TOutput, v.BaseIssue<unknown>>) =>
    v.optional(
        v.fallback(
            v.pipe(
                v.unknown(),
                v.transform((val) => {
                    const s = firstQueryValue(val);
                    return s === "" ? undefined : s;
                }),
                v.optional(schema),
            ),
            undefined,
        ),
    );

const queryWithDefault = <TOutput>(schema: v.BaseSchema<unknown, TOutput, v.BaseIssue<unknown>>, defaultValue: TOutput) =>
    v.optional(
        v.fallback(
            v.pipe(
                v.unknown(),
                v.transform((val) => firstQueryValue(val)),
                schema,
            ),
            defaultValue,
        ),
        defaultValue,
    );

export const PostListQuerySchema = v.object({
    keyword: queryKeyword,
    source: queryOptional(PlatformSchema),
    page: queryPage,
    count: queryCount,
    sort_by: queryOptional(PostSortBySchema),
    sort_order: queryOptional(SortOrderSchema),
    author_ids: queryIdList,
    tag_ids: queryIdList,
    media_type: queryOptional(MediaTypeSchema),
    sync_status: queryOptional(SyncStatusSchema),
    min_rating: queryOptional(MinRatingSchema),
});

export type PostListQuery = v.InferOutput<typeof PostListQuerySchema>;

export const MediaListQuerySchema = v.object({
    keyword: queryKeyword,
    source: queryOptional(PlatformSchema),
    sort_by: queryOptional(MediaSortBySchema),
    sort_order: queryOptional(SortOrderSchema),
    type: queryOptional(MediaTypeSchema),
    sync_status: queryOptional(SyncStatusSchema),
    display_mode: queryWithDefault(MediaDisplayModeSchema, "flat"),
    page: queryPage,
    count: queryCount,
    ai_coverage: queryOptional(AiCoverageFilterSchema),
    min_rating: queryOptional(MinRatingSchema),
});

export type MediaListQuery = v.InferOutput<typeof MediaListQuerySchema>;

export const TrashListQuerySchema = v.object({
    tab: queryWithDefault(TrashTypeSchema, "all"),
    keyword: queryKeyword,
    page: queryPage,
    count: queryCount,
});

export type TrashListQuery = v.InferOutput<typeof TrashListQuerySchema>;

/** Applies a patch to `route.query` in one navigation, pushing only when at least one parameter changes. */
export function updateRouteQuery(router: Pick<Router, "push">, currentQuery: LocationQuery, patch: Record<string, string | undefined>) {
    const next: Record<string, LocationQueryValue | LocationQueryValue[]> = { ...currentQuery };
    let changed = false;

    for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || value === "") {
            if (key in next) {
                delete next[key];
                changed = true;
            }
        } else if (next[key] !== value) {
            next[key] = value;
            changed = true;
        }
    }

    if (changed) {
        return router.push({ query: next });
    }
}
