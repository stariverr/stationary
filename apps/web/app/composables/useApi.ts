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

/** The HTTP status of a failed `$api` call, if the server answered. */
export const apiErrorStatus = (error: unknown): number | undefined => {
    const e = error as { statusCode?: unknown; status?: unknown; response?: { status?: unknown } } | null;
    const status = e?.statusCode ?? e?.status ?? e?.response?.status;
    return typeof status === "number" ? status : undefined;
};

/**
 * User-facing description for a failed API call: returns the server's message only for 4xx responses
 * (validation / conflict), otherwise returns the translated `fallback` recovery hint.
 */
export const apiErrorMessage = (error: unknown, fallback: string): string => {
    const status = apiErrorStatus(error);
    if (status !== undefined && status >= 400 && status < 500) {
        const e = error as { data?: { message?: unknown }; response?: { _data?: { message?: unknown } } } | null;
        const message = e?.data?.message ?? e?.response?._data?.message;
        if (typeof message === "string" && message) return message;
    }
    return fallback;
};
