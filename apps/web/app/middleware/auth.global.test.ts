import { beforeEach, describe, expect, test } from "bun:test";

type MiddlewareFn = (to: any, from: any) => unknown;

let getSessionCalls = 0;
let getSessionResult: any = { data: { user: { id: "user-1" } }, error: null };
let cachedSessionData: any = null;
let hydrating = false;
let serverRendered = true;
let hasNuxtContext = true;
const stateStore = new Map<string, { value: unknown }>();

const requireNuxtContext = () => {
    if (!hasNuxtContext) {
        throw new Error("NUXT_E1001: A composable that requires access to the Nuxt instance was called outside of a Nuxt context");
    }
};

Object.assign(globalThis, {
    defineNuxtRouteMiddleware: (fn: MiddlewareFn) => fn,
    useNuxtApp: () => {
        requireNuxtContext();
        return {
            isHydrating: hydrating,
            payload: { serverRendered },
            runWithContext: <T>(fn: () => T): T => {
                const prev = hasNuxtContext;
                hasNuxtContext = true;
                try {
                    return fn();
                } finally {
                    hasNuxtContext = prev;
                }
            },
            $auth: {
                getSession: async () => {
                    getSessionCalls++;
                    await Promise.resolve();
                    // Simulate unctx dropping async context after await inside a standalone helper function.
                    hasNuxtContext = false;
                    if (getSessionResult instanceof Error) throw getSessionResult;
                    return getSessionResult;
                },
                $store: {
                    atoms: {
                        session: {
                            get: () => ({ data: cachedSessionData }),
                        },
                    },
                },
            },
        };
    },
    useForwardedHeaders: () => {
        requireNuxtContext();
        return { cookie: "session=abc" };
    },
    useState: (key: string, init: () => unknown) => {
        requireNuxtContext();
        if (!stateStore.has(key)) stateStore.set(key, { value: init() });
        return stateStore.get(key)!;
    },
    navigateTo: (target: unknown) => {
        requireNuxtContext();
        return { redirectedTo: target };
    },
    createError: (err: unknown) => Object.assign(new Error("nuxt error"), err),
});

const { runAuthMiddleware } = await import("./auth.global");

const route = (path: string, query: Record<string, unknown> = {}, matched: unknown[] = [{}]) => ({
    path,
    fullPath: Object.keys(query).length > 0 ? `${path}?${new URLSearchParams(query as Record<string, string>).toString()}` : path,
    query,
    matched,
});

beforeEach(() => {
    getSessionCalls = 0;
    getSessionResult = { data: { user: { id: "user-1" } }, error: null };
    cachedSessionData = null;
    hydrating = false;
    serverRendered = true;
    hasNuxtContext = true;
    stateStore.clear();
});

describe("auth.global middleware", () => {
    test("skips getSession on query-only navigation such as paginating /posts 5 times", async () => {
        cachedSessionData = { user: { id: "user-1" } };

        for (let page = 2; page <= 6; page++) {
            const res = await runAuthMiddleware(route("/posts", { page: String(page) }), route("/posts", { page: String(page - 1) }), {
                isClient: true,
                isServer: false,
            });
            expect(res).toBeUndefined();
        }

        expect(getSessionCalls).toBe(0);
    });

    test("skips getSession on query-only navigation even before useSession finishes loading", async () => {
        cachedSessionData = null;
        getSessionResult = { data: null, error: { status: 503 } };

        const res = await runAuthMiddleware(route("/posts", { page: "2" }), route("/posts", { page: "1" }), {
            isClient: true,
            isServer: false,
        });

        expect(res).toBeUndefined();
        expect(getSessionCalls).toBe(0);
    });

    test("uses better-auth cached session across different routes without calling getSession", async () => {
        cachedSessionData = { user: { id: "user-1" } };

        const toTags = await runAuthMiddleware(route("/tags"), route("/posts"), { isClient: true, isServer: false });
        const toLogin = await runAuthMiddleware(route("/login", { redirect: "/drafts" }), route("/tags"), {
            isClient: true,
            isServer: false,
        });

        expect(toTags).toBeUndefined();
        expect(toLogin as unknown).toEqual({ redirectedTo: "/drafts" });
        expect(getSessionCalls).toBe(0);
    });

    test("skips duplicate getSession during initial SSR hydration on client", async () => {
        hydrating = true;
        serverRendered = true;

        const res = await runAuthMiddleware(route("/posts"), route("/", {}, []), { isClient: true, isServer: false });

        expect(res).toBeUndefined();
        expect(getSessionCalls).toBe(0);
    });

    test("still checks session on initial '/' load on server when from is START_LOCATION", async () => {
        getSessionResult = { data: null, error: null };

        const res = await runAuthMiddleware(route("/"), route("/", {}, []), { isClient: false, isServer: true });

        expect(res as unknown).toEqual({ redirectedTo: "/login" });
        expect(getSessionCalls).toBe(1);
    });

    test("stores SSR session for client hydration when authenticated on server", async () => {
        const res = await runAuthMiddleware(route("/posts"), route("/", {}, []), { isClient: false, isServer: true });

        expect(res).toBeUndefined();
        expect(getSessionCalls).toBe(1);
        expect(stateStore.get("auth:ssr-session")?.value).toEqual({ user: { id: "user-1" } });
    });

    test("falls back to getSession when cached session is empty on client cross-route navigation (e.g. right after login)", async () => {
        cachedSessionData = null;
        getSessionResult = { data: { user: { id: "user-1" } }, error: null };

        const res = await runAuthMiddleware(route("/posts"), route("/login"), { isClient: true, isServer: false });

        expect(res).toBeUndefined();
        expect(getSessionCalls).toBe(1);
    });

    test("throws 503 on server when API is unreachable for a protected route", async () => {
        getSessionResult = { data: null, error: { status: 503 } };

        await expect(runAuthMiddleware(route("/posts"), route("/", {}, []), { isClient: false, isServer: true })).rejects.toMatchObject({
            status: 503,
            fatal: true,
        });
    });

    test("redirects authenticated user away from auth-only route on server after await", async () => {
        const res = await runAuthMiddleware(route("/login", { redirect: "/posts" }), route("/", {}, []), {
            isClient: false,
            isServer: true,
        });

        expect(res as unknown).toEqual({ redirectedTo: "/posts" });
        expect(stateStore.get("auth:ssr-session")?.value).toEqual({ user: { id: "user-1" } });
    });
});
