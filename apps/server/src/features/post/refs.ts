import { and, eq, inArray, sql } from "drizzle-orm";
import { PostRef, PostRefKind, type PostSource } from "@/db/schema";
import { db, type Transaction } from "@/global/db";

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

/**
 * Of the given context posts, the ones no post saved by the user reaches any more. Posts in `ignoredAnchors` do not
 * count as anchors, as when they are about to leave the library.
 */
export async function contextWithoutAnchor(tx: Transaction, postIds: string[], ignoredAnchors: string[] = []): Promise<string[]> {
    if (postIds.length === 0) return [];
    const counted = ignoredAnchors.length > 0 ? sql`AND a.id NOT IN ${ignoredAnchors}` : sql``;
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
            AND NOT EXISTS (SELECT 1 FROM walk w JOIN post a ON a.id = w.id WHERE w.start_id = c.id AND NOT a.is_context ${counted})
    `);
    return result.rows.map((row) => row.id);
}

/*
 * Display (docs/content_model.zh-Hans.md "4.1 展示：按引用类型和方向分别查"). Each kind is walked in its own direction
 * only: references the post makes go one level out, except REPLY, which climbs the parent chain; replies come in only
 * as the same author's thread. Walking both ways at will would bring out unrelated posts, such as every other post
 * that quotes the same hot post. A target counts as in the library when a live post outside the trash has its
 * `(library_id, source, eid)`, context or not.
 */

/** A post the context names: in the library (`post_id`), or known only by the reference. */
export type ContextTarget = {
    source: PostSource;
    eid: string;
    url: string | null;
    post_id: string | null;
};

export interface PostContextRefs {
    quotes: ContextTarget[];
    question: ContextTarget | null;
    root: ContextTarget | null;
    /** Nearest first, up to and including the first target not in the library, or the first post without a REPLY. */
    parents: ContextTarget[];
    /** The same author's replies below the post, in order. */
    thread: string[];
}

/** How far the parent chain and the thread are followed; far beyond any real conversation, it only bounds bad data. */
const MAX_CONVERSATION_DEPTH = 200;

export async function loadPostContextRefs(postId: string): Promise<PostContextRefs> {
    const [outbound, parents, thread] = await Promise.all([outboundTargets(postId), parentChain(postId), sameAuthorThread(postId)]);
    const ofKind = (kind: PostRefKind): ContextTarget[] =>
        outbound
            .filter((row) => row.kind === kind)
            .map((row) => ({ source: row.source, eid: row.eid, url: row.url, post_id: row.post_id }));
    return {
        quotes: ofKind(PostRefKind.QUOTE),
        question: ofKind(PostRefKind.ANSWER_OF)[0] ?? null,
        root: ofKind(PostRefKind.REPLY_ROOT)[0] ?? null,
        parents,
        thread,
    };
}

async function outboundTargets(postId: string) {
    const result = await db.execute<ContextTarget & { kind: PostRefKind }>(sql`
        SELECT r.kind, r.target_source AS source, r.target_eid AS eid, r.target_url AS url, t.id AS post_id
        FROM post_ref r
        LEFT JOIN post t ON t.library_id = r.library_id AND t.source = r.target_source AND t.eid = r.target_eid
            AND t.delete_status = 'ACTIVE' AND t.recycle_time IS NULL
        WHERE r.post_id = ${postId} AND r.kind IN ('QUOTE', 'ANSWER_OF', 'REPLY_ROOT')
        ORDER BY r.id
    `);
    return result.rows;
}

/**
 * Climbs REPLY one parent per hop (the first the import sent). It stops after the first target not in the library, and
 * at a saved post that sends no REPLY, such as a quoted tweet that only names its root.
 */
async function parentChain(postId: string): Promise<ContextTarget[]> {
    const result = await db.execute<ContextTarget & { is_cycle: boolean }>(sql`
        WITH RECURSIVE up(depth, source, eid, url, post_id) AS (
            SELECT 0, NULL::post_source, NULL::text, NULL::text, ${postId}::uuid
            UNION ALL
            SELECT u.depth + 1, nxt.source, nxt.eid, nxt.url, nxt.post_id FROM up u
            CROSS JOIN LATERAL (
                SELECT r.target_source AS source, r.target_eid AS eid, r.target_url AS url, t.id AS post_id
                FROM post_ref r
                LEFT JOIN post t ON t.library_id = r.library_id AND t.source = r.target_source AND t.eid = r.target_eid
                    AND t.delete_status = 'ACTIVE' AND t.recycle_time IS NULL
                WHERE r.post_id = u.post_id AND r.kind = 'REPLY'
                ORDER BY r.id
                LIMIT 1
            ) nxt
            WHERE u.post_id IS NOT NULL AND u.depth < ${MAX_CONVERSATION_DEPTH}
        ) CYCLE post_id SET is_cycle USING path
        SELECT source, eid, url, post_id, is_cycle FROM up WHERE depth > 0 ORDER BY depth
    `);
    // A cycle shows up as a post seen again; the chain ends before it.
    const end = result.rows.findIndex((row) => row.is_cycle);
    return (end === -1 ? result.rows : result.rows.slice(0, end)).map((row) => ({
        source: row.source,
        eid: row.eid,
        url: row.url,
        post_id: row.post_id,
    }));
}

/**
 * Follows replies down while each is by the author of the post it replies to, checked at every hop: the author's
 * replies under someone else's comment are not part of the thread. Where the author replied to one post twice, the
 * thread goes on with the earlier reply.
 */
async function sameAuthorThread(postId: string): Promise<string[]> {
    const result = await db.execute<{ id: string; is_cycle: boolean }>(sql`
        WITH RECURSIVE down(depth, id) AS (
            SELECT 0, ${postId}::uuid
            UNION ALL
            SELECT d.depth + 1, nxt.id FROM down d
            JOIN post cur ON cur.id = d.id
            CROSS JOIN LATERAL (
                SELECT x.id FROM post_ref r
                JOIN post x ON x.id = r.post_id
                WHERE r.library_id = cur.library_id AND r.target_source = cur.source AND r.target_eid = cur.eid
                    AND r.kind = 'REPLY'
                    AND x.delete_status = 'ACTIVE' AND x.recycle_time IS NULL
                    AND x.source = cur.source AND x.author_external_id <> '' AND x.author_external_id = cur.author_external_id
                ORDER BY coalesce(x.published_time, x.create_time), x.id
                LIMIT 1
            ) nxt
            WHERE d.depth < ${MAX_CONVERSATION_DEPTH}
        ) CYCLE id SET is_cycle USING path
        SELECT id, is_cycle FROM down WHERE depth > 0 ORDER BY depth
    `);
    const end = result.rows.findIndex((row) => row.is_cycle);
    return (end === -1 ? result.rows : result.rows.slice(0, end)).map((row) => row.id);
}
