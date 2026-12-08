import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import userRouter from "@/api/user";
import { DeleteStatus, ExternalApiToken, Library, User } from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { db } from "@/global/db";
import { deleteSessions, sessionToken } from "./session";

/**
 * Drives the token routes with sessions and API tokens against a real PostgreSQL.
 * Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("API token access control", () => {
    const libraryIds: string[] = [];
    const userIds: string[] = [];

    let alice: string;
    let aliceLibrary: string;
    let aliceDeletedLibrary: string;
    let bobLibrary: string;
    let aliceToken: string;
    let aliceScopedToken: string;
    let aliceSession: string;

    const createUser = async (name: string) => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name }).returning();
        userIds.push(user.id);
        return user.id;
    };

    const createLibrary = async (ownerId: string, name: string, deleteStatus = DeleteStatus.ACTIVE) => {
        const [library] = await db
            .insert(Library)
            .values({ name, description: "", owner_id: ownerId, delete_status: deleteStatus })
            .returning();
        libraryIds.push(library.id);
        return library.id;
    };

    const request = (token: string, path: string, method = "GET", body?: unknown) =>
        userRouter.request(path, {
            method,
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });

    const tokensNamed = (name: string) => db.select().from(ExternalApiToken).where(eq(ExternalApiToken.name, name));

    beforeAll(async () => {
        alice = await createUser("alice");
        const bob = await createUser("bob");
        aliceLibrary = await createLibrary(alice, "alice main");
        aliceDeletedLibrary = await createLibrary(alice, "alice deleted", DeleteStatus.DELETED);
        bobLibrary = await createLibrary(bob, "bob main");

        ({ rawToken: aliceToken } = await ApiTokenService.generateToken(alice, "alice"));
        ({ rawToken: aliceScopedToken } = await ApiTokenService.generateToken(alice, "alice scoped", aliceLibrary));
        aliceSession = await sessionToken(alice);
    });

    afterAll(async () => {
        await db.delete(ExternalApiToken).where(inArray(ExternalApiToken.owner_id, userIds));
        await deleteSessions(userIds);
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(inArray(User.id, userIds));
    });

    test("API tokens cannot reach the internal routes, scoped or not", async () => {
        for (const token of [aliceToken, aliceScopedToken]) {
            const created = await request(token, "/tokens", "POST", { name: "via api token" });
            const listed = await request(token, "/tokens");
            const profile = await request(token, "/");

            expect([created.status, listed.status, profile.status]).toEqual([401, 401, 401]);
        }
        expect(await tokensNamed("via api token")).toEqual([]);
    });

    test("a token in the query string is not accepted", async () => {
        for (const param of ["token", "api_token"]) {
            const response = await userRouter.request(`/?${param}=${encodeURIComponent(aliceToken)}`);

            expect([param, response.status]).toEqual([param, 401]);
        }
    });

    test("creating a token for another user's library answers exactly like a missing one", async () => {
        const foreign = await request(aliceSession, "/tokens", "POST", { name: "foreign", library_id: bobLibrary });
        const missing = await request(aliceSession, "/tokens", "POST", { name: "missing", library_id: crypto.randomUUID() });

        expect(foreign.status).toBe(404);
        expect(await foreign.json()).toEqual(await missing.json());
        expect(await tokensNamed("foreign")).toEqual([]);
        expect(await tokensNamed("missing")).toEqual([]);
    });

    test("creating a token for a deleted library is refused", async () => {
        const response = await request(aliceSession, "/tokens", "POST", { name: "deleted", library_id: aliceDeletedLibrary });

        expect(response.status).toBe(404);
        expect(await tokensNamed("deleted")).toEqual([]);
    });

    test("the owner can create a token scoped to their library", async () => {
        const response = await request(aliceSession, "/tokens", "POST", { name: "scoped", library_id: aliceLibrary });

        expect(response.status).toBe(200);
        const { data } = (await response.json()) as { data: { library_id: string | null } };
        expect(data.library_id).toBe(aliceLibrary);
    });

    test("the owner can create, list and revoke an unscoped token", async () => {
        const created = await request(aliceSession, "/tokens", "POST", { name: "unscoped" });
        expect(created.status).toBe(200);
        const { data: token } = (await created.json()) as { data: { id: string; library_id: string | null } };
        expect(token.library_id).toBeNull();

        const listed = await request(aliceSession, "/tokens");
        const { data: tokens } = (await listed.json()) as { data: { id: string }[] };
        expect(tokens.map(({ id }) => id)).toContain(token.id);

        const revoked = await request(aliceSession, `/tokens/${token.id}`, "DELETE");
        expect(revoked.status).toBe(200);
    });
});
