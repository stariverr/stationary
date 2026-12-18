import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { Author, DeleteStatus, EntityType, File as DbFile, FileStatus, Media, Post, PostTag, Tag, TagStatus } from "@/db/schema";
import { loadPreviewImages, NO_PREVIEWS } from "@/features/media/preview";
import { MediaService } from "@/features/media/queries";
import { loadPostErrorKinds } from "@/features/media/source-rows";
import { loadRatings } from "@/features/rating/rating-service";
import { loadCovers, type PostCoverView } from "./cover";
import { db } from "@/global/db";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { toIsoTimestamp } from "@/lib/utils/time";
import type { MediaType, PostKind, PostSource, SourceErrorKind, SyncStatus } from "@/db/schema";
import type { PreviewImages } from "@/features/media/preview";

export interface PostSummaryMedia {
    id: string;
    post_id: string;
    type: MediaType;
    sort_order: number;
    previews: PreviewImages;
    url: string | null;
}

/** The summary shape of a post: board cards and the context of a post (docs/content_model.zh-Hans.md "4.1"). */
export interface PostSummary {
    id: string;
    library_id: string;
    type: "MULTI_MEDIA" | "TEXT";
    /** What the post is on its platform, which decides its layout (docs/external_api.contract.md "Post kinds"). */
    kind: PostKind;
    title: string;
    /**
     * The start of the description as plain text, which a text card shows: never Markdown syntax
     * (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"); null when the description has no text.
     */
    excerpt: string | null;
    source: PostSource;
    tags: string[];
    author_name: string;
    author_avatar_url: string | null;
    create_time: string | null;
    published_time: string | null;
    sync_status: SyncStatus;
    error_kind: SourceErrorKind | null;
    rating: number | null;
    /** The first few media, in order. */
    media: PostSummaryMedia[];
    /** The post's own cover, whose previews Board cards show first; null when it has none. The detail shows the same. */
    cover: PostCoverView | null;
    /**
     * For a post with neither a cover nor media of its own, the previews of its first quoted post's first media; null
     * otherwise (docs/content_model.zh-Hans.md "4.4 展示规则").
     */
    quote_cover: PreviewImages | null;
    /** What the post replies to, for a post with a REPLY reference; null otherwise. */
    reply_to: PostReplyTo | null;
}

/**
 * The line a reply's card shows above its text (docs/content_model.zh-Hans.md "4.4 展示规则"). Each part is null
 * when that post is not in the library.
 */
export interface PostReplyTo {
    /** The display name of the author of the post it replies to, as the card's author row shows it. */
    author_name: string | null;
    /** The title of the conversation's root, unless the root is the post it replies to. */
    root_title: string | null;
}

/** How many media a summary carries, for the card's cover and hover preview. */
const SUMMARY_MEDIA_LIMIT = 4;

const activeMediaFilter = and(eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time));

/**
 * The summaries of the given posts, in the order given, as the caller sees them (their own ratings). Posts that are
 * not found are left out. Board cards and the context of a post both render these.
 */
export async function loadPostSummaries(userId: string, postIds: readonly string[]): Promise<PostSummary[]> {
    if (postIds.length === 0) return [];
    const ids = [...new Set(postIds)];

    const rows = await db
        .select({
            id: Post.id,
            library_id: Post.library_id,
            kind: Post.kind,
            title: Post.title,
            // Never the description: a body can run to hundreds of thousands of characters, so lists read the excerpt
            // written with it (docs/content_model.zh-Hans.md "4.1").
            excerpt: Post.excerpt,
            source: Post.source,
            author_name: Post.author_name,
            create_time: Post.create_time,
            published_time: Post.published_time,
            sync_status: Post.sync_status,
            author_avatar_bucket: DbFile.bucket,
            author_avatar_path: DbFile.path,
        })
        .from(Post)
        .leftJoin(Author, and(eq(Post.author_id, Author.id), eq(Author.delete_status, DeleteStatus.ACTIVE)))
        .leftJoin(DbFile, and(eq(Author.avatar_file_id, DbFile.id), eq(DbFile.status, FileStatus.ACTIVE)))
        .where(inArray(Post.id, ids));

    const [errorKinds, ratings, mediaByPost, tagsByPost, covers] = await Promise.all([
        loadPostErrorKinds(db, ids),
        loadRatings(userId, EntityType.POST, ids),
        loadSummaryMedia(ids),
        loadTagNames(ids),
        loadCovers(ids),
    ]);
    // A quoted post's media stands in only for a post that has neither a cover nor media of its own.
    const [quoteCovers, replies] = await Promise.all([
        loadQuoteCovers(ids.filter((id) => !covers.has(id) && !mediaByPost.has(id))),
        loadReplyTo(ids),
    ]);

    const byId = new Map(
        rows.map((post): [string, PostSummary] => {
            const media = mediaByPost.get(post.id) ?? [];
            return [
                post.id,
                {
                    id: post.id,
                    library_id: post.library_id,
                    type: media.length > 0 ? "MULTI_MEDIA" : "TEXT",
                    kind: post.kind,
                    title: post.title,
                    // Empty means no text; null means it is not filled in yet (see `fillMissingExcerpts`).
                    excerpt: post.excerpt || null,
                    source: post.source,
                    tags: tagsByPost.get(post.id) ?? [],
                    author_name: post.author_name,
                    author_avatar_url: buildCdnUrl(post.author_avatar_bucket, post.author_avatar_path),
                    create_time: toIsoTimestamp(post.create_time),
                    published_time: toIsoTimestamp(post.published_time),
                    sync_status: post.sync_status,
                    error_kind: errorKinds.get(post.id) ?? null,
                    rating: ratings.get(post.id) ?? null,
                    media,
                    cover: covers.get(post.id) ?? null,
                    quote_cover: quoteCovers.get(post.id) ?? null,
                    reply_to: replies.get(post.id) ?? null,
                },
            ];
        }),
    );
    return postIds.flatMap((id) => byId.get(id) ?? []);
}

async function loadSummaryMedia(postIds: string[]): Promise<Map<string, PostSummaryMedia[]>> {
    const mediaRows = await db
        .select({ id: Media.id, post_id: Media.post_id, type: Media.type, sort_order: Media.sort_order })
        .from(Media)
        .where(and(inArray(Media.post_id, postIds), lte(Media.sort_order, SUMMARY_MEDIA_LIMIT - 1), activeMediaFilter))
        .orderBy(asc(Media.sort_order));

    const [previewsByMediaId, mainUrls] = await Promise.all([
        loadPreviewImages(mediaRows.map((row) => row.id)),
        MediaService.getMainUrls(mediaRows),
    ]);

    const result = new Map<string, PostSummaryMedia[]>();
    for (const row of mediaRows) {
        if (!row.post_id) continue;
        let list = result.get(row.post_id);
        if (!list) {
            list = [];
            result.set(row.post_id, list);
        }
        list.push({
            id: row.id,
            post_id: row.post_id,
            type: row.type,
            sort_order: row.sort_order,
            previews: previewsByMediaId.get(row.id) ?? NO_PREVIEWS,
            url: mainUrls.get(row.id) ?? null,
        });
    }
    return result;
}

async function loadTagNames(postIds: string[]): Promise<Map<string, string[]>> {
    const rows = await db
        .select({ post_id: PostTag.post_id, tag_name: Tag.name })
        .from(PostTag)
        .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
        .where(and(inArray(PostTag.post_id, postIds), eq(Tag.status, TagStatus.ACTIVE)))
        .orderBy(asc(PostTag.id));

    const result = new Map<string, string[]>();
    for (const row of rows) {
        const tags = result.get(row.post_id) ?? [];
        tags.push(row.tag_name);
        result.set(row.post_id, tags);
    }
    return result;
}

/**
 * The cover a post with neither a cover nor media of its own borrows: the previews of the first media of its first
 * quoted post, when that post is in the library, never that post's own cover (docs/content_model.zh-Hans.md "4.4 展示规则").
 * References keep the order the import sent them in, which their time-ordered ids follow.
 */
async function loadQuoteCovers(postIds: string[]) {
    const result = new Map<string, PreviewImages>();
    if (postIds.length === 0) return result;

    const rows = await db.execute<{ post_id: string; media_id: string }>(sql`
        SELECT q.post_id, m.id AS media_id
        FROM (
            SELECT DISTINCT ON (r.post_id) r.post_id, r.library_id, r.target_source, r.target_eid
            FROM post_ref r
            WHERE r.post_id IN ${postIds} AND r.kind = 'QUOTE'
            ORDER BY r.post_id, r.id
        ) q
        JOIN post t ON t.library_id = q.library_id AND t.source = q.target_source AND t.eid = q.target_eid
            AND t.delete_status = 'ACTIVE' AND t.recycle_time IS NULL
        CROSS JOIN LATERAL (
            SELECT m.id FROM media m
            WHERE m.post_id = t.id AND m.delete_status = 'ACTIVE' AND m.recycle_time IS NULL
            ORDER BY m.sort_order, m.id
            LIMIT 1
        ) m
    `);
    const previews = await loadPreviewImages(rows.rows.map((row) => row.media_id));
    for (const row of rows.rows) {
        const cover = previews.get(row.media_id);
        if (cover) result.set(row.post_id, cover);
    }
    return result;
}

/**
 * What each of the given posts replies to, in one query for the whole page: the author of its parent (the first REPLY
 * the import sent) and the title of its root (the first REPLY_ROOT), each when that post is in the library. A target
 * counts as in the library as the context of a post does: a live post outside the trash with its
 * `(library_id, source, eid)`, context or not. The root is left out when it is the parent itself, which the author
 * already names. Posts without a REPLY are left out: the first post of a thread names no parent, and neither does a
 * post that only names its root, such as a quoted tweet.
 */
async function loadReplyTo(postIds: string[]) {
    const result = new Map<string, PostReplyTo>();
    const rows = await db.execute<{
        post_id: string;
        author_name: string | null;

        root_title: string | null;
    }>(sql`
        SELECT DISTINCT ON (r.post_id) r.post_id, parent.author_name, root.title AS root_title
        FROM post_ref r
        LEFT JOIN post parent ON parent.library_id = r.library_id AND parent.source = r.target_source AND parent.eid = r.target_eid
            AND parent.delete_status = 'ACTIVE' AND parent.recycle_time IS NULL
        LEFT JOIN LATERAL (
            SELECT rr.target_source, rr.target_eid FROM post_ref rr
            WHERE rr.post_id = r.post_id AND rr.kind = 'REPLY_ROOT'
            ORDER BY rr.id
            LIMIT 1
        ) rr ON (rr.target_source, rr.target_eid) <> (r.target_source, r.target_eid)
        LEFT JOIN post root ON root.library_id = r.library_id AND root.source = rr.target_source AND root.eid = rr.target_eid
            AND root.delete_status = 'ACTIVE' AND root.recycle_time IS NULL
        WHERE r.post_id IN ${postIds} AND r.kind = 'REPLY'
        ORDER BY r.post_id, r.id
    `);
    for (const row of rows.rows) {
        // Both columns are NOT NULL in the table; an empty one says as little as a missing post.
        result.set(row.post_id, {
            author_name: row.author_name || null,
            root_title: row.root_title || null,
        });
    }
    return result;
}
