import { signOutAndReset } from "@/composables/account";

export default defineNuxtPlugin((nuxtApp) => {
    const config = useRuntimeConfig();
    const apiBaseUrl = import.meta.server ? (config.apiBaseUrl as string) : (config.public.apiBaseUrl as string);

    // Read while the plugin runs in the request's Nuxt context: requests made later, such as from
    // query functions, run outside it.
    const requestCookie = import.meta.server ? useRequestHeaders(["cookie"]).cookie : undefined;

    const api = $fetch.create({
        baseURL: apiBaseUrl.replace(/\/+$/, ""),
        credentials: "include",
        onRequest({ options }) {
            if (requestCookie) {
                options.headers.set("cookie", requestCookie);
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
