import { and, eq, inArray, sql } from "drizzle-orm";
import { Media } from "@/db/schema";
import type { Tx } from "@/global/db";

/**
 * Gives the media of a post the sort orders 0, 1, 2… in the order of `orderedIds`.
 *
 * `media_post_sort_unique` is checked row by row and a partial unique index cannot be deferred, so a single UPDATE that
 * swaps two orders fails with 23505. The first statement moves every row to `-(target + 1)`, below any order in use;
 * the second flips it to `target`. Within each statement every row lands on a value no other row holds.
 */
export async function renumberPostMedia(tx: Tx, postId: string, orderedIds: string[]) {
    if (orderedIds.length === 0) return;

    const rows = and(eq(Media.post_id, postId), inArray(Media.id, orderedIds));
    const targets = orderedIds.map((id, index) => sql`WHEN ${id}::uuid THEN ${-(index + 1)}::integer`);

    await tx
        .update(Media)
        .set({ sort_order: sql`CASE ${Media.id} ${sql.join(targets, sql` `)} END`, update_time: Temporal.Now.instant() })
        .where(rows);
    await tx
        .update(Media)
        .set({ sort_order: sql`-${Media.sort_order} - 1` })
        .where(rows);
}
