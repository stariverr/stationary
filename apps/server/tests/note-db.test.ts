import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import mediaRouter from "@/api/media";
import postRouter from "@/api/post";
import { EntityType, ExternalApiToken, JobQueue, Library, Media, MediaType, Note, Post, User } from "@/db/schema";
import { buildSearchDocuments } from "@/features/ai/search-document";
import { NOTE_MAX_LENGTH } from "@/features/note/note-service";
import { ApiTokenService } from "@/features/auth/api-token";
import { batchDeleteMedia, trashMedia } from "@/features/media/lifecycle";
import { batchDeletePost, restorePost, trashPost } from "@/features/post/lifecycle";
import { db } from "@/global/db";

/**
 * Notes (docs/content_model.zh-Hans.md, 5.5): plain text on posts and media, behind the same access check as editing
 * descriptions, hidden with the trash, deleted on permanent delete and searched as their item's text. Run with
 * RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("notes", () => {
    const users: { id: string; token: string; libraryId: string }[] = [];

    const call = (router: typeof postRouter, token: string, path: string, body?: unknown) =>
        router.request(path, {
            method: body === undefined ? "GET" : "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
    const data = async (response: Response) => ((await response.json()) as { data: any }).data;
    const list = async (router: typeof postRouter, token: string, id: string) =>
        (await data(await call(router, token, `/${id}/notes`))).list;
    const add = (router: typeof postRouter, token: string, id: string, json: unknown) => call(router, token, `/${id}/notes`, json);

    const newPost = async (libraryId: string, mediaCount = 1) => {
        const [post] = await db
            .insert(Post)
            .values({ eid: crypto.randomUUID(), title: "", description: "", media_count: mediaCount, library_id: libraryId })
            .returning({ id: Post.id });
        const mediaIds: string[] = [];
        for (let sort_order = 0; sort_order < mediaCount; sort_order++) {
            mediaIds.push(await newMedia(libraryId, post!.id, sort_order));
        }
        return { postId: post!.id, mediaIds };
    };
    const newMedia = async (libraryId: string, postId: string | null = null, sort_order = 0) => {
        const [media] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                post_id: postId,
                library_id: libraryId,
                sort_order,
                title: "",
                description: "",
                type: MediaType.IMAGE,
            })
            .returning({ id: Media.id });
        return media!.id;
    };
    const storedNotes = (targetId: string) => db.select().from(Note).where(eq(Note.target_id, targetId));

    beforeAll(async () => {
        for (const name of ["writer", "stranger"]) {
            const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name }).returning();
            const [library] = await db.insert(Library).values({ name, description: "", owner_id: user!.id }).returning();
            const { rawToken } = await ApiTokenService.generateToken(user!.id, name);
            users.push({ id: user!.id, token: rawToken, libraryId: library!.id });
        }
    });

    afterAll(async () => {
        const userIds = users.map((user) => user.id);
        const libraryIds = users.map((user) => user.libraryId);
        const mediaIds = (await db.select({ id: Media.id }).from(Media).where(inArray(Media.library_id, libraryIds))).map((row) => row.id);
        const postIds = (await db.select({ id: Post.id }).from(Post).where(inArray(Post.library_id, libraryIds))).map((row) => row.id);
        if (mediaIds.length + postIds.length > 0) await db.delete(Note).where(inArray(Note.target_id, [...mediaIds, ...postIds]));
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(ExternalApiToken).where(inArray(ExternalApiToken.owner_id, userIds));
        await db.delete(User).where(inArray(User.id, userIds));
    });

    test("notes are added, listed oldest first, edited and deleted, on posts and on media outside a post", async () => {
        const [writer] = users;
        const { postId } = await newPost(writer!.libraryId);
        const standalone = await newMedia(writer!.libraryId);

        for (const [router, id] of [
            [postRouter, postId],
            [mediaRouter, standalone],
        ] as const) {
            const first = await add(router, writer!.token, id, { body: "  first\nsecond line  " });
            expect(first.status).toBe(200);
            const note = await data(first);
            expect(note.body).toBe("first\nsecond line");
            expect(note.created_by).toEqual({ id: writer!.id, name: "writer" });
            await add(router, writer!.token, id, { body: "later" });

            expect((await list(router, writer!.token, id)).map((n: { body: string }) => n.body)).toEqual(["first\nsecond line", "later"]);

            const edited = await call(router, writer!.token, `/${id}/notes/${note.id}`, { body: "rewritten" });
            expect(edited.status).toBe(200);
            expect((await data(edited)).body).toBe("rewritten");

            expect((await call(router, writer!.token, `/${id}/notes/${note.id}/delete`, {})).status).toBe(200);
            expect((await list(router, writer!.token, id)).map((n: { body: string }) => n.body)).toEqual(["later"]);
        }
    });

    test("blank or oversized bodies are refused", async () => {
        const [writer] = users;
        const { postId } = await newPost(writer!.libraryId);
        for (const body of ["", "  \n ", "x".repeat(NOTE_MAX_LENGTH + 1), 3, null]) {
            expect((await add(postRouter, writer!.token, postId, { body })).status).toBe(400);
        }
        expect(await storedNotes(postId)).toEqual([]);
    });

    test("a caller who cannot reach the item can neither read nor write its notes", async () => {
        const [writer, stranger] = users;
        const { postId, mediaIds } = await newPost(writer!.libraryId);
        const note = await data(await add(postRouter, writer!.token, postId, { body: "private" }));

        expect((await call(postRouter, stranger!.token, `/${postId}/notes`)).status).toBe(404);
        expect((await add(postRouter, stranger!.token, postId, { body: "x" })).status).toBe(404);
        expect((await add(mediaRouter, stranger!.token, mediaIds[0]!, { body: "x" })).status).toBe(404);
        expect((await call(postRouter, stranger!.token, `/${postId}/notes/${note.id}`, { body: "x" })).status).toBe(404);
        expect((await call(postRouter, stranger!.token, `/${postId}/notes/${note.id}/delete`, {})).status).toBe(404);
        expect((await storedNotes(postId)).map((n) => n.body)).toEqual(["private"]);
    });

    test("a note is only reached through its own item", async () => {
        const [writer] = users;
        const a = await newPost(writer!.libraryId);
        const b = await newPost(writer!.libraryId);
        const note = await data(await add(postRouter, writer!.token, a.postId, { body: "on a" }));

        expect((await call(postRouter, writer!.token, `/${b.postId}/notes/${note.id}`, { body: "x" })).status).toBe(404);
        expect((await call(postRouter, writer!.token, `/${b.postId}/notes/${note.id}/delete`, {})).status).toBe(404);
        expect((await call(mediaRouter, writer!.token, `/${a.mediaIds[0]}/notes/${note.id}/delete`, {})).status).toBe(404);
        expect((await storedNotes(a.postId)).map((n) => n.body)).toEqual(["on a"]);
    });

    test("the trash hides notes and restoring brings them back; permanent delete removes them", async () => {
        const [writer] = users;
        const { postId, mediaIds } = await newPost(writer!.libraryId);
        await add(postRouter, writer!.token, postId, { body: "post note" });
        await add(mediaRouter, writer!.token, mediaIds[0]!, { body: "media note" });

        await trashPost(postId);
        expect((await call(postRouter, writer!.token, `/${postId}/notes`)).status).toBe(404);
        expect((await add(postRouter, writer!.token, postId, { body: "x" })).status).toBe(404);
        await restorePost(postId);
        expect(await list(postRouter, writer!.token, postId)).toHaveLength(1);

        await trashPost(postId);
        await batchDeletePost([postId]);
        expect(await storedNotes(postId)).toEqual([]);
        expect(await storedNotes(mediaIds[0]!)).toEqual([]);

        const standalone = await newMedia(writer!.libraryId);
        await add(mediaRouter, writer!.token, standalone, { body: "standalone" });
        await trashMedia(standalone);
        expect(await storedNotes(standalone)).toHaveLength(1);
        await batchDeleteMedia([standalone]);
        expect(await storedNotes(standalone)).toEqual([]);
    });

    test("a deleted user's notes stay without an author", async () => {
        const [writer] = users;
        const { postId } = await newPost(writer!.libraryId);
        const [ghost] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "ghost" }).returning();
        await db
            .insert(Note)
            .values({ target_type: EntityType.POST, target_id: postId, body: "kept", created_by: ghost!.id, updated_by: ghost!.id });
        await db.delete(User).where(eq(User.id, ghost!.id));

        const [note] = await list(postRouter, writer!.token, postId);
        expect(note.body).toBe("kept");
        expect(note.created_by).toBeNull();
        expect(note.updated_by).toBeNull();
    });

    test("note text finds its post and media in lists and in search documents", async () => {
        const [writer] = users;
        const { postId, mediaIds } = await newPost(writer!.libraryId);
        const standalone = await newMedia(writer!.libraryId);
        await add(postRouter, writer!.token, postId, { body: "zebra crossing" });
        await add(mediaRouter, writer!.token, standalone, { body: "Kingfisher by the river" });

        const posts = await data(await call(postRouter, writer!.token, `/list?library_id=${writer!.libraryId}&keyword=zebra`));
        expect(posts.list.map((post: { id: string }) => post.id)).toEqual([postId]);
        const media = await data(await call(mediaRouter, writer!.token, `/list?library_id=${writer!.libraryId}&keyword=kingfisher`));
        expect(media.list.map((item: { id: string }) => item.id)).toEqual([standalone]);

        const documents = await buildSearchDocuments([mediaIds[0]!, standalone]);
        expect(documents.get(mediaIds[0]!)!.document.content).toContain("zebra crossing");
        expect(documents.get(standalone)!.document.content).toContain("Kingfisher by the river");
    });
});
