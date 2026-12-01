import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import { version } from "uuid";

import { Author, DeleteStatus, JobQueue, Library, Media, MediaType, Post, PostSource } from "@/db/schema";
import { deleteAuthor } from "@/features/author/delete-author";
import { LibraryMoveError } from "@/features/library/errors";
import { moveLibraryItems } from "@/features/library/move-items";
import { db } from "@/global/db";

/**
 * Moving posts and media between libraries. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance.
 */
const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;

const ownerId = crypto.randomUUID();
let libraryIds: string[] = [];

afterEach(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
    await db.delete(Media).where(inArray(Media.library_id, libraryIds));
    await db.delete(Post).where(inArray(Post.library_id, libraryIds));
    await db.delete(Author).where(inArray(Author.library_id, libraryIds));
    await db.delete(Library).where(inArray(Library.id, libraryIds));
    libraryIds = [];
});

async function newLibrary() {
    const [library] = await db.insert(Library).values({ name: "move", description: "", owner_id: ownerId }).returning({ id: Library.id });
    libraryIds.push(library!.id);
    return library!.id;
}

async function newAuthor(libraryId: string, eid: string, fields: Partial<typeof Author.$inferInsert> = {}) {
    const [author] = await db
        .insert(Author)
        .values({ library_id: libraryId, eid, nickname: eid, platform: PostSource.XHS, ...fields })
        .returning();
    return author!;
}

async function newPost(libraryId: string, authorId: string | null, mediaCount = 1) {
    const [post] = await db
        .insert(Post)
        .values({
            eid: crypto.randomUUID(),
            title: "",
            description: "",
            media_count: mediaCount,
            library_id: libraryId,
            author_id: authorId,
        })
        .returning({ id: Post.id });
    const media = [];
    for (let sort_order = 0; sort_order < mediaCount; sort_order++) {
        const [row] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                post_id: post!.id,
                library_id: libraryId,
                sort_order,
                title: "",
                description: "",
                type: MediaType.IMAGE,
            })
            .returning({ id: Media.id });
        media.push(row!.id);
    }
    return { postId: post!.id, mediaIds: media };
}

const move = (target: string, post_ids: string[], media_ids: string[] = []) =>
    moveLibraryItems({ target_library_id: target, post_ids, media_ids }, { ownerId });

const postAuthor = async (postId: string) =>
    (await db.select({ author_id: Post.author_id }).from(Post).where(eq(Post.id, postId)))[0]!.author_id;

describe("moving posts between libraries", () => {
    databaseTest("reuses an author the target library deleted, and fetches its avatar again", async () => {
        const source = await newLibrary();
        const target = await newLibrary();
        const author = await newAuthor(source, "same", { nickname: "now", avatar_source_url: "https://cdn.example/now.jpg" });
        const deleted = await newAuthor(target, "same", { nickname: "before", avatar_origin: "url:https://cdn.example/before.jpg" });
        await deleteAuthor(deleted.id);
        const { postId } = await newPost(source, author.id);

        expect(await move(target, [postId])).toEqual({ posts: 1, media: 0, post_media: 1 });

        expect(await postAuthor(postId)).toBe(deleted.id);
        const [revived] = await db.select().from(Author).where(eq(Author.id, deleted.id));
        expect(revived).toMatchObject({
            delete_status: DeleteStatus.ACTIVE,
            delete_time: null,
            nickname: "now",
            avatar_file_id: null,
            avatar_origin: null,
            avatar_source_url: "https://cdn.example/now.jpg",
        });
        const queued = await db
            .select({ pipeline: JobQueue.pipeline })
            .from(JobQueue)
            .where(and(eq(JobQueue.subject_id, deleted.id), eq(JobQueue.pipeline, "avatar")));
        expect(queued).toHaveLength(1);
    });

    databaseTest("inserts each new author once, with a UUIDv7 id", async () => {
        const source = await newLibrary();
        const target = await newLibrary();
        const author = await newAuthor(source, "new");
        const first = await newPost(source, author.id);
        const second = await newPost(source, author.id);

        await move(target, [first.postId, second.postId]);

        const created = await db
            .select({ id: Author.id })
            .from(Author)
            .where(and(eq(Author.library_id, target), eq(Author.eid, "new")));
        expect(created).toHaveLength(1);
        expect(version(created[0]!.id)).toBe(7);
        expect(await postAuthor(first.postId)).toBe(created[0]!.id);
        expect(await postAuthor(second.postId)).toBe(created[0]!.id);
    });

    databaseTest("keeps using an active author the target already has", async () => {
        const source = await newLibrary();
        const target = await newLibrary();
        const author = await newAuthor(source, "both");
        const existing = await newAuthor(target, "both", { nickname: "kept" });
        const { postId } = await newPost(source, author.id);

        await move(target, [postId]);

        expect(await postAuthor(postId)).toBe(existing.id);
        const [row] = await db.select({ nickname: Author.nickname }).from(Author).where(eq(Author.id, existing.id));
        expect(row!.nickname).toBe("kept");
    });

    databaseTest("refuses items in the trash", async () => {
        const source = await newLibrary();
        const target = await newLibrary();
        const { postId } = await newPost(source, null);
        await db.update(Post).set({ recycle_time: Temporal.Now.instant() }).where(eq(Post.id, postId));
        const [media] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                library_id: source,
                sort_order: 0,
                title: "",
                description: "",
                type: MediaType.IMAGE,
                recycle_time: Temporal.Now.instant(),
            })
            .returning({ id: Media.id });

        await expect(move(target, [postId])).rejects.toBeInstanceOf(LibraryMoveError);
        await expect(move(target, [], [media!.id])).rejects.toBeInstanceOf(LibraryMoveError);
        const [post] = await db.select({ library_id: Post.library_id }).from(Post).where(eq(Post.id, postId));
        expect(post!.library_id).toBe(source);
    });

    databaseTest("leaves the deleted media of a post behind", async () => {
        const source = await newLibrary();
        const target = await newLibrary();
        const { postId, mediaIds } = await newPost(source, null, 2);
        const [live, deleted] = mediaIds as [string, string];
        await db.update(Media).set({ delete_status: DeleteStatus.DELETED }).where(eq(Media.id, deleted));

        expect(await move(target, [postId])).toEqual({ posts: 1, media: 0, post_media: 1 });

        const rows = await db.select({ id: Media.id, library_id: Media.library_id }).from(Media).where(inArray(Media.id, mediaIds));
        expect(Object.fromEntries(rows.map((row) => [row.id, row.library_id]))).toEqual({ [live]: target, [deleted]: source });
    });
});
