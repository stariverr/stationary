import { afterEach, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import * as v from "valibot";

import { Author, JobQueue, Library, Media, MediaOriginal, MediaType, Post, PostSource } from "@/db/schema";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema, type PostItemData } from "@/features/ingest/schema";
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

function postItem(overrides: { author?: Record<string, unknown> } = {}): PostItemData {
    return v.parse(PostItemSchema, {
        title: "post",
        external_id: "ingest-post",
        author: { external_id: "author-1", name: "Author", ...overrides.author },
        platform: PostSource.XHS,
        media: [
            {
                external_id: "m1",
                type: MediaType.IMAGE,
                originals: [{ source_key: "m1", kind: "IMAGE", url: "https://cdn.example/m1.jpg" }],
            },
        ],
    });
}

const importPost = (item: PostItemData) => db.transaction((tx) => saveIngestMetadata(item, libraryId, tx));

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
});
