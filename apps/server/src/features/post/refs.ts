import { and, eq, inArray, sql } from "drizzle-orm";
import { PostRef, type PostRefKind, type PostSource } from "@/db/schema";
import type { Transaction } from "@/global/db";

export interface PostRefInput {
    kind: PostRefKind;
    platform: PostSource;
    external_id: string;
    url?: string | null;
}

/**
 * Writes the references a post sends with an import (docs/external_api.contract.md "Context posts and references").
 * A full import replaces them with the ones sent; a partial one only adds, since partial data may lack some
 * (docs/content_model.zh-Hans.md "3.1").
 */
export async function syncPostRefs(tx: Transaction, input: { libraryId: string; postId: string; refs: PostRefInput[]; partial: boolean }) {
    const { libraryId, postId, refs, partial } = input;

    if (!partial) {
        const kept = refs.map((ref) => sql`(${ref.kind}::post_ref_kind, ${ref.platform}::post_source, ${ref.external_id})`);
        await tx
            .delete(PostRef)
            .where(
                and(
                    eq(PostRef.post_id, postId),
                    kept.length > 0
                        ? sql`(${PostRef.kind}, ${PostRef.target_source}, ${PostRef.target_eid}) NOT IN (${sql.join(kept, sql`, `)})`
                        : undefined,
                ),
            );
    }

    if (refs.length === 0) return;

    const rows = refs.map((ref) => ({
        library_id: libraryId,
        post_id: postId,
        kind: ref.kind,
        target_source: ref.platform,
        target_eid: ref.external_id,
        target_url: ref.url || null,
    }));
    await tx
        .insert(PostRef)
        .values(rows)
        .onConflictDoUpdate({
            target: [PostRef.post_id, PostRef.kind, PostRef.target_source, PostRef.target_eid],
            // A partial import adds what is missing and leaves the rest as it was.
            set: partial
                ? { target_url: sql`coalesce(${PostRef.target_url}, excluded.target_url)` }
                : { target_url: sql`excluded.target_url` },
        });
}

/** Deletes the references the given posts make, as they are deleted for good (docs/content_model.zh-Hans.md "4.3"). */
export async function deletePostRefs(tx: Transaction, postIds: string[]) {
    if (postIds.length === 0) return;
    await tx.delete(PostRef).where(inArray(PostRef.post_id, postIds));
}

/*
 * Anchors (docs/content_model.zh-Hans.md "4.2 锚帖与孤儿清理"). A context post is kept while a post saved by the
 * user reaches it in two legs: first down what hangs below the anchor (answers to it, the same author's replies to it),
 * then along what the posts depend on (any reference). The walk never returns from the second leg to the first, and
 * it only passes through context posts. Walking both ways at will would let a branch borrow the anchor of a sibling
 * branch through a shared root, so the branch could never be deleted.
 *
 * Targets join on `(library_id, source, eid)` of live posts, which the partial unique index on `post` serves. A
 * recursive UNION drops rows it has already produced, which ends the walk on cycles.
 */

/** Context posts the given posts reach as anchors: the ones that may lose their anchor when these go. */
export async function contextReachedFrom(tx: Transaction, postIds: string[]): Promise<string[]> {
    if (postIds.length === 0) return [];
    const result = await tx.execute<{ id: string }>(sql`
        WITH RECURSIVE walk(id, leg) AS (
            SELECT p.id, 1 FROM post p WHERE p.id IN ${postIds}
            UNION
            SELECT nxt.id, nxt.leg FROM walk w
            JOIN post cur ON cur.id = w.id
            CROSS JOIN LATERAL (
                SELECT x.id, 1 AS leg FROM post_ref r JOIN post x ON x.id = r.post_id
                WHERE w.leg = 1 AND r.library_id = cur.library_id AND r.target_source = cur.source AND r.target_eid = cur.eid
                    AND (r.kind = 'ANSWER_OF'
                        OR (r.kind = 'REPLY' AND x.source = cur.source AND x.author_external_id <> '' AND x.author_external_id = cur.author_external_id))
                UNION ALL
                SELECT t.id, 2 FROM post_ref r
                JOIN post t ON t.library_id = r.library_id AND t.source = r.target_source AND t.eid = r.target_eid AND t.delete_status = 'ACTIVE'
                WHERE r.post_id = cur.id
            ) nxt
            JOIN post n ON n.id = nxt.id
            WHERE n.is_context AND n.delete_status = 'ACTIVE'
        )
        SELECT DISTINCT id FROM walk WHERE id NOT IN ${postIds}
    `);
    return result.rows.map((row) => row.id);
}

/** Of the given context posts, the ones no post saved by the user reaches any more. */
export async function contextWithoutAnchor(tx: Transaction, postIds: string[]): Promise<string[]> {
    if (postIds.length === 0) return [];
    // The same walk run backwards from each post: the second leg reversed (what depends on it), then the first
    // reversed (what it hangs below), stopping at the first post that is not context.
    const result = await tx.execute<{ id: string }>(sql`
        WITH RECURSIVE walk(start_id, id, leg) AS (
            SELECT p.id, p.id, 2 FROM post p WHERE p.id IN ${postIds}
            UNION
            SELECT w.start_id, nxt.id, nxt.leg FROM walk w
            JOIN post cur ON cur.id = w.id
            CROSS JOIN LATERAL (
                SELECT y.id, 2 AS leg FROM post_ref r JOIN post y ON y.id = r.post_id
                WHERE w.leg = 2 AND r.library_id = cur.library_id AND r.target_source = cur.source AND r.target_eid = cur.eid
                UNION ALL
                SELECT t.id, 1 FROM post_ref r
                JOIN post t ON t.library_id = r.library_id AND t.source = r.target_source AND t.eid = r.target_eid AND t.delete_status = 'ACTIVE'
                WHERE r.post_id = cur.id
                    AND (r.kind = 'ANSWER_OF'
                        OR (r.kind = 'REPLY' AND t.source = cur.source AND t.author_external_id <> '' AND t.author_external_id = cur.author_external_id))
            ) nxt
            JOIN post n ON n.id = nxt.id
            WHERE cur.is_context AND n.delete_status = 'ACTIVE'
        )
        SELECT c.id FROM post c
        WHERE c.id IN ${postIds} AND c.is_context AND c.delete_status = 'ACTIVE'
            AND NOT EXISTS (SELECT 1 FROM walk w JOIN post a ON a.id = w.id WHERE w.start_id = c.id AND NOT a.is_context)
    `);
    return result.rows.map((row) => row.id);
}
