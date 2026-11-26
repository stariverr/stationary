import type { DehydratedState, VueQueryPluginOptions } from "@tanstack/vue-query";
import { VueQueryPlugin, QueryClient, hydrate, dehydrate } from "@tanstack/vue-query";

export default defineNuxtPlugin((nuxt) => {
    const vueQueryState = useState<DehydratedState | null>("vue-query");

    // A staleTime above zero keeps the client from refetching what the server just rendered.
    const queryClient = new QueryClient({
        defaultOptions: { queries: { staleTime: 5000 } },
    });
    const options: VueQueryPluginOptions = { queryClient };

    nuxt.vueApp.use(VueQueryPlugin, options);

    // Queries a component awaits with `onServerPrefetch(suspense)` are sent to the browser in the payload.
    if (import.meta.server) {
        nuxt.hooks.hook("app:rendered", () => {
            vueQueryState.value = dehydrate(queryClient);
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
