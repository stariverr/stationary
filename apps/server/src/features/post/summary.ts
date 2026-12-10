import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { Author, DeleteStatus, EntityType, File as DbFile, FileStatus, Media, Post, PostTag, Tag, TagStatus } from "@/db/schema";
import { loadPreviewImages, NO_PREVIEWS } from "@/features/media/preview";
import { MediaService } from "@/features/media/queries";
import { loadPostErrorKinds } from "@/features/media/source-rows";
import { loadRatings } from "@/features/rating/rating-service";
import { db } from "@/global/db";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { toIsoTimestamp } from "@/lib/utils/time";
import type { MediaType, PostSource, SourceErrorKind, SyncStatus } from "@/db/schema";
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
    title: string;
    /** The post's text in full: a text-only card and a post read in the column of another show it. */
    description: string;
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
    /** For a post without media of its own, the previews of its first quoted post's cover; null otherwise. */
    quote_cover: PreviewImages | null;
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
            title: Post.title,
            description: Post.description,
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

    const [errorKinds, ratings, mediaByPost, tagsByPost] = await Promise.all([
        loadPostErrorKinds(db, ids),
        loadRatings(userId, EntityType.POST, ids),
        loadSummaryMedia(ids),
        loadTagNames(ids),
    ]);
    const quoteCovers = await loadQuoteCovers(ids.filter((id) => !mediaByPost.has(id)));

    const byId = new Map(
        rows.map((post): [string, PostSummary] => {
            const media = mediaByPost.get(post.id) ?? [];
            return [
                post.id,
                {
                    id: post.id,
                    library_id: post.library_id,
                    type: media.length > 0 ? "MULTI_MEDIA" : "TEXT",
                    title: post.title,
                    description: post.description,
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
                    quote_cover: quoteCovers.get(post.id) ?? null,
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
 * The cover a post without media of its own borrows: the previews of the first media of its first quoted post, when
 * that post is in the library (docs/content_model.zh-Hans.md "4.4 展示规则"). References keep the order the import
 * sent them in, which their time-ordered ids follow.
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
