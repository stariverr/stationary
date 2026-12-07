import { defineStore } from "pinia";
import type { MediaSortPreference, PostSortPreference } from "@/utils/filter-schemas";

const SORT_COOKIE_OPTIONS = {
    default: () => null,
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax" as const,
};

/** Persists the caller's post and media sort preferences in cookies so SSR and client reloads stay aligned. */
export const useSortStore = defineStore("sort", () => {
    const postSort = useCookie<PostSortPreference | null>("stationary-post-sort", SORT_COOKIE_OPTIONS);
    const mediaSort = useCookie<MediaSortPreference | null>("stationary-media-sort", SORT_COOKIE_OPTIONS);

    return { postSort, mediaSort };
});
