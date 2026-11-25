import { Hono } from "hono";
import * as v from "valibot";
import { auth, isSocialProviderConfigured } from "@/lib/auth/index";
import { CodeChallengeSchema, CodeVerifierSchema, issueMobileAuthCode, redeemMobileAuthCode } from "@/lib/auth/mobile-pkce";
import { Code } from "@/lib/code";
import { error, success } from "@/lib/response";
import { validate } from "@/lib/validation/validator";

const authRouter = new Hono();

/**
 * Mobile social sign-in, a PKCE code exchange (RFC 7636) over the `stationary://` scheme:
 * 1. The app opens `GET /login/social/:provider?code_challenge=…` in the system browser.
 * 2. After the provider and better-auth finish, `GET /mobile-callback` redirects to `stationary://auth?code=…`.
 * 3. The app posts the code and its code verifier to `POST /mobile-token` and receives the session token.
 * Another app that registers the scheme can catch the code but cannot redeem it without the verifier.
 */

/**
 * 1. Initiate Social Login for Mobile (GET /api/auth/login/social/:provider)
 *
 * better-auth's sign-in endpoint (/api/auth/sign-in/social) is a POST, but a system browser opened from
 * the app can only follow a link. This route starts the sign-in on the server, forwards the OAuth state
 * cookie, and redirects to the provider. The flow always ends at the mobile callback, which receives the
 * code challenge. Only providers whose credentials are configured are accepted.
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
 * 2. Mobile Social Auth Callback (GET /api/auth/mobile-callback)
 *
 * better-auth redirects here once the provider sign-in has set the session cookie in the browser.
 * The session token is stored behind a one-time code bound to the code challenge, and only the code
 * travels to the app.
 */
authRouter.get("/mobile-callback", async (c) => {
    const challenge = v.safeParse(CodeChallengeSchema, c.req.query("code_challenge"));
    if (!challenge.success) {
        return c.text("Invalid code_challenge", 400);
    }
    const session = await auth.api.getSession({
        headers: c.req.raw.headers,
    });
    if (!session) {
        return c.text("Authentication failed. No session found.", 401);
    }
    const code = await issueMobileAuthCode(session.session.token, challenge.output);
    return c.redirect(`stationary://auth?code=${code}`);
});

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
