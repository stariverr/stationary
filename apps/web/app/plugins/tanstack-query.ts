import type { DehydratedState, VueQueryPluginOptions } from "@tanstack/vue-query";
import { VueQueryPlugin, QueryClient, hydrate, dehydrate, defaultShouldDehydrateQuery } from "@tanstack/vue-query";
import { apiErrorStatus } from "@/composables/useApi";

// The payload cannot carry Error instances, and their messages name internal API addresses.
const SERVER_ERROR = { name: "Error", message: "The request failed while the server rendered the page." };

const sanitizeServerError = (error: unknown) => {
    const statusCode = apiErrorStatus(error);
    return statusCode !== undefined ? { ...SERVER_ERROR, statusCode } : SERVER_ERROR;
};

export default defineNuxtPlugin((nuxt) => {
    const vueQueryState = useState<DehydratedState | null>("vue-query");

    // A staleTime above zero keeps the client from refetching what the server just rendered. A failed
    // query is not retried on mount either: the browser first renders the same error the server did,
    // and every error state offers its own retry.
    const queryClient = new QueryClient({
        defaultOptions: { queries: { staleTime: 5000, retryOnMount: false } },
    });
    const options: VueQueryPluginOptions = { queryClient };

    nuxt.vueApp.use(VueQueryPlugin, options);

    // Queries a component awaits with `onServerPrefetch(suspense)` are sent to the browser in the payload.
    // Failed ones are sent too, so the browser hydrates the error state the server rendered.
    if (import.meta.server) {
        nuxt.hooks.hook("app:rendered", () => {
            const state = dehydrate(queryClient, {
                shouldDehydrateQuery: (query) => defaultShouldDehydrateQuery(query) || query.state.status === "error",
            });
            for (const query of state.queries) {
                if (query.state.error) query.state.error = sanitizeServerError(query.state.error);
                if (query.state.fetchFailureReason) query.state.fetchFailureReason = sanitizeServerError(query.state.fetchFailureReason);
            }
            vueQueryState.value = state;
        });
    }

    if (import.meta.client) {
        nuxt.hooks.hook("app:created", () => {
            if (vueQueryState.value) {
                hydrate(queryClient, vueQueryState.value);
            }
        });
    }

    return {
        provide: {
            queryClient,
        },
    };
});
