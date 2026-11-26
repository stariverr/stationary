import { onServerPrefetch, type Ref } from "vue";

interface PrefetchableQuery {
    isEnabled: Ref<boolean>;
    suspense: () => Promise<unknown>;
}

/**
 * Awaits the queries while the server renders, so their data ships in the payload and the browser
 * hydrates it without refetching. A disabled query is skipped: its `suspense()` would wait for it to be enabled.
 */
export function useServerPrefetch(...queries: PrefetchableQuery[]) {
    onServerPrefetch(() => Promise.all(queries.filter((query) => query.isEnabled.value).map((query) => query.suspense())));
}
