import { Hono } from "hono";
import { auth, isSocialProviderConfigured } from "@/lib/auth/index";

const authRouter = new Hono();

/**
 * 1. Mobile Social Auth Callback (GET /api/auth/mobile-callback)
 *
 * This endpoint acts as the bridge between standard Web OAuth and the Flutter client.
 *
 * Flow:
 * - The social provider (e.g. GitHub/Google) redirects back to the server.
 * - better-auth completes login and sets the session cookie in the browser/webview.
 * - better-auth then redirects to this callback.
 * - This endpoint retrieves the authenticated session, extracts the bearer token,
 *   and redirects the user using the custom scheme `stationary://auth?token=<TOKEN>`.
 * - The Flutter client intercepts this URI scheme to retrieve and store the session token.
 */
authRouter.get("/mobile-callback", async (c) => {
    const session = await auth.api.getSession({
        headers: c.req.raw.headers,
    });
    if (!session) {
        return c.text("Authentication failed. No session found.", 401);
    }
    const token = session.session.token;
    console.log(`[Mobile Callback] Success, redirecting with token to app...`);
    return c.redirect(`stationary://auth?token=${encodeURIComponent(token)}`);
});

/**
 * 2. Initiate Social Login for Mobile (GET /api/auth/login/social/:provider)
 *
 * better-auth's sign-in endpoint (/api/auth/sign-in/social) is a POST, but a system browser opened from
 * the app can only follow a link. This route starts the sign-in on the server, forwards the OAuth state
 * cookie, and redirects to the provider. The flow always ends at the mobile callback above.
 * Only providers whose credentials are configured are accepted.
 */
const MOBILE_CALLBACK_URL = "/api/auth/mobile-callback";

authRouter.get("/login/social/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (!isSocialProviderConfigured(provider)) {
        return c.text("Unsupported provider", 400);
    }

    const { headers, response } = await auth.api.signInSocial({
        body: { provider, callbackURL: MOBILE_CALLBACK_URL, disableRedirect: true },
        headers: c.req.raw.headers,
        returnHeaders: true,
    });
    if (!response.url) {
        return c.text("Authentication server returned no redirect URL", 502);
    }

    for (const cookie of headers.getSetCookie()) {
        c.header("Set-Cookie", cookie, { append: true });
    }
    return c.redirect(response.url, 302);
});

/**
 * 3. better-auth Catch-All Handler (ALL /api/auth/*)
 *
 * Passes all other requests (such as /api/auth/sign-in/email, /api/auth/session, etc.)
 * directly to the better-auth library handler.
 *
 * Note: Hono matches routes sequentially. This catch-all must remain last so the custom
 * GET routes above are matched and processed first.
 */
authRouter.all("/*", (c) => auth.handler(c.req.raw));

export default authRouter;
