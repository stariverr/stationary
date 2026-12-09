// Where to go after signing in: the in-app path the user originally asked for,
// carried in the login page's `redirect` query. Anything that is not a same-site
// path (e.g. "//evil.com" or "https://...") falls back to the home page.
export function authRedirectTarget(value: unknown): string {
    return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}

/** True when the post-login target is a server endpoint (such as `/api/auth/mobile-callback`) rather than a SPA page. */
export function isExternalAuthRedirect(target: string): boolean {
    return target.startsWith("/api/");
}

/** Navigates to the post-login target, forcing a real document navigation for backend API routes. */
export function navigateToAuthRedirect(target: string) {
    return isExternalAuthRedirect(target) ? navigateTo(target, { external: true }) : navigateTo(target);
}
