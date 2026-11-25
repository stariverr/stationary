import { Hono } from "hono";
import { csrf } from "hono/csrf";
import * as v from "valibot";
import { auth, configuredSocialProviders, isSocialProviderConfigured } from "@/lib/auth/index";
import { mobileConfirmPage } from "@/lib/auth/mobile-confirm-page";
import { CodeChallengeSchema, CodeVerifierSchema, issueMobileAuthCode, redeemMobileAuthCode } from "@/lib/auth/mobile-pkce";
import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";
import { validate } from "@/lib/validation/validator";

const authRouter = new Hono();

/**
 * Mobile social sign-in, a PKCE code exchange (RFC 7636) over the `stationary://` scheme:
 * 1. The app opens `GET /login/social/:provider?code_challenge=…` in the system browser.
 * 2. Once the browser is signed in, `GET /mobile-callback` asks the user to confirm; the confirmation posts to
 *    `POST /mobile-callback`, which redirects to `stationary://auth?code=…`.
 * 3. The app posts the code and its code verifier to `POST /mobile-token` and receives the session token.
 * Another app that registers the scheme can catch the code but cannot redeem it without the verifier, and it
 * cannot have a signed-in browser issue a code for its own challenge without the user's click.
 */

/**
 * 1. Initiate Social Login for Mobile (GET /api/auth/login/social/:provider)
 *
 * better-auth's sign-in endpoint (/api/auth/sign-in/social) is a POST, but a system browser opened from
 * the app can only follow a link. This route starts the sign-in on the server, forwards the OAuth state
 * cookie, and redirects to the provider. The flow always ends at the mobile callback, which receives the
 * code challenge. A browser that is already signed in goes straight to the callback and reuses its session,
 * unless `switch_account=1` asks for a sign-in with the provider anyway.
 * Only providers whose credentials are configured are accepted.
 */
authRouter.get("/login/social/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (!isSocialProviderConfigured(provider)) {
        return c.text("Unsupported provider", 400);
    }
    const challenge = v.safeParse(CodeChallengeSchema, c.req.query("code_challenge"));
    if (!challenge.success) {
        return c.text("Invalid code_challenge", 400);
    }

    const callbackURL = `/api/auth/mobile-callback?code_challenge=${challenge.output}`;
    if (c.req.query("switch_account") !== "1" && (await auth.api.getSession({ headers: c.req.raw.headers }))) {
        return c.redirect(callbackURL, 302);
    }
    const { headers, response } = await auth.api.signInSocial({
        body: { provider, callbackURL, disableRedirect: true },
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
 * 2. Mobile Social Auth Callback (GET and POST /api/auth/mobile-callback)
 *
 * better-auth redirects here once the provider sign-in has set the session cookie in the browser, and a
 * browser that was already signed in arrives here directly. The GET shows who is signed in and asks for
 * confirmation; the confirmation posts back from the same origin, and only then is the session token stored
 * behind a one-time code bound to the code challenge. Only the code travels to the app.
 */
authRouter.get("/mobile-callback", async (c) => {
    const challenge = v.safeParse(CodeChallengeSchema, c.req.query("code_challenge"));
    if (!challenge.success) {
        return c.text("Invalid code_challenge", 400);
    }
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
        return c.text("Authentication failed. No session found.", 401);
    }
    c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    c.header("Cache-Control", "no-store");
    return c.html(mobileConfirmPage(session.user.email, challenge.output, configuredSocialProviders));
});

authRouter.post(
    "/mobile-callback",
    csrf(),
    validate("form", v.object({ code_challenge: CodeChallengeSchema })),
    async (c) => {
        const session = await auth.api.getSession({ headers: c.req.raw.headers });
        if (!session) {
            return c.text("Authentication failed. No session found.", 401);
        }
        const code = await issueMobileAuthCode(session.session.token, c.req.valid("form").code_challenge);
        return c.redirect(`stationary://auth?code=${code}`, 303);
    },
);

/**
 * 3. Mobile Token Exchange (POST /api/auth/mobile-token)
 *
 * Redeems a one-time code for the session token. The code is spent on the first attempt, whether or
 * not the verifier matches.
 */
const MobileTokenBodySchema = v.object({
    code: v.pipe(v.string(), v.nonEmpty(), v.maxLength(128)),
    code_verifier: CodeVerifierSchema,
});

authRouter.post("/mobile-token", validate("json", MobileTokenBodySchema), async (c) => {
    const { code, code_verifier } = c.req.valid("json");
    const token = await redeemMobileAuthCode(code, code_verifier);
    if (!token) {
        return c.json(error(Code.INVALID_PARAMETER, "Invalid or expired code"), 400);
    }
    return c.json(success(Code.SUCCESS, { token }));
});

/**
 * 4. better-auth Catch-All Handler (ALL /api/auth/*)
 *
 * Passes all other requests (such as /api/auth/sign-in/email, /api/auth/session, etc.)
 * directly to the better-auth library handler.
 *
 * Note: Hono matches routes sequentially. This catch-all must remain last so the custom
 * routes above are matched and processed first.
 */
authRouter.all("/*", (c) => auth.handler(c.req.raw));

export default authRouter;
