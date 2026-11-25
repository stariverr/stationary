import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import * as v from "valibot";
import { app } from "@/app";
import { DeleteStatus, ExternalApiToken, JobQueue, Library, Media, MediaType, Post, PostSource, User } from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { PostItemSchema } from "@/features/ingest/schema";
import { db } from "@/global/db";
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
    const importPost = async (eid: string, mediaEids: string[], publishedTime?: string) => {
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
        const { postId } = await IngestPipeline.processPostIngest({ postData, targetLibraryId: libraryId });
        const media = await db.select().from(Media).where(eq(Media.post_id, postId));
        return { postId, media };
    };

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "lifecycle" }).returning();
        userId = user.id;
        ({ rawToken: token } = await ApiTokenService.generateToken(userId, "lifecycle"));
        libraryId = await createLibrary("main");
        targetLibraryId = await createLibrary("target");
    });

    afterAll(async () => {
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await db.delete(ExternalApiToken).where(eq(ExternalApiToken.owner_id, userId));
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(eq(User.id, userId));
    });

    test("an import keeps the source's publish time apart from the record's creation time", async () => {
        const before = Date.now();
        const { postId, media } = await importPost("timed", ["timed-1"], "2024-01-02T03:04:05Z");

        const { body: post } = await call("GET", `/api/post/detail/${postId}`);
        expect(Temporal.Instant.from(post.data.published_time).toString()).toBe("2024-01-02T03:04:05Z");
        expect(Temporal.Instant.from(post.data.create_time).epochMilliseconds).toBeGreaterThanOrEqual(before - 1000);

        const { body: list } = await call("GET", `/api/media/list?library_id=${libraryId}`);
        const item = list.data.list.find((m: { id: string }) => m.id === media[0]!.id);
        expect(Temporal.Instant.from(item.published_time).toString()).toBe("2024-01-02T03:04:05Z");
    });

    test("media list items carry their previews and main URL, and no cover URL", async () => {
        const { body } = await call("GET", `/api/media/list?library_id=${libraryId}`);

        expect(body.data.list.length).toBeGreaterThan(0);
        for (const item of body.data.list) {
            expect(item).toHaveProperty("previews");
            expect(item).toHaveProperty("url");
            expect(item).not.toHaveProperty("cover_url");
        }
    });

    test("a trashed post leaves the normal lists for the trash, and a restore brings it back", async () => {
        const { postId, media } = await importPost("trashed", ["trashed-1"]);

        expect((await call("POST", `/api/post/trash/${postId}`)).status).toBe(200);
        expect(await listedIds(`/api/post/list?library_id=${libraryId}`)).not.toContain(postId);
        expect(await listedIds(`/api/media/list?library_id=${libraryId}`)).not.toContain(media[0]!.id);
        expect(await listedIds(`/api/trash/list?library_id=${libraryId}`)).toContain(postId);

        expect((await call("POST", `/api/post/restore/${postId}`)).status).toBe(200);
        expect(await listedIds(`/api/post/list?library_id=${libraryId}`)).toContain(postId);
        expect(await listedIds(`/api/trash/list?library_id=${libraryId}`)).not.toContain(postId);
    });

    test("a re-import that drops a media soft-deletes it", async () => {
        const { media } = await importPost("shrinking", ["kept", "dropped"]);
        const dropped = media.find((m) => m.eid.endsWith("dropped"))!;

        await importPost("shrinking", ["kept"]);

        const [row] = await db.select().from(Media).where(eq(Media.id, dropped.id));
        expect(row?.delete_status).toBe(DeleteStatus.DELETED);
        expect(row?.delete_time).not.toBeNull();
        expect(await listedIds(`/api/media/list?library_id=${libraryId}`)).not.toContain(dropped.id);
    });

    test("moving a post moves its media with it", async () => {
        const { postId, media } = await importPost("moved", ["moved-1", "moved-2"]);

        const { status } = await call("POST", "/api/library/move-items", { post_ids: [postId], target_library_id: targetLibraryId });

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
        const { status } = await call("POST", `/api/library/${libraryId}/preview-jobs`, { force: true });

        expect(status).toBe(202);
    });

    test("a library with active content cannot be deleted; an empty one can", async () => {
        const refused = await call("POST", `/api/library/delete/${libraryId}`);
        expect(refused.status).toBe(400);
        expect(refused.body.code).toBe(Code.LIBRARY_NOT_EMPTY);

        const emptyLibraryId = await createLibrary("empty");
        expect((await call("POST", `/api/library/delete/${emptyLibraryId}`)).status).toBe(200);
        const [library] = await db.select().from(Library).where(eq(Library.id, emptyLibraryId));
        expect(library?.delete_status).toBe(DeleteStatus.DELETED);
    });
});
