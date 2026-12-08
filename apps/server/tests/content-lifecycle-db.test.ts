import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import * as v from "valibot";
import { app } from "@/app";
import { DeleteStatus, JobQueue, Library, Media, MediaType, Post, PostSource, User } from "@/db/schema";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { PostItemSchema } from "@/features/ingest/schema";
import { db } from "@/global/db";
import { deleteSessions, sessionToken } from "./session";
import { Code } from "@/lib/code";

/**
 * The life of imported content through the HTTP API: publish times, trash and restore, soft deletion on re-import,
 * library deletion and moves. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("content lifecycle", () => {
    const libraryIds: string[] = [];
    let userId = "";
    let token = "";
    let libraryId = "";
    let targetLibraryId = "";

    const createLibrary = async (name: string) => {
        const [library] = await db.insert(Library).values({ name, description: "", owner_id: userId }).returning();
        libraryIds.push(library.id);
        return library.id;
    };

    const call = async (method: string, path: string, body?: unknown) => {
        const response = await app.request(path, {
            method,
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as { code: number; data: any } };
    };

    const listedIds = async (path: string) => {
        const { status, body } = await call("GET", path);
        expect(status).toBe(200);
        return (body.data.list as { id: string }[]).map((item) => item.id);
    };

    /** Imports a post as the scraper would, with one media per external id. */
    const importPost = async (eid: string, mediaEids: string[], publishedTime?: string, intoLibraryId = libraryId) => {
        const postData = v.parse(PostItemSchema, {
            title: `post ${eid}`,
            external_id: eid,
            author: {},
            platform: PostSource.XHS,
            published_time: publishedTime,
            media: mediaEids.map((mediaEid) => ({
                external_id: mediaEid,
                title: mediaEid,
                type: MediaType.IMAGE,
                originals: [{ source_key: "image", kind: "IMAGE", url: `https://cdn.example/${mediaEid}.jpg` }],
            })),
        });
        const { postId } = await IngestPipeline.processPostIngest({ postData, targetLibraryId: intoLibraryId });
        const media = await db.select().from(Media).where(eq(Media.post_id, postId));
        return { postId, media };
    };

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "lifecycle" }).returning();
        userId = user.id;
        token = await sessionToken(userId);
        libraryId = await createLibrary("main");
        targetLibraryId = await createLibrary("target");
    });

    afterAll(async () => {
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await deleteSessions([userId]);
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(eq(User.id, userId));
    });

    test("an import keeps the source's publish time apart from the record's creation time", async () => {
        const before = Date.now();
        const { postId, media } = await importPost("timed", ["timed-1"], "2024-01-02T03:04:05Z");

        const { body: post } = await call("GET", `/api/internal/post/detail/${postId}`);
        expect(Temporal.Instant.from(post.data.published_time).toString()).toBe("2024-01-02T03:04:05Z");
        expect(Temporal.Instant.from(post.data.create_time).epochMilliseconds).toBeGreaterThanOrEqual(before - 1000);

        const { body: list } = await call("GET", `/api/internal/media/list?library_id=${libraryId}`);
        const item = list.data.list.find((m: { id: string }) => m.id === media[0]!.id);
        expect(Temporal.Instant.from(item.published_time).toString()).toBe("2024-01-02T03:04:05Z");
    });

    test("media list items carry their previews and main URL, and no cover URL", async () => {
        const { body } = await call("GET", `/api/internal/media/list?library_id=${libraryId}`);

        expect(body.data.list.length).toBeGreaterThan(0);
        for (const item of body.data.list) {
            expect(item).toHaveProperty("previews");
            expect(item).toHaveProperty("url");
            expect(item).not.toHaveProperty("cover_url");
        }
    });

    test("a trashed post leaves the normal lists for the trash, and a restore brings it back", async () => {
        const { postId, media } = await importPost("trashed", ["trashed-1"]);

        expect((await call("POST", `/api/internal/post/trash/${postId}`)).status).toBe(200);
        expect(await listedIds(`/api/internal/post/list?library_id=${libraryId}`)).not.toContain(postId);
        expect(await listedIds(`/api/internal/media/list?library_id=${libraryId}`)).not.toContain(media[0]!.id);
        expect(await listedIds(`/api/internal/trash/list?library_id=${libraryId}`)).toContain(postId);

        expect((await call("POST", `/api/internal/post/restore/${postId}`)).status).toBe(200);
        expect(await listedIds(`/api/internal/post/list?library_id=${libraryId}`)).toContain(postId);
        expect(await listedIds(`/api/internal/trash/list?library_id=${libraryId}`)).not.toContain(postId);
    });

    test("a re-import that drops a media soft-deletes it", async () => {
        const { media } = await importPost("shrinking", ["kept", "dropped"]);
        const dropped = media.find((m) => m.eid.endsWith("dropped"))!;

        await importPost("shrinking", ["kept"]);

        const [row] = await db.select().from(Media).where(eq(Media.id, dropped.id));
        expect(row?.delete_status).toBe(DeleteStatus.DELETED);
        expect(row?.delete_time).not.toBeNull();
        expect(await listedIds(`/api/internal/media/list?library_id=${libraryId}`)).not.toContain(dropped.id);
    });

    test("a re-import brings back a media the source had dropped, as a new media", async () => {
        const { media } = await importPost("returning-media", ["stays", "returns"]);
        const first = media.find((m) => m.eid.endsWith("returns"))!;
        await importPost("returning-media", ["stays"]);

        const { media: after } = await importPost("returning-media", ["stays", "returns"]);

        const live = after.filter((m) => m.delete_status === DeleteStatus.ACTIVE);
        expect(live).toHaveLength(2);
        expect(live.find((m) => m.eid.endsWith("returns"))!.id).not.toBe(first.id);
    });

    test("each library keeps its own copy of the same source post", async () => {
        const { postId: inMain } = await importPost("shared", ["shared-1"]);
        const { postId: inTarget } = await importPost("shared", ["shared-1"], undefined, targetLibraryId);

        expect(inTarget).not.toBe(inMain);
        const rows = await db
            .select()
            .from(Post)
            .where(inArray(Post.id, [inMain, inTarget]));
        expect(rows.map((row) => row.library_id).sort()).toEqual([libraryId, targetLibraryId].sort());
    });

    test("re-importing a post from the trash restores it and its media", async () => {
        const { postId, media } = await importPost("trash-revived", ["trash-revived-1"]);
        expect((await call("POST", `/api/internal/post/trash/${postId}`)).status).toBe(200);

        const { postId: again } = await importPost("trash-revived", ["trash-revived-1"]);

        expect(again).toBe(postId);
        const [post] = await db.select().from(Post).where(eq(Post.id, postId));
        expect(post?.recycle_time).toBeNull();
        const [row] = await db.select().from(Media).where(eq(Media.id, media[0]!.id));
        expect(row?.recycle_time).toBeNull();
        expect(await listedIds(`/api/internal/post/list?library_id=${libraryId}`)).toContain(postId);
        expect(await listedIds(`/api/internal/trash/list?library_id=${libraryId}`)).not.toContain(postId);
    });

    test("re-importing a permanently deleted post creates it anew", async () => {
        const { postId } = await importPost("deleted-revived", ["deleted-revived-1"]);
        expect((await call("POST", `/api/internal/post/trash/${postId}`)).status).toBe(200);
        expect((await call("POST", `/api/internal/post/delete/${postId}`)).status).toBe(200);

        const { postId: again, media } = await importPost("deleted-revived", ["deleted-revived-1"]);

        expect(again).not.toBe(postId);
        const [old] = await db.select().from(Post).where(eq(Post.id, postId));
        expect(old?.delete_status).toBe(DeleteStatus.DELETED);
        expect(media.map((m) => m.delete_status)).toEqual([DeleteStatus.ACTIVE]);
        expect(await listedIds(`/api/internal/post/list?library_id=${libraryId}`)).toContain(again);
    });

    test("re-importing a post brings back a media the user deleted", async () => {
        const { postId, media } = await importPost("media-revived", ["media-revived-1"]);
        expect((await call("POST", `/api/internal/media/trash/${media[0]!.id}`)).status).toBe(200);
        expect((await call("POST", `/api/internal/media/delete/${media[0]!.id}`)).status).toBe(200);

        const { postId: again, media: after } = await importPost("media-revived", ["media-revived-1"]);

        expect(again).toBe(postId);
        const live = after.filter((m) => m.delete_status === DeleteStatus.ACTIVE);
        expect(live).toHaveLength(1);
        expect(live[0]!.id).not.toBe(media[0]!.id);
    });

    test("a post cannot move into a library that already has it", async () => {
        const { postId } = await importPost("move-clash", ["move-clash-1"]);
        await importPost("move-clash", ["move-clash-1"], undefined, targetLibraryId);

        const { status } = await call("POST", "/api/internal/library/move-items", {
            post_ids: [postId],
            target_library_id: targetLibraryId,
        });

        expect(status).toBe(400);
        const [post] = await db.select().from(Post).where(eq(Post.id, postId));
        expect(post?.library_id).toBe(libraryId);
    });

    test("moving a post moves its media with it", async () => {
        const { postId, media } = await importPost("moved", ["moved-1", "moved-2"]);

        const { status } = await call("POST", "/api/internal/library/move-items", {
            post_ids: [postId],
            target_library_id: targetLibraryId,
        });

        expect(status).toBe(200);
        const [post] = await db.select().from(Post).where(eq(Post.id, postId));
        expect(post?.library_id).toBe(targetLibraryId);
        const moved = await db
            .select({ library_id: Media.library_id })
            .from(Media)
            .where(
                inArray(
                    Media.id,
                    media.map((m) => m.id),
                ),
            );
        expect(moved.map((m) => m.library_id)).toEqual([targetLibraryId, targetLibraryId]);
    });

    test("preview jobs can be queued for a library", async () => {
        const { status } = await call("POST", `/api/internal/library/${libraryId}/preview-jobs`, { force: true });

        expect(status).toBe(202);
    });

    test("a library with active content cannot be deleted; an empty one can", async () => {
        const refused = await call("POST", `/api/internal/library/delete/${libraryId}`);
        expect(refused.status).toBe(400);
        expect(refused.body.code).toBe(Code.LIBRARY_NOT_EMPTY);

        const emptyLibraryId = await createLibrary("empty");
        expect((await call("POST", `/api/internal/library/delete/${emptyLibraryId}`)).status).toBe(200);
        const [library] = await db.select().from(Library).where(eq(Library.id, emptyLibraryId));
        expect(library?.delete_status).toBe(DeleteStatus.DELETED);
    });
});
