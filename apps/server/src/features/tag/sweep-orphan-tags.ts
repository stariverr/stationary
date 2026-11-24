import { and, eq, inArray, lt, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { MediaTag, PostTag, Tag, TagStatus } from "@/db/schema";
import { db } from "@/global/db";

const BATCH_SIZE = 500;
// Tag sync inserts a tag before linking it; the grace period keeps a tag that is still being linked.
const GRACE_HOURS = 24;

const AliasTag = alias(Tag, "alias_tag");

/**
 * Deletes CANDIDATE tags nothing uses any more: no post or media link and no alias pointing at them.
 * ACTIVE tags are kept even when empty, since users create them ahead of use and merges keep them as aliases.
 */
export async function sweepOrphanTags(): Promise<{ sweptCount: number }> {
    const cutoff = Temporal.Now.instant().subtract({ hours: GRACE_HOURS });
    let sweptCount = 0;

    while (true) {
        const orphans = db
            .select({ id: Tag.id })
            .from(Tag)
            .where(
                and(
                    eq(Tag.status, TagStatus.CANDIDATE),
                    lt(Tag.create_time, cutoff),
                    notExists(db.select({ id: PostTag.id }).from(PostTag).where(eq(PostTag.tag_id, Tag.id))),
                    notExists(db.select({ id: MediaTag.id }).from(MediaTag).where(eq(MediaTag.tag_id, Tag.id))),
                    notExists(db.select({ id: AliasTag.id }).from(AliasTag).where(eq(AliasTag.canonical_tag_id, Tag.id))),
                ),
            )
            .limit(BATCH_SIZE);
        const swept = await db.delete(Tag).where(inArray(Tag.id, orphans)).returning({ id: Tag.id });

        sweptCount += swept.length;
        if (swept.length < BATCH_SIZE) return { sweptCount };
    }
}
