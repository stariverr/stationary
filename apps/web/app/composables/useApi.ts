import type { AnyServerRouteMethod, TypedFetchOptions } from "#app";

type ApiFetchOptions = TypedFetchOptions<string, AnyServerRouteMethod>;

/**
 * The API client of the current app. Call it during setup and keep the result: query functions run
 * on the server outside the Nuxt context (async context is off), where `useNuxtApp()` is unavailable.
 */
export const useApiClient = () => {
    const { $api } = useNuxtApp();
    return <T>(request: string, opts?: ApiFetchOptions) => $api<T, string, AnyServerRouteMethod>(request, opts);
};

export const useApi = <T>(request: string, opts?: ApiFetchOptions) => {
    return useNuxtApp().$api<T, string, AnyServerRouteMethod>(request, opts);
};

/** The message the API sent with a failed request (e.g. why a draft does not fit its media type), else the error's own. */
export const apiErrorMessage = (error: unknown): string => {
    const message = (error as { data?: { message?: unknown } } | null)?.data?.message;
    if (typeof message === "string" && message) return message;
    return error instanceof Error ? error.message : String(error);
};
