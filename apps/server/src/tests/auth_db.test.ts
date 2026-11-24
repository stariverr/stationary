import { afterAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import authRouter from "@/api/auth";
import userRouter from "@/api/user";
import { BetterSession, BetterUser, BetterVerification, User } from "@/db/schema";
import { ensureBusinessUser } from "@/features/auth/business-user";
import { db } from "@/global/db";

/**
 * Drives account bootstrap and the social sign-in entry against a real PostgreSQL.
 * Run with RUN_AUTH_DB_TESTS=1, DB_URL pointing at a disposable instance, and GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET set to any value.
 */
describe.skipIf(process.env.RUN_AUTH_DB_TESTS !== "1")("auth against the database", () => {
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

    afterAll(async () => {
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
        const res = await authRouter.request("http://localhost:9400/login/social/github");

        expect(res.status).toBe(302);
        const location = new URL(res.headers.get("Location")!);
        expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
        expect(location.searchParams.get("redirect_uri")).toEndWith("/callback/github");
        expect(res.headers.getSetCookie().some((cookie) => cookie.includes("state"))).toBe(true);

        const state = `auth-state:${location.searchParams.get("state")}`;
        const [verification] = await db.select().from(BetterVerification).where(eq(BetterVerification.identifier, state));
        expect(JSON.parse(verification!.value)).toMatchObject({ callbackURL: "/api/auth/mobile-callback" });
        await db.delete(BetterVerification).where(eq(BetterVerification.identifier, state));
    });
});
