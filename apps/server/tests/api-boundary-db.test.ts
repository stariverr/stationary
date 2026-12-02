import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import mediaRouter from "@/api/media";
import postRouter from "@/api/post";
import taskRouter from "@/api/task";
import { aiRouter } from "@/api/ai";
import {
    Author,
    DeleteStatus,
    ExternalApiToken,
    File as DbFile,
    FileStatus,
    JobQueue,
    Library,
    Media,
    MediaType,
    Post,
    PostSource,
    Tag,
    TagSource,
    TagStatus,
    User,
} from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { canReachItems } from "@/features/library/access";
import { PostService, PostServiceError } from "@/features/post/post-service";
import { TrashService } from "@/features/trash/trash-service";
import { db } from "@/global/db";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("API boundary and access DB checks", () => {
    let ownerId: string;
    let libraryId: string;
    let token: string;
    const createdFileIds: string[] = [];

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "boundary-tester" }).returning();
        ownerId = user!.id;
        const [library] = await db.insert(Library).values({ name: "boundary", description: "", owner_id: ownerId }).returning();
        libraryId = library!.id;
        ({ rawToken: token } = await ApiTokenService.generateToken(ownerId, "boundary"));
    });

    afterAll(async () => {
        await db.delete(JobQueue).where(eq(JobQueue.library_id, libraryId));
        await db.delete(Tag).where(eq(Tag.library_id, libraryId));
        await db.delete(Media).where(eq(Media.library_id, libraryId));
        await db.delete(Post).where(eq(Post.library_id, libraryId));
        await db.delete(Author).where(eq(Author.library_id, libraryId));
        if (createdFileIds.length > 0) {
            await db.delete(DbFile).where(inArray(DbFile.id, createdFileIds));
        }
        await db.delete(Library).where(eq(Library.id, libraryId));
        await db.delete(ExternalApiToken).where(eq(ExternalApiToken.owner_id, ownerId));
        await db.delete(User).where(eq(User.id, ownerId));
    });

    test("canReachItems ignores deleted posts and media, returning 404 on retry-sync and ai/media/process", async () => {
        const [deletedPost] = await db
            .insert(Post)
            .values({
                eid: crypto.randomUUID(),
                title: "deleted post",
                description: "",
                media_count: 0,
                library_id: libraryId,
                delete_status: DeleteStatus.DELETED,
            })
            .returning();
        const [deletedMedia] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                title: "deleted media",
                description: "",
                type: MediaType.IMAGE,
                sort_order: 0,
                library_id: libraryId,
                delete_status: DeleteStatus.DELETED,
            })
            .returning();

        expect(await canReachItems([deletedPost!.id], [], { ownerId })).toBe(false);
        expect(await canReachItems([], [deletedMedia!.id], { ownerId })).toBe(false);

        const retryPostRes = await taskRouter.request("/retry-sync", {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ post_ids: [deletedPost!.id] }),
        });
        expect(retryPostRes.status).toBe(404);

        const aiMediaRes = await aiRouter.request("/media/process", {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ media_ids: [deletedMedia!.id] }),
        });
        expect(aiMediaRes.status).toBe(404);
    });

    test("LEFT JOIN filters exclude deleted authors and deleted parent posts", async () => {
        const avatarId = crypto.randomUUID();
        createdFileIds.push(avatarId);
        await db.insert(DbFile).values({
            id: avatarId,
            path: `v3/f/${avatarId.slice(-2)}/${avatarId}.jpg`,
            bucket: "stationary-test",
            mime_type: "image/jpeg",
            status: FileStatus.ACTIVE,
        });

        const [deletedAuthor] = await db
            .insert(Author)
            .values({
                library_id: libraryId,
                eid: crypto.randomUUID(),
                nickname: "deleted-author",
                platform: PostSource.X,
                avatar_file_id: avatarId,
                delete_status: DeleteStatus.DELETED,
            })
            .returning();

        const [activePost] = await db
            .insert(Post)
            .values({
                eid: crypto.randomUUID(),
                title: "post-with-deleted-author",
                description: "",
                media_count: 0,
                library_id: libraryId,
                author_id: deletedAuthor!.id,
                author_name: "deleted-author",
            })
            .returning();

        const [trashedPost] = await db
            .insert(Post)
            .values({
                eid: crypto.randomUUID(),
                title: "trashed-post-with-deleted-author",
                description: "",
                media_count: 0,
                library_id: libraryId,
                author_id: deletedAuthor!.id,
                author_name: "deleted-author",
                recycle_time: Temporal.Now.instant(),
            })
            .returning();

        const postListRes = await postRouter.request(`/list?library_id=${libraryId}`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        expect(postListRes.status).toBe(200);
        const postListBody = (await postListRes.json()) as { data: { list: Array<{ id: string; author_avatar_url: string | null }> } };
        const listedPost = postListBody.data.list.find((item) => item.id === activePost!.id);
        expect(listedPost?.author_avatar_url).toBeNull();

        const postDetailRes = await postRouter.request(`/detail/${activePost!.id}`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        expect(postDetailRes.status).toBe(200);
        const postDetailBody = (await postDetailRes.json()) as { data: { author_avatar_url: string | null } };
        expect(postDetailBody.data.author_avatar_url).toBeNull();

        const trashPostsOnly = await TrashService.listTrashItems({ libraryId, type: "post" });
        const trashedItem = trashPostsOnly.list.find((item) => item.id === trashedPost!.id);
        expect(trashedItem?.item_type === "post" ? trashedItem.author_avatar_url : "unexpected").toBeNull();

        const trashAll = await TrashService.listTrashItems({ libraryId, type: "all" });
        const trashedAllItem = trashAll.list.find((item) => item.id === trashedPost!.id);
        expect(trashedAllItem?.item_type === "post" ? trashedAllItem.author_avatar_url : "unexpected").toBeNull();

        const [deletedParentPost] = await db
            .insert(Post)
            .values({
                eid: crypto.randomUUID(),
                title: "deleted-parent",
                description: "",
                media_count: 99,
                library_id: libraryId,
                delete_status: DeleteStatus.DELETED,
            })
            .returning();

        const [orphanMedia] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                title: "active-media-pointing-at-deleted-post",
                description: "",
                type: MediaType.IMAGE,
                sort_order: 0,
                post_id: deletedParentPost!.id,
                library_id: libraryId,
            })
            .returning();

        const mediaListRes = await mediaRouter.request(`/list?library_id=${libraryId}`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        expect(mediaListRes.status).toBe(200);
        const mediaListBody = (await mediaListRes.json()) as { data: { list: Array<{ id: string; media_count: number }> } };
        const listedMedia = mediaListBody.data.list.find((item) => item.id === orphanMedia!.id);
        expect(listedMedia?.media_count).toBe(1);
    });

    test("PostService throws PostServiceError for domain errors and postRouter returns 4xx", async () => {
        const [post] = await db
            .insert(Post)
            .values({
                eid: crypto.randomUUID(),
                title: "post-service-errors",
                description: "",
                media_count: 0,
                library_id: libraryId,
            })
            .returning();

        const [foreignLib] = await db.insert(Library).values({ name: "other-lib", description: "", owner_id: ownerId }).returning();
        const [foreignTag] = await db
            .insert(Tag)
            .values({
                name: "foreign-tag",
                normalized_name: "foreign-tag",
                library_id: foreignLib!.id,
                status: TagStatus.ACTIVE,
                source: TagSource.USER,
            })
            .returning();

        try {
            await expect(PostService.updateInfo(crypto.randomUUID(), { title: "missing" })).rejects.toMatchObject({
                name: PostServiceError.name,
                kind: "NOT_FOUND",
            });
            await expect(PostService.bindMedia(post!.id, libraryId, [crypto.randomUUID()])).rejects.toMatchObject({
                name: PostServiceError.name,
                kind: "INVALID_PARAMETER",
            });
            await expect(PostService.reorderMedia(post!.id, [crypto.randomUUID()])).rejects.toMatchObject({
                name: PostServiceError.name,
                kind: "INVALID_PARAMETER",
            });
            await expect(PostService.unbindMedia(post!.id, crypto.randomUUID())).rejects.toMatchObject({
                name: PostServiceError.name,
                kind: "INVALID_PARAMETER",
            });

            const replaceTagsRes = await postRouter.request(`/${post!.id}/tags/replace`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ tag_ids: [foreignTag!.id] }),
            });
            expect(replaceTagsRes.status).toBe(400);

            const bindRes = await postRouter.request(`/${post!.id}/bind_media`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ media_ids: [crypto.randomUUID()] }),
            });
            expect(bindRes.status).toBe(400);
        } finally {
            await db.delete(Tag).where(eq(Tag.library_id, foreignLib!.id));
            await db.delete(Library).where(eq(Library.id, foreignLib!.id));
        }
    });
});
