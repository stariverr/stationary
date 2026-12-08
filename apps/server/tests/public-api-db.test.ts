import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import v1 from "@/api/v1";
import { Author, DeleteStatus, ExternalApiToken, Library, Post, User } from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { db } from "@/global/db";
import { deleteSessions, sessionToken } from "./session";

/**
 * Drives the public API through real API tokens against a real PostgreSQL.
 * Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("public API", () => {
    const libraryIds: string[] = [];
    const userIds: string[] = [];

    let aliceLibrary: string;
    let aliceOtherLibrary: string;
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
            .values({
                name,
                description: "",
                owner_id: ownerId,
                delete_status: deleteStatus,
            })
            .returning();
        libraryIds.push(library.id);
        return library.id;
    };

    type LibraryList = {
        data: { total: number; list: { id: string; name: string }[] };
    };

    const listLibraries = async (token: string) => {
        const response = await v1.request("/library/list", {
            headers: { Authorization: `Bearer ${token}` },
        });
        return {
            status: response.status,
            body: (await response.json()) as LibraryList,
        };
    };

    const syncPost = (token: string, libraryId: string, externalId: string) =>
        v1.request("/post/sync", {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                library_id: libraryId,
                posts: [
                    {
                        title: "synced",
                        external_id: externalId,
                        author: { name: "Author", external_id: "author-1" },
                        platform: "XHS",
                        media: [],
                    },
                ],
            }),
        });

    const postsWithExternalId = (externalId: string) =>
        db.select({ library_id: Post.library_id }).from(Post).where(eq(Post.eid, externalId));

    beforeAll(async () => {
        const alice = await createUser("alice");
        const bob = await createUser("bob");
        aliceLibrary = await createLibrary(alice, "alice main");
        aliceOtherLibrary = await createLibrary(alice, "alice other");
        await createLibrary(alice, "alice deleted", DeleteStatus.DELETED);
        bobLibrary = await createLibrary(bob, "bob main");

        ({ rawToken: aliceToken } = await ApiTokenService.generateToken(alice, "alice"));
        ({ rawToken: aliceScopedToken } = await ApiTokenService.generateToken(alice, "alice scoped", aliceLibrary));
        aliceSession = await sessionToken(alice);
    });

    afterAll(async () => {
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await db.delete(Author).where(inArray(Author.library_id, libraryIds));
        await db.delete(ExternalApiToken).where(inArray(ExternalApiToken.owner_id, userIds));
        await deleteSessions(userIds);
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(inArray(User.id, userIds));
    });

    test("an account token lists every active library of its owner and nothing more", async () => {
        const { status, body } = await listLibraries(aliceToken);

        expect(status).toBe(200);
        expect(body.data.total).toBe(2);
        expect(body.data.list.map((library) => library.id)).toEqual([aliceLibrary, aliceOtherLibrary]);
        expect(Object.keys(body.data.list[0]).sort()).toEqual(["create_time", "description", "id", "name"]);
    });

    test("a library-scoped token lists only its library", async () => {
        const { status, body } = await listLibraries(aliceScopedToken);

        expect(status).toBe(200);
        expect(body.data).toMatchObject({
            total: 1,
            list: [{ id: aliceLibrary, name: "alice main" }],
        });
    });

    test("a session cannot call the public API", async () => {
        const response = await v1.request("/library/list", { headers: { Authorization: `Bearer ${aliceSession}` } });

        expect(response.status).toBe(401);
    });

    test("an account token syncs posts into its owner's library, and a second sync updates them", async () => {
        const first = await syncPost(aliceToken, aliceOtherLibrary, "public-sync");
        const second = await syncPost(aliceToken, aliceOtherLibrary, "public-sync");

        expect([first.status, second.status]).toEqual([200, 200]);
        expect(((await first.json()) as { data: { count: number } }).data.count).toBe(1);
        expect(await postsWithExternalId("public-sync")).toEqual([{ library_id: aliceOtherLibrary }]);
    });

    test("syncing into a library the token cannot reach answers 404 and writes nothing", async () => {
        const foreign = await syncPost(aliceToken, bobLibrary, "public-sync-foreign");
        const outsideScope = await syncPost(aliceScopedToken, aliceOtherLibrary, "public-sync-outside-scope");

        expect([foreign.status, outsideScope.status]).toEqual([404, 404]);
        expect(await postsWithExternalId("public-sync-foreign")).toEqual([]);
        expect(await postsWithExternalId("public-sync-outside-scope")).toEqual([]);
    });
});
