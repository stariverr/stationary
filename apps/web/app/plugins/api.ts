import { signOutAndReset } from "@/composables/account";

export default defineNuxtPlugin((nuxtApp) => {
    const config = useRuntimeConfig();
    const apiBaseUrl = import.meta.server ? (config.apiBaseUrl as string) : (config.public.apiBaseUrl as string);

    // Read while the plugin runs in the request's Nuxt context: requests made later, such as from
    // query functions, run outside it.
    const forwardedHeaders = import.meta.server ? useForwardedHeaders() : {};

    const api = $fetch.create({
        // Our own routes; auth (`/auth`) and the public API (`/v1`) sit beside them under the same base.
        baseURL: `${apiBaseUrl.replace(/\/+$/, "")}/internal`,
        credentials: "include",
        onRequest({ options }) {
            for (const [name, value] of Object.entries(forwardedHeaders)) {
                options.headers.set(name, value);
            }
        },
        async onResponseError({ response }) {
            if (response.status !== 401 || import.meta.server) return;
            await signOutAndReset(nuxtApp);
        },
    });

    return {
        provide: {
            api,
        },
    };
});
