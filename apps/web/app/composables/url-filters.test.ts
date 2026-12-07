import { describe, expect, test } from "bun:test";
import { effectScope, nextTick, reactive, ref } from "vue";
import type { LocationQuery } from "vue-router";
import type { MediaSortPreference, PostSortPreference } from "@/utils/filter-schemas";
import { useDebouncedSearch } from "./useDebouncedSearch";
import { useMediaFilters } from "./useMediaFilters";
import { usePostFilters } from "./usePostFilters";
import { useTrashFilters } from "./useTrashFilters";

function createMockRouter(initialPath = "/posts", initialQuery: LocationQuery = {}) {
    const history: Array<{ path: string; query: LocationQuery }> = [{ path: initialPath, query: { ...initialQuery } }];
    const route = reactive<{ path: string; query: LocationQuery }>({
        path: initialPath,
        query: { ...initialQuery },
    });

    const router = {
        push: async (to: { path?: string; query?: LocationQuery }) => {
            const nextPath = to.path ?? route.path;
            const nextQuery = { ...to.query };
            route.path = nextPath;
            route.query = nextQuery;
            history.push({ path: nextPath, query: nextQuery });
        },
        navigate: (path: string, query: LocationQuery) => {
            route.path = path;
            route.query = { ...query };
            history.push({ path, query: { ...query } });
        },
    };

    return { route, router, history };
}

describe("URL query filter composables", () => {
    test("keeps /media?keyword=bar&page=3 unchanged after filtering /posts and switching routes", async () => {
        const { route, router, history } = createMockRouter("/posts");

        const postsScope = effectScope();
        const postDetailScope = effectScope();

        const postFilters = postsScope.run(() => usePostFilters({ route, router }))!;
        const postSearch = postsScope.run(() => useDebouncedSearch(postFilters.keyword, 50))!;
        // PostDetail stays mounted across routes in the default layout and also reads usePostFilters.
        postDetailScope.run(() => usePostFilters({ route, router }));

        postFilters.source.value = "XHS" as typeof postFilters.source.value;
        postSearch.input.value = "foo";
        await nextTick();

        // User leaves /posts for /media?keyword=bar&page=3 before debounce settles.
        postsScope.stop();
        router.navigate("/media", { keyword: "bar", page: "3" });

        const mediaScope = effectScope();
        const mediaFilters = mediaScope.run(() => useMediaFilters({ route, router }))!;
        const mediaSearch = mediaScope.run(() => useDebouncedSearch(mediaFilters.keyword, 50))!;

        const pushesAtArrival = history.length;
        await new Promise((resolve) => setTimeout(resolve, 120));

        expect(history.length).toBe(pushesAtArrival);
        expect(route.path).toBe("/media");
        expect(route.query).toEqual({ keyword: "bar", page: "3" });
        expect(mediaFilters.keyword.value).toBe("bar");
        expect(mediaFilters.page.value).toBe(3);
        expect(mediaSearch.input.value).toBe("bar");

        mediaScope.stop();
        postDetailScope.stop();
    });

    test("restores filters on browser back/forward without resetting page", async () => {
        const { route, router, history } = createMockRouter("/posts");
        const scope = effectScope();
        const filters = scope.run(() => usePostFilters({ route, router }))!;
        const search = scope.run(() => useDebouncedSearch(filters.keyword, 30))!;

        search.input.value = "cats";
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(route.query).toEqual({ keyword: "cats" });

        filters.page.value = 3;
        await nextTick();
        expect(route.query).toEqual({ keyword: "cats", page: "3" });

        const pushesBeforeHistoryNav = history.length;

        // Simulate browser Back to initial empty query, then Forward to ?keyword=cats&page=3.
        route.query = {};
        await nextTick();
        expect(filters.keyword.value).toBe("");
        expect(filters.page.value).toBe(1);
        expect(search.input.value).toBe("");

        route.query = { keyword: "cats", page: "3" };
        await nextTick();
        await new Promise((resolve) => setTimeout(resolve, 60));

        expect(filters.keyword.value).toBe("cats");
        expect(filters.page.value).toBe(3);
        expect(search.input.value).toBe("cats");
        expect(history.length).toBe(pushesBeforeHistoryNav);

        scope.stop();
    });

    test("falls back to valid defaults when URL query params are invalid and drops legacy params", () => {
        const { route, router } = createMockRouter("/posts", {
            page: "abc",
            count: "999",
            sort_by: "bogus",
            sort_order: "sideways",
            source: "NOT_A_PLATFORM",
            author_id: "legacy-author",
            is_ai: "true",
        });

        const postScope = effectScope();
        const posts = postScope.run(() => usePostFilters({ route, router }))!;
        expect(posts.page.value).toBe(1);
        expect(posts.count.value).toBe(20);
        expect(posts.sortBy.value).toBe("import_time");
        expect(posts.sortOrder.value).toBe("desc");
        expect(posts.source.value).toBeUndefined();
        expect(posts.authorIds.value).toEqual([]);
        postScope.stop();

        const mediaScope = effectScope();
        const mediaRoute = createMockRouter("/media", { display_mode: "invalid", ai_coverage: "wrong" });
        const media = mediaScope.run(() => useMediaFilters(mediaRoute))!;
        expect(media.displayMode.value).toBe("flat");
        expect(media.aiCoverage.value).toBeUndefined();
        mediaScope.stop();

        const trashScope = effectScope();
        const trashRoute = createMockRouter("/trash", { tab: "invalid", page: "-4" });
        const trash = trashScope.run(() => useTrashFilters(trashRoute))!;
        expect(trash.activeTab.value).toBe("all");
        expect(trash.page.value).toBe(1);
        trashScope.stop();
    });

    test("persists sort_by=rating across reloads without query params and keeps it on filter reset", async () => {
        const postSortPref = ref<PostSortPreference | null>(null);
        const postRouterMock = createMockRouter("/posts", { source: "XHS" });
        const postScope = effectScope();
        const postFilters = postScope.run(() => usePostFilters({ ...postRouterMock, sortPreference: postSortPref }))!;

        postFilters.setSort("rating", "desc");
        await nextTick();
        expect(postRouterMock.route.query).toEqual({ source: "XHS", sort_by: "rating" });
        expect(postSortPref.value).toEqual({ by: "rating", order: "desc" });

        // Clearing filters leaves the user's preferred sort intact.
        postFilters.reset();
        await nextTick();
        expect(postRouterMock.route.query).toEqual({ sort_by: "rating" });
        postScope.stop();

        // Re-opening /posts with an empty URL query still restores rating sort from the cookie preference.
        const reloadedPostRoute = createMockRouter("/posts");
        const reloadedPostScope = effectScope();
        const reloadedPosts = reloadedPostScope.run(() => usePostFilters({ ...reloadedPostRoute, sortPreference: postSortPref }))!;
        expect(reloadedPosts.sortBy.value).toBe("rating");
        expect(reloadedPosts.sortOrder.value).toBe("desc");
        reloadedPostScope.stop();

        const mediaSortPref = ref<MediaSortPreference | null>(null);
        const mediaRouterMock = createMockRouter("/");
        const mediaScope = effectScope();
        const mediaFilters = mediaScope.run(() => useMediaFilters({ ...mediaRouterMock, sortPreference: mediaSortPref }))!;
        mediaFilters.setSort("rating", "desc");
        await nextTick();
        expect(mediaRouterMock.route.query).toEqual({ sort_by: "rating" });
        expect(mediaSortPref.value).toEqual({ by: "rating", order: "desc" });
        mediaScope.stop();

        const reloadedMediaRoute = createMockRouter("/");
        const reloadedMediaScope = effectScope();
        const reloadedMedia = reloadedMediaScope.run(() => useMediaFilters({ ...reloadedMediaRoute, sortPreference: mediaSortPref }))!;
        expect(reloadedMedia.sortBy.value).toBe("rating");
        expect(reloadedMedia.sortOrder.value).toBe("desc");
        reloadedMediaScope.stop();
    });

    test("contains no watch(() => route.query across apps/web/app", async () => {
        const glob = new Bun.Glob("app/**/*.{ts,vue}");
        const matches: string[] = [];
        for await (const file of glob.scan(".")) {
            if (file.endsWith(".test.ts")) continue;
            const text = await Bun.file(file).text();
            if (/watch\(\s*\(\)\s*=>\s*route\.query/.test(text)) {
                matches.push(file);
            }
        }
        expect(matches).toEqual([]);
    });
});
