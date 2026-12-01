import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";

import authRouter from "@/api/auth";
import userRouter from "@/api/user";
import { BetterSession, BetterUser, BetterVerification, User } from "@/db/schema";
import { ensureBusinessUser } from "@/features/auth/business-user";
import { db } from "@/global/db";

const verifier = "dBjftJeZ4CVP-mJ92IZb6s8rWIXRbQVL7XNVvlr9oLA";
const challenge = createHash("sha256").update(verifier).digest("base64url");

/**
 * Drives account bootstrap and the social sign-in entry against a real PostgreSQL.
 * Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("auth against the database", () => {
    const authIds: string[] = [];

    const createAccount = async () => {
        const id = crypto.randomUUID();
        authIds.push(id);
        const now = new Date();
        await db
            .insert(BetterUser)
            .values({ id, name: "carol", email: `${id}@example.com`, emailVerified: true, createdAt: now, updatedAt: now });
        const token = crypto.randomUUID();
        await db.insert(BetterSession).values({
            id: crypto.randomUUID(),
            token,
            userId: id,
            expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
            createdAt: now,
            updatedAt: now,
        });
        return { id, token };
    };

    const confirm = (token: string, headers: Record<string, string> = { "Sec-Fetch-Site": "same-origin" }) =>
        authRouter.request("http://localhost:9400/mobile-callback", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Bearer ${token}`, ...headers },
            body: `code_challenge=${challenge}`,
        });

    /** Confirms the mobile callback for a signed-in browser and returns the one-time code it hands to the app. */
    const issueCode = async (token: string) => {
        const res = await confirm(token);
        expect(res.status).toBe(303);
        const location = new URL(res.headers.get("Location")!);
        expect(location.protocol + location.host).toBe("stationary:auth");
        expect([...location.searchParams.keys()]).toEqual(["code"]);
        return location.searchParams.get("code")!;
    };

    const exchange = (code: string, codeVerifier = verifier) =>
        authRouter.request("/mobile-token", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code, code_verifier: codeVerifier }),
        });

    const codeRecords = () => db.select().from(BetterVerification).where(like(BetterVerification.identifier, "mobile-auth-code:%"));
    const codeRecord = (code: string) =>
        db
            .select()
            .from(BetterVerification)
            .where(eq(BetterVerification.identifier, `mobile-auth-code:${code}`));

    afterAll(async () => {
        await db.delete(BetterVerification).where(like(BetterVerification.identifier, "mobile-auth-code:%"));
        if (authIds.length === 0) return;
        await db.delete(User).where(inArray(User.auth_id, authIds));
        await db.delete(BetterSession).where(inArray(BetterSession.userId, authIds));
        await db.delete(BetterUser).where(inArray(BetterUser.id, authIds));
    });

    test("a valid session without a business user gets one on its first request", async () => {
        const { id, token } = await createAccount();

        const res = await userRouter.request("/", { headers: { Authorization: `Bearer ${token}` } });

        expect(res.status).toBe(200);
        const rows = await db.select().from(User).where(eq(User.auth_id, id));
        expect(rows).toHaveLength(1);
        expect(await res.json()).toMatchObject({ data: { id: rows[0]!.id, name: "carol", email: `${id}@example.com` } });
    });

    test("concurrent first requests create exactly one business user", async () => {
        const { id } = await createAccount();

        const users = await Promise.all(Array.from({ length: 8 }, () => ensureBusinessUser({ id, name: "carol" })));

        expect(new Set(users.map((user) => user.id)).size).toBe(1);
        expect(await db.select().from(User).where(eq(User.auth_id, id))).toHaveLength(1);
    });

    test("the social sign-in entry stores the OAuth state and redirects to the provider", async () => {
        const res = await authRouter.request(`http://localhost:9400/login/social/github?code_challenge=${challenge}`);

        expect(res.status).toBe(302);
        const location = new URL(res.headers.get("Location")!);
        expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
        expect(location.searchParams.get("redirect_uri")).toEndWith("/callback/github");
        expect(res.headers.getSetCookie().some((cookie) => cookie.includes("state"))).toBe(true);

        const state = `auth-state:${location.searchParams.get("state")}`;
        const [verification] = await db.select().from(BetterVerification).where(eq(BetterVerification.identifier, state));
        expect(JSON.parse(verification!.value)).toMatchObject({ callbackURL: `/api/auth/mobile-callback?code_challenge=${challenge}` });
        await db.delete(BetterVerification).where(eq(BetterVerification.identifier, state));
    });

    test("the mobile callback hands out a code that the verifier exchanges for the session token", async () => {
        const { token } = await createAccount();

        const code = await issueCode(token);
        expect(code).not.toContain(token);
        const [record] = await codeRecord(code);
        expect(record!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60 * 1000);

        const res = await exchange(code);

        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ success: true, data: { token } });
        expect(await codeRecord(code)).toHaveLength(0);
    });

    test("a code is spent by its first exchange", async () => {
        const { token } = await createAccount();
        const code = await issueCode(token);

        expect((await exchange(code)).status).toBe(200);
        const reuse = await exchange(code);

        expect(reuse.status).toBe(400);
        expect(await reuse.json()).toMatchObject({ success: false, data: null });
    });

    test("a wrong verifier is refused and spends the code", async () => {
        const { token } = await createAccount();
        const code = await issueCode(token);

        const wrong = await exchange(code, "x".repeat(43));

        expect(wrong.status).toBe(400);
        expect(await codeRecord(code)).toHaveLength(0);
        expect((await exchange(code)).status).toBe(400);
    });

    test("an expired code is refused", async () => {
        const { token } = await createAccount();
        const code = await issueCode(token);
        await db
            .update(BetterVerification)
            .set({ expiresAt: new Date(Date.now() - 1000) })
            .where(eq(BetterVerification.identifier, `mobile-auth-code:${code}`));

        const res = await exchange(code);

        expect(res.status).toBe(400);
        expect(await codeRecord(code)).toHaveLength(0);
    });

    test("an unknown code is refused", async () => {
        expect((await exchange("never-issued")).status).toBe(400);
    });

    test("the mobile callback refuses a browser without a session", async () => {
        expect((await authRouter.request(`/mobile-callback?code_challenge=${challenge}`)).status).toBe(401);
        expect((await confirm(crypto.randomUUID())).status).toBe(401);
    });

    test("the mobile callback asks a signed-in browser to confirm before it issues a code", async () => {
        const { id, token } = await createAccount();
        const before = (await codeRecords()).length;

        const res = await authRouter.request(`/mobile-callback?code_challenge=${challenge}`, {
            headers: { Authorization: `Bearer ${token}` },
        });

        expect(res.status).toBe(200);
        expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
        expect(res.headers.get("Cache-Control")).toBe("no-store");
        const page = await res.text();
        expect(page).toContain(`${id}@example.com`);
        expect(page).toContain(`value="${challenge}"`);
        // The unit env configures GitHub only.
        expect(page).toContain(`href="login/social/github?code_challenge=${challenge}&amp;switch_account=1"`);
        expect(page).not.toContain("login/social/google");
        expect(await codeRecords()).toHaveLength(before);
    });

    test("a cross-site confirmation issues no code", async () => {
        const { token } = await createAccount();
        const before = (await codeRecords()).length;

        const res = await confirm(token, { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example.com" });

        expect(res.status).toBe(403);
        expect(await codeRecords()).toHaveLength(before);
    });

    test("a browser that is already signed in skips the provider and reaches the confirmation", async () => {
        const { token } = await createAccount();

        const res = await authRouter.request(`/login/social/github?code_challenge=${challenge}`, {
            headers: { Authorization: `Bearer ${token}` },
        });

        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe(`/api/auth/mobile-callback?code_challenge=${challenge}`);
    });

    test("switching accounts from a signed-in browser goes to the provider", async () => {
        const { token } = await createAccount();

        const res = await authRouter.request(`http://localhost:9400/login/social/github?code_challenge=${challenge}&switch_account=1`, {
            headers: { Authorization: `Bearer ${token}` },
        });

        expect(res.status).toBe(302);
        const location = new URL(res.headers.get("Location")!);
        expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
        await db.delete(BetterVerification).where(eq(BetterVerification.identifier, `auth-state:${location.searchParams.get("state")}`));
    });
});
