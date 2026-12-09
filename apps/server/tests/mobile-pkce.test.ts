import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import authRouter from "@/api/auth";
import { mobileConfirmPage } from "@/lib/auth/mobile-confirm-page";
import { matchesCodeChallenge } from "@/lib/auth/mobile-pkce";

const verifier = "dBjftJeZ4CVP-mJ92IZb6s8rWIXRbQVL7XNVvlr9oLA";
const challenge = createHash("sha256").update(verifier).digest("base64url");

describe("matchesCodeChallenge", () => {
    test("accepts the verifier the challenge was made from", () => {
        expect(matchesCodeChallenge(verifier, challenge)).toBe(true);
    });

    test("rejects any other verifier", () => {
        expect(matchesCodeChallenge(`${verifier}x`, challenge)).toBe(false);
        expect(matchesCodeChallenge(verifier, `${challenge.slice(0, -1)}A`)).toBe(false);
        expect(matchesCodeChallenge(verifier, verifier)).toBe(false);
    });
});

describe("GET /auth/mobile-callback", () => {
    test.each(["", "?code_challenge=short", `?code_challenge=${challenge}=`])(
        "rejects the challenge query %p before reading the session",
        async (query) => {
            const res = await authRouter.request(`/mobile-callback${query}`);

            expect(res.status).toBe(400);
            expect(await res.text()).toBe("Invalid code_challenge");
        },
    );
});

describe("POST /auth/mobile-callback", () => {
    const confirm = (body: string, headers: Record<string, string>) =>
        authRouter.request("http://localhost:9400/mobile-callback", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
            body,
        });

    test.each([
        ["a cross-site request", { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example.com" }],
        ["a request with neither Sec-Fetch-Site nor Origin", {}],
    ])("refuses %s", async (_, headers) => {
        const res = await confirm(`code_challenge=${challenge}`, headers);

        expect(res.status).toBe(403);
    });

    test("rejects a bad challenge from the same origin", async () => {
        const res = await confirm("code_challenge=short", { "Sec-Fetch-Site": "same-origin" });

        expect(res.status).toBe(400);
    });
});

describe("mobileConfirmPage", () => {
    test("escapes the email", async () => {
        const page = String(await mobileConfirmPage('<script>alert(1)</script>"@example.com', challenge, []));

        expect(page).not.toContain("<script>");
        expect(page).toContain("&lt;script&gt;");
        expect(page).toContain(`name="code_challenge" value="${challenge}"`);
        expect(page).not.toContain("Use another account");
    });

    test("links every configured provider to a fresh sign-in for the same challenge", async () => {
        const page = String(await mobileConfirmPage("a@example.com", challenge, ["github", "google"], "Kazuha"));

        expect(page).toContain("Use another account");
        expect(page).toContain("<!--email_off-->a@example.com<!--/email_off-->");
        expect(page).toContain("Kazuha");
        for (const [provider, name] of [
            ["github", "GitHub"],
            ["google", "Google"],
        ]) {
            expect(page).toContain(`href="login/social/${provider}?code_challenge=${challenge}&amp;switch_account=1"`);
            expect(page).toContain(`>Sign in with ${name}</a`);
        }
    });
});

describe("POST /auth/mobile-token", () => {
    test.each([
        ["no body", {}],
        ["no verifier", { code: "abc" }],
        ["a short verifier", { code: "abc", code_verifier: "a".repeat(42) }],
        ["a long verifier", { code: "abc", code_verifier: "a".repeat(129) }],
        ["a verifier with reserved characters", { code: "abc", code_verifier: `${"a".repeat(42)}/` }],
        ["an empty code", { code: "", code_verifier: verifier }],
    ])("rejects %s", async (_, body) => {
        const res = await authRouter.request("/mobile-token", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });

        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ success: false, data: null });
    });
});
