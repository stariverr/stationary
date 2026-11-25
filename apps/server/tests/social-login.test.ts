import { afterEach, describe, expect, spyOn, test } from "bun:test";
import authRouter from "@/api/auth";
import { auth } from "@/lib/auth/index";

const authorizeUrl = "https://github.com/login/oauth/authorize?state=abc";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1zpURmVsHjX7ZLELA";

function mockSignInSocial() {
    const headers = new Headers();
    headers.append("Set-Cookie", "better-auth.state=abc; Path=/; HttpOnly");
    headers.append("Set-Cookie", "better-auth.pkce=def; Path=/; HttpOnly");
    return spyOn(auth.api, "signInSocial").mockResolvedValue({ headers, response: { url: authorizeUrl, redirect: false } } as never);
}

describe("GET /auth/login/social/:provider", () => {
    afterEach(() => {
        (auth.api.signInSocial as unknown as { mockRestore?: () => void }).mockRestore?.();
        (auth.api.getSession as unknown as { mockRestore?: () => void }).mockRestore?.();
    });

    // The unit env configures GitHub only, so Google stands for a supported but unconfigured provider.
    test.each(["facebook", "google", "toString", '"><script>alert(1)</script>'])(
        "rejects the provider %s without starting a sign-in",
        async (provider) => {
            const signIn = mockSignInSocial();

            const res = await authRouter.request(`/login/social/${encodeURIComponent(provider)}?code_challenge=${challenge}`);

            expect(res.status).toBe(400);
            expect(await res.text()).toBe("Unsupported provider");
            expect(signIn).not.toHaveBeenCalled();
        },
    );

    test.each([
        ["missing", ""],
        ["too short", `?code_challenge=${challenge.slice(1)}`],
        ["too long", `?code_challenge=${challenge}A`],
        ["not base64url", `?code_challenge=${challenge.slice(1)}+`],
    ])("rejects a %s code challenge without starting a sign-in", async (_, query) => {
        const signIn = mockSignInSocial();

        const res = await authRouter.request(`/login/social/github${query}`);

        expect(res.status).toBe(400);
        expect(await res.text()).toBe("Invalid code_challenge");
        expect(signIn).not.toHaveBeenCalled();
    });

    test("redirects to the provider and forwards the OAuth state cookies", async () => {
        mockSignInSocial();

        const res = await authRouter.request(`/login/social/github?code_challenge=${challenge}`);

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe(authorizeUrl);
        expect(res.headers.getSetCookie()).toEqual(["better-auth.state=abc; Path=/; HttpOnly", "better-auth.pkce=def; Path=/; HttpOnly"]);
    });

    test("always returns to the mobile callback with the code challenge, whatever the query asks for", async () => {
        const signIn = mockSignInSocial();

        await authRouter.request(`/login/social/github?code_challenge=${challenge}&callbackURL=https://evil.example.com`);

        expect(signIn).toHaveBeenCalledTimes(1);
        expect(signIn.mock.calls[0]![0]).toMatchObject({
            body: { provider: "github", callbackURL: `/api/auth/mobile-callback?code_challenge=${challenge}`, disableRedirect: true },
            returnHeaders: true,
        });
    });

    test("a browser that is already signed in goes straight to the mobile callback", async () => {
        const signIn = mockSignInSocial();
        spyOn(auth.api, "getSession").mockResolvedValue({ session: { token: "t" }, user: { email: "a@example.com" } } as never);

        const res = await authRouter.request(`/login/social/github?code_challenge=${challenge}`);

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe(`/api/auth/mobile-callback?code_challenge=${challenge}`);
        expect(signIn).not.toHaveBeenCalled();
    });

    test("switch_account starts a provider sign-in even in a signed-in browser", async () => {
        const signIn = mockSignInSocial();
        spyOn(auth.api, "getSession").mockResolvedValue({ session: { token: "t" }, user: { email: "a@example.com" } } as never);

        const res = await authRouter.request(`/login/social/github?code_challenge=${challenge}&switch_account=1`);

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe(authorizeUrl);
        expect(signIn.mock.calls[0]![0]).toMatchObject({
            body: { callbackURL: `/api/auth/mobile-callback?code_challenge=${challenge}` },
        });
    });
});
