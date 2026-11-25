import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import authRouter from "@/api/auth";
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
