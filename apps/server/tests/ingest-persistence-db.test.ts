import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, inArray } from "drizzle-orm";
import * as v from "valibot";

import {
    Author,
    JobQueue,
    Library,
    Media,
    MediaOriginal,
    MediaTag,
    MediaType,
    Post,
    PostSource,
    PostTag,
    Tag,
    TagSource,
} from "@/db/schema";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { replaceMediaTags } from "@/features/media/tags";
import { PostItemSchema, type PostItemData } from "@/features/ingest/schema";
import { PostService } from "@/features/post/post-service";
import { db } from "@/global/db";

/** Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable instance. */
const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;

let libraryId = crypto.randomUUID();

afterEach(async () => {
    if (process.env.RUN_DB_TESTS !== "1") return;
    const media = await db.select({ id: Media.id }).from(Media).where(eq(Media.library_id, libraryId));
    const mediaIds = media.map((row) => row.id);
    const posts = await db.select({ id: Post.id }).from(Post).where(eq(Post.library_id, libraryId));
    const authors = await db.select({ id: Author.id }).from(Author).where(eq(Author.library_id, libraryId));
    const subjects = [...mediaIds, ...posts.map((post) => post.id), ...authors.map((author) => author.id), libraryId];
    if (mediaIds.length > 0) await db.delete(MediaOriginal).where(inArray(MediaOriginal.media_id, mediaIds));
    if (mediaIds.length > 0) await db.delete(MediaTag).where(inArray(MediaTag.media_id, mediaIds));
    if (posts.length > 0)
        await db.delete(PostTag).where(
            inArray(
                PostTag.post_id,
                posts.map((post) => post.id),
            ),
        );
    await db.delete(Tag).where(eq(Tag.library_id, libraryId));
    await db.delete(JobQueue).where(inArray(JobQueue.subject_id, subjects));
    await db.delete(Media).where(eq(Media.library_id, libraryId));
    await db.delete(Post).where(eq(Post.library_id, libraryId));
    await db.delete(Author).where(eq(Author.library_id, libraryId));
    await db.delete(Library).where(eq(Library.id, libraryId));
    libraryId = crypto.randomUUID();
});

async function createLibrary() {
    await db.insert(Library).values({ id: libraryId, name: "test", description: "", owner_id: crypto.randomUUID() }).onConflictDoNothing();
}

function postItem(overrides: { author?: Record<string, unknown>; tags?: string[]; mediaTags?: string[] } = {}): PostItemData {
    return v.parse(PostItemSchema, {
        title: "post",
        external_id: "ingest-post",
        author: { external_id: "author-1", name: "Author", ...overrides.author },
        platform: PostSource.XHS,
        tags: overrides.tags,
        media: [
            {
                external_id: "m1",
                type: MediaType.IMAGE,
                tags: overrides.mediaTags,
                originals: [{ source_key: "m1", kind: "IMAGE", url: "https://cdn.example/m1.jpg" }],
            },
        ],
    });
}

const importPost = (item: PostItemData) => db.transaction((tx) => saveIngestMetadata(item, libraryId, tx));

async function tagIds(names: string[]) {
    const tags = await db
        .select({ id: Tag.id })
        .from(Tag)
        .where(and(eq(Tag.library_id, libraryId), inArray(Tag.normalized_name, names)));
    return tags.map((tag) => tag.id);
}

async function postLinks(postId: string) {
    return db
        .select({ name: Tag.normalized_name, source: PostTag.source })
        .from(PostTag)
        .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
        .where(eq(PostTag.post_id, postId))
        .orderBy(asc(Tag.normalized_name));
}

async function mediaLinks(mediaId: string) {
    return db
        .select({ name: Tag.normalized_name, source: MediaTag.source })
        .from(MediaTag)
        .innerJoin(Tag, eq(MediaTag.tag_id, Tag.id))
        .where(eq(MediaTag.media_id, mediaId))
        .orderBy(asc(Tag.normalized_name));
}

/** The SQLSTATE of a database error, looked up through the driver's wrapping. */
function sqlState(error: unknown): string | undefined {
    for (let current = error; current instanceof Error; current = current.cause) {
        if ("code" in current && typeof current.code === "string") return current.code;
    }
    return undefined;
}

describe("ingest persistence", () => {
    databaseTest("an author that violates a constraint fails the import with that violation", async () => {
        await createLibrary();
        const item = postItem();
        (item.author as { name: unknown }).name = null;

        const error = await importPost(item).catch((caught: unknown) => caught);
        expect(sqlState(error)).toBe("23502");
        expect(await db.select().from(Post).where(eq(Post.library_id, libraryId))).toHaveLength(0);
    });

    databaseTest("a re-import replaces the scraper's tags and leaves the ones the user added", async () => {
        await createLibrary();
        const first = await importPost(postItem({ tags: ["old", "kept"], mediaTags: ["#Old", "Kept"] }));
        const [mediaId] = first.mediaIds as [string];
        expect(await postLinks(first.postId)).toEqual([
            { name: "kept", source: TagSource.SCRAPER },
            { name: "old", source: TagSource.SCRAPER },
        ]);

        // The user adds a tag of their own and one the import will bring again.
        await db.insert(Tag).values(["mine", "new"].map((name) => ({ name, normalized_name: name, library_id: libraryId })));
        await PostService.replaceTags(first.postId, libraryId, await tagIds(["old", "kept", "mine", "new"]));
        await replaceMediaTags(mediaId, libraryId, await tagIds(["old", "kept", "mine"]));

        const second = await importPost(postItem({ tags: ["kept", "new", "fresh"], mediaTags: ["kept", "fresh"] }));
        expect(second.postId).toBe(first.postId);
        expect(second.mediaIds).toEqual([mediaId]);
        expect(await postLinks(first.postId)).toEqual([
            { name: "fresh", source: TagSource.SCRAPER },
            { name: "kept", source: TagSource.SCRAPER },
            { name: "mine", source: TagSource.USER },
            { name: "new", source: TagSource.USER },
        ]);
        expect(await mediaLinks(mediaId)).toEqual([
            { name: "fresh", source: TagSource.SCRAPER },
            { name: "kept", source: TagSource.SCRAPER },
            { name: "mine", source: TagSource.USER },
        ]);

        // An import without tags drops the scraper's links only.
        await importPost(postItem());
        expect(await postLinks(first.postId)).toEqual([
            { name: "mine", source: TagSource.USER },
            { name: "new", source: TagSource.USER },
        ]);
        expect(await mediaLinks(mediaId)).toEqual([{ name: "mine", source: TagSource.USER }]);
    });

    databaseTest("a re-import points the post at its current author", async () => {
        await createLibrary();
        const first = await importPost(postItem());
        const second = await importPost(postItem({ author: { external_id: "author-2", name: "Someone else" } }));
        expect(second.postId).toBe(first.postId);
        expect(second.authorId).not.toBe(first.authorId);

        const [post] = await db.select().from(Post).where(eq(Post.id, first.postId));
        expect(post).toMatchObject({ author_id: second.authorId, author_external_id: "author-2", author_name: "Someone else" });
    });
});
