import type { AnyServerRouteMethod, TypedFetchOptions } from "#app";
import * as v from "valibot";
import type { ApiResponse } from "@/types/api";

type BaseFetchOptions = TypedFetchOptions<string, AnyServerRouteMethod>;
type SchemaFetchOptions<TSchema extends v.GenericSchema> = BaseFetchOptions & { schema: TSchema };

export interface ApiClient {
    <TSchema extends v.GenericSchema>(request: string, opts: SchemaFetchOptions<TSchema>): Promise<v.InferOutput<TSchema>>;
    <T = unknown>(request: string, opts?: BaseFetchOptions): Promise<T>;
}

/** Error returned by an HTTP 200 `{ success: false }` API envelope; preserves whether the message came from the server. */
export class ApiResponseError extends Error {
    constructor(
        message: string,
        public readonly isServerMessage: boolean,
    ) {
        super(message);
        this.name = "ApiResponseError";
    }
}

export const ApiSuccessResponseSchema = v.object({
    success: v.boolean(),
    code: v.number(),
    message: v.string(),
    data: v.optional(v.unknown()),
});

export const apiResponseSchema = <TSchema extends v.GenericSchema>(dataSchema: TSchema) =>
    v.object({
        success: v.boolean(),
        code: v.number(),
        message: v.string(),
        data: v.nullish(dataSchema),
    });

function parseApiPayload<TSchema extends v.GenericSchema>(request: string, schema: TSchema, raw: unknown): v.InferOutput<TSchema> {
    const parsed = v.safeParse(schema, raw);
    if (!parsed.success) {
        const issue = parsed.issues[0];
        const path = v.getDotPath(issue);
        const detail = path ? `${path}: ${issue.message}` : issue.message;
        const err = new v.ValiError(parsed.issues);
        err.message = `Invalid response from ${request} (${detail})`;
        throw err;
    }
    return parsed.output;
}

/** Creates an API client bound to a `$api` fetcher, with optional runtime Valibot validation. */
export function createApiClient(fetcher: ReturnType<typeof useNuxtApp>["$api"]): ApiClient {
    async function requestApi<TSchema extends v.GenericSchema>(
        request: string,
        opts: SchemaFetchOptions<TSchema>,
    ): Promise<v.InferOutput<TSchema>>;
    async function requestApi<T = unknown>(request: string, opts?: BaseFetchOptions): Promise<T>;
    async function requestApi(request: string, opts?: BaseFetchOptions & { schema?: v.GenericSchema }): Promise<unknown> {
        if (!opts?.schema) {
            return fetcher<unknown, string, AnyServerRouteMethod, string>(request, opts);
        }
        const { schema, ...fetchOpts } = opts;
        const raw = await fetcher<unknown, string, AnyServerRouteMethod, string>(request, fetchOpts);
        return parseApiPayload(request, schema, raw);
    }
    return requestApi;
}

/**
 * The API client of the current app. Call it during setup and keep the result: query functions run
 * on the server outside the Nuxt context (async context is off), where `useNuxtApp()` is unavailable.
 */
export const useApiClient = (): ApiClient => {
    const { $api } = useNuxtApp();
    return createApiClient($api);
};

export function useApi<TSchema extends v.GenericSchema>(
    request: string,
    opts: SchemaFetchOptions<TSchema>,
): Promise<v.InferOutput<TSchema>>;
export function useApi<T = unknown>(request: string, opts?: BaseFetchOptions): Promise<T>;
export function useApi(request: string, opts?: BaseFetchOptions & { schema?: v.GenericSchema }): Promise<unknown> {
    const client = createApiClient(useNuxtApp().$api);
    return opts?.schema ? client(request, { ...opts, schema: opts.schema }) : client(request, opts);
}

/** Ensures a `{ success: true }` envelope and forwards any server-provided `message`. */
export function ensureSuccess<T extends { success: boolean; message?: string }>(res: T | undefined, fallback: string): T {
    if (!res?.success) {
        const serverMessage = typeof res?.message === "string" && res.message ? res.message : undefined;
        throw new ApiResponseError(serverMessage ?? fallback, Boolean(serverMessage));
    }
    return res;
}

/** Ensures a `{ success: true, data }` envelope with non-nullish `data`, forwarding any server `message`. */
export function ensureData<T>(
    res: { success: boolean; message?: string; data?: T | null } | ApiResponse<T> | undefined,
    fallback: string,
): NonNullable<T> {
    const ok = ensureSuccess(res, fallback);
    if (ok.data === null || ok.data === undefined) {
        const serverMessage = typeof ok.message === "string" && ok.message ? ok.message : undefined;
        throw new ApiResponseError(serverMessage ?? fallback, Boolean(serverMessage));
    }
    return ok.data;
}

const getNumberProp = (obj: object, key: string): number | undefined => {
    if (!(key in obj)) return undefined;
    const value = Reflect.get(obj, key);
    return typeof value === "number" ? value : undefined;
};

const getStringMessage = (obj: object | null): string | undefined => {
    if (!obj || !("message" in obj)) return undefined;
    const message = Reflect.get(obj, "message");
    return typeof message === "string" && message ? message : undefined;
};

const asObject = (value: unknown): object | null => (typeof value === "object" && value !== null ? value : null);

/** The HTTP status of a failed `$api` call, if the server answered. */
export const apiErrorStatus = (error: unknown): number | undefined => {
    const e = asObject(error);
    if (!e) return undefined;
    const direct = getNumberProp(e, "statusCode") ?? getNumberProp(e, "status");
    if (direct !== undefined) return direct;
    const response = "response" in e ? asObject(Reflect.get(e, "response")) : null;
    return response ? getNumberProp(response, "status") : undefined;
};

/**
 * User-facing description for a failed API call: returns the server's message for 4xx responses and
 * `ApiResponseError`s with a server message, schema validation details for `ValiError`s, and `fallback` otherwise.
 */
export const apiErrorMessage = (error: unknown, fallback: string): string => {
    if (error instanceof ApiResponseError && error.isServerMessage) {
        return error.message;
    }
    if (v.isValiError(error)) {
        return error.message;
    }
    const status = apiErrorStatus(error);
    if (status !== undefined && status >= 400 && status < 500) {
        const e = asObject(error);
        if (e) {
            const data = "data" in e ? asObject(Reflect.get(e, "data")) : null;
            const response = "response" in e ? asObject(Reflect.get(e, "response")) : null;
            const responseData = response && "_data" in response ? asObject(Reflect.get(response, "_data")) : null;
            const message = getStringMessage(data) ?? getStringMessage(responseData);
            if (message) return message;
        }
    }
    return fallback;
};
