import type { AuthSession } from "@/plugins/auth";
import { authRedirectTarget, navigateToAuthRedirect } from "@/utils/auth-redirect";

const publicRoutes = ["/login", "/register", "/verify-email", "/forgot-password", "/terms", "/privacy"];
const authOnlyRoutes = ["/login", "/register", "/verify-email", "/forgot-password"];

// Remember the page the user asked for, so signing in lands back on it.
const loginRoute = (fullPath: string) => (fullPath === "/" ? "/login" : { path: "/login", query: { redirect: fullPath } });

interface CachedSessionAtom {
    data: AuthSession | null;
}

export interface AuthRouteTo {
    path: string;
    fullPath: string;
    query: Record<string, unknown>;
}

export interface AuthRouteFrom {
    path: string;
    matched: readonly unknown[];
}

export const runAuthMiddleware = async (
    to: AuthRouteTo,
    from: AuthRouteFrom,
    env: { isServer?: boolean; isClient?: boolean } = { isServer: import.meta.server, isClient: import.meta.client },
) => {
    const nuxtApp = useNuxtApp();
    const { $auth } = nuxtApp;

    if (env.isClient) {
        // SSR already validated the initial route; account.client.ts mounts useSession() for live tab sync.
        if (nuxtApp.isHydrating && nuxtApp.payload.serverRendered) {
            return;
        }
        // Query/hash-only navigation on the same path (pagination, filters, search) keeps the current session.
        if (from.matched.length > 0 && to.path === from.path) {
            return;
        }

        const cachedSession = $auth.$store?.atoms?.session?.get() as CachedSessionAtom | undefined;
        if (cachedSession?.data?.user) {
            if (authOnlyRoutes.includes(to.path)) {
                return navigateToAuthRedirect(authRedirectTarget(to.query.redirect));
            }
            return;
        }

        if (publicRoutes.includes(to.path) && !authOnlyRoutes.includes(to.path)) {
            return;
        }
    }

    // Grab Nuxt-context composables before the async session check, since unctx drops context after await in a helper.
    const headers = env.isServer ? useForwardedHeaders() : undefined;
    const ssrSession = env.isServer ? useState<AuthSession | null>("auth:ssr-session", () => null) : null;
    const result = await $auth.getSession({ fetchOptions: { headers } }).catch((cause: unknown) => {
        console.error("Session check failed:", cause);
        return null;
    });

    // No response or a server error means the API is unreachable, not that the user is signed out:
    // show that, instead of a sign-in form that cannot work either.
    const status = result?.error?.status ?? 0;
    if (!result || (result.error && !(status >= 400 && status < 500))) {
        if (publicRoutes.includes(to.path)) return;
        throw createError({ status: 503, statusText: "Service Unavailable", fatal: true });
    }

    if (ssrSession) {
        ssrSession.value = result.data ?? null;
    }

    const isAuthed = !!result.data?.user;

    if (!isAuthed) {
        if (publicRoutes.includes(to.path)) {
            return;
        }
        return nuxtApp.runWithContext(() => navigateTo(loginRoute(to.fullPath)));
    }

    if (authOnlyRoutes.includes(to.path)) {
        return nuxtApp.runWithContext(() => navigateToAuthRedirect(authRedirectTarget(to.query.redirect)));
    }
};

export default defineNuxtRouteMiddleware((to, from) => runAuthMiddleware(to, from));
