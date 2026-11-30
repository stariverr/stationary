import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import postRouter from "@/api/post";
import { ExternalApiToken, Library, Media, MediaType, Post, User } from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { trashPost } from "@/features/post/lifecycle";
import { db } from "@/global/db";

/** Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance. */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("timestamptz columns", () => {
    let userId: string;
    let libraryId: string;
    let token: string;

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "timestamps" }).returning();
        userId = user!.id;
        const [library] = await db.insert(Library).values({ name: "timestamps", description: "", owner_id: userId }).returning();
        libraryId = library!.id;
        ({ rawToken: token } = await ApiTokenService.generateToken(userId, "timestamps"));
    });

    afterAll(async () => {
        await db.delete(Media).where(eq(Media.library_id, libraryId));
        await db.delete(Post).where(eq(Post.library_id, libraryId));
        await db.delete(ExternalApiToken).where(eq(ExternalApiToken.owner_id, userId));
        await db.delete(Library).where(eq(Library.id, libraryId));
        await db.delete(User).where(eq(User.id, userId));
    });

    test("an instant with microseconds reads back unchanged", async () => {
        const written = Temporal.Instant.from("2026-11-27T06:47:20.735919Z");
        const [post] = await db
            .insert(Post)
            .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: 0, library_id: libraryId, recycle_time: written })
            .returning({ id: Post.id });

        const [row] = await db.select({ recycle_time: Post.recycle_time }).from(Post).where(eq(Post.id, post!.id));
        expect(row!.recycle_time!.equals(written)).toBe(true);

        await db.insert(Media).values({
            eid: crypto.randomUUID(),
            post_id: post!.id,
            library_id: libraryId,
            sort_order: 0,
            title: "",
            description: "",
            type: MediaType.IMAGE,
            recycle_time: written,
        });
        // Nested relations come back through JSON, a different path from the root columns.
        const viaRelations = await db.query.Post.findFirst({
            where: { id: post!.id },
            columns: { recycle_time: true },
            with: { media: { columns: { recycle_time: true } } },
        });
        expect(viaRelations!.recycle_time!.equals(written)).toBe(true);
        expect(viaRelations!.media[0]!.recycle_time!.equals(written)).toBe(true);
    });

    test("a recycled post still lists its media", async () => {
        const [post] = await db
            .insert(Post)
            .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: 3, library_id: libraryId })
            .returning({ id: Post.id });
        const media = await db
            .insert(Media)
            .values(
                [0, 1, 2].map((sort_order) => ({
                    eid: crypto.randomUUID(),
                    post_id: post!.id,
                    library_id: libraryId,
                    sort_order,
                    title: "",
                    description: "",
                    type: MediaType.IMAGE,
                })),
            )
            .returning({ id: Media.id });

        expect(await trashPost(post!.id)).toEqual({ postUpdated: 1, mediaUpdated: 3 });

        const response = await postRouter.request(`/${post!.id}/media`, { headers: { Authorization: `Bearer ${token}` } });
        expect(response.status).toBe(200);
        const { data } = (await response.json()) as { data: { list: { id: string }[]; total: number } };
        expect(data.total).toBe(3);
        expect(data.list.map((item) => item.id).sort()).toEqual(media.map((row) => row.id).sort());

        await db.delete(Media).where(inArray(Media.post_id, [post!.id]));
    });
});
