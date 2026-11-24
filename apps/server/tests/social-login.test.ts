import { afterEach, describe, expect, spyOn, test } from "bun:test";
import authRouter from "@/api/auth";
import { auth } from "@/lib/auth/index";

const authorizeUrl = "https://github.com/login/oauth/authorize?state=abc";

function mockSignInSocial() {
    const headers = new Headers();
    headers.append("Set-Cookie", "better-auth.state=abc; Path=/; HttpOnly");
    headers.append("Set-Cookie", "better-auth.pkce=def; Path=/; HttpOnly");
    return spyOn(auth.api, "signInSocial").mockResolvedValue({ headers, response: { url: authorizeUrl, redirect: false } } as never);
}

describe("GET /auth/login/social/:provider", () => {
    afterEach(() => {
        (auth.api.signInSocial as unknown as { mockRestore?: () => void }).mockRestore?.();
    });

    // The unit env configures GitHub only, so Google stands for a supported but unconfigured provider.
    test.each(["facebook", "google", "toString", '"><script>alert(1)</script>'])(
        "rejects the provider %s without starting a sign-in",
        async (provider) => {
            const signIn = mockSignInSocial();

            const res = await authRouter.request(`/login/social/${encodeURIComponent(provider)}`);

            expect(res.status).toBe(400);
            expect(await res.text()).toBe("Unsupported provider");
            expect(signIn).not.toHaveBeenCalled();
        },
    );

    test("redirects to the provider and forwards the OAuth state cookies", async () => {
        mockSignInSocial();

        const res = await authRouter.request("/login/social/github");

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe(authorizeUrl);
        expect(res.headers.getSetCookie()).toEqual(["better-auth.state=abc; Path=/; HttpOnly", "better-auth.pkce=def; Path=/; HttpOnly"]);
    });

    test("always returns to the mobile callback, whatever the query asks for", async () => {
        const signIn = mockSignInSocial();

        await authRouter.request("/login/social/github?callbackURL=https://evil.example.com");

        expect(signIn).toHaveBeenCalledTimes(1);
        expect(signIn.mock.calls[0]![0]).toMatchObject({
            body: { provider: "github", callbackURL: "/api/auth/mobile-callback", disableRedirect: true },
            returnHeaders: true,
        });
    });
});
