const publicRoutes = ["/login", "/register", "/verify-email", "/forgot-password", "/terms", "/privacy"];
const authOnlyRoutes = ["/login", "/register", "/verify-email", "/forgot-password"];

// Remember the page the user asked for, so signing in lands back on it.
const loginRoute = (fullPath: string) => (fullPath === "/" ? "/login" : { path: "/login", query: { redirect: fullPath } });

export default defineNuxtRouteMiddleware(async (to) => {
    const { $auth } = useNuxtApp();

    const headers = import.meta.server ? (useRequestHeaders(["cookie"]) as HeadersInit) : undefined;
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

    const isAuthed = !!result.data?.user;

    if (!isAuthed) {
        if (publicRoutes.includes(to.path)) {
            return;
        }
        return navigateTo(loginRoute(to.fullPath));
    }

    if (authOnlyRoutes.includes(to.path)) {
        return navigateTo(authRedirectTarget(to.query.redirect));
    }
});
