import { afterAll, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import { MediaTag, PostTag, Tag, TagSource, TagStatus } from "@/db/schema";
import { sweepOrphanTags } from "@/features/tag/sweep-orphan-tags";
import { db } from "@/global/db";

/**
 * The sweep runs across the whole database, so only run it against a disposable instance:
 * RUN_DB_TESTS=1 with DB_URL pointing at it.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("sweepOrphanTags", () => {
    const libraryId = crypto.randomUUID();
    const twoDaysAgo = Temporal.Now.instant().subtract({ hours: 48 });

    const createTag = async (name: string, values: Partial<typeof Tag.$inferInsert> = {}) => {
        const [tag] = await db
            .insert(Tag)
            .values({ name, normalized_name: name, library_id: libraryId, create_time: twoDaysAgo, ...values })
            .returning();
        return tag!.id;
    };

    afterAll(async () => {
        const tagIds = (await db.select({ id: Tag.id }).from(Tag).where(eq(Tag.library_id, libraryId))).map((tag) => tag.id);
        if (tagIds.length > 0) {
            await db.delete(PostTag).where(inArray(PostTag.tag_id, tagIds));
            await db.delete(MediaTag).where(inArray(MediaTag.tag_id, tagIds));
        }
        await db.delete(Tag).where(eq(Tag.library_id, libraryId));
    });

    test("deletes only old, unlinked candidates that no alias points at", async () => {
        const orphan = await createTag("orphan");
        const fresh = await createTag("fresh", { create_time: Temporal.Now.instant() });
        const active = await createTag("active", { status: TagStatus.ACTIVE, source: TagSource.USER });
        const ignored = await createTag("ignored", { status: TagStatus.IGNORED });
        const onPost = await createTag("on-post");
        const onMedia = await createTag("on-media");
        const canonical = await createTag("canonical");
        const alias = await createTag("alias", { status: TagStatus.ACTIVE, canonical_tag_id: canonical });
        await db.insert(PostTag).values({ post_id: crypto.randomUUID(), tag_id: onPost, source: TagSource.USER });
        await db.insert(MediaTag).values({ media_id: crypto.randomUUID(), tag_id: onMedia, source: TagSource.USER });

        expect(await sweepOrphanTags()).toEqual({ sweptCount: 1 });

        const remaining = await db.select({ id: Tag.id }).from(Tag).where(eq(Tag.library_id, libraryId));
        expect(remaining.map((tag) => tag.id).sort()).toEqual([fresh, active, ignored, onPost, onMedia, canonical, alias].sort());
        expect(remaining.some((tag) => tag.id === orphan)).toBe(false);
    });
});
