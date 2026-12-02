import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, SQL } from "drizzle-orm";
import { containsPattern } from "@/lib/utils/like";
import { db } from "@/global/db";
import {
    Author,
    DeleteStatus,
    File as DbFile,
    FileStatus,
    Library,
    Media,
    MediaType,
    Post,
    PostSource,
    PostTag,
    Tag,
    TagStatus,
} from "@/db/schema";
import { batchDeletePost, batchRestorePost } from "@/features/post/lifecycle";
import { batchDeleteMedia, batchRestoreMedia } from "@/features/media/lifecycle";
import { loadPreviewImages, NO_PREVIEWS, type PreviewImages } from "@/features/media/preview";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { toIsoTimestamp } from "@/lib/utils/time";

export type TrashFilterType = "all" | "post" | "media";

export interface ListTrashParams {
    libraryId: string;
    type?: TrashFilterType;
    keyword?: string;
    page?: number;
    count?: number;
    sortBy?: "recycle_time";
    sortOrder?: "asc" | "desc";
}

export interface TrashPostItem {
    item_type: "post";
    id: string;
    library_id: string;
    eid: string;
    title: string;
    description: string;
    source: PostSource;
    author_name: string;
    author_avatar_url: string | null;
    create_time: string | null;
    published_time: string | null;
    recycle_time: string | null;
    media_count: number;
    previews: PreviewImages;
    tags: string[];
}

export interface TrashMediaItem {
    item_type: "media";
    id: string;
    library_id: string;
    eid: string;
    title: string | null;
    description: string | null;
    source: PostSource;
    type: MediaType;
    create_time: string | null;
    published_time: string | null;
    recycle_time: string | null;
    previews: PreviewImages;
    url: string | null;
}

export type TrashItem = TrashPostItem | TrashMediaItem;

export class TrashService {
    /**
     * Lists soft-deleted posts and standalone media in the recycle bin.
     */
    static async listTrashItems(params: ListTrashParams): Promise<{ list: TrashItem[]; total: number }> {
        const { libraryId, type = "all", keyword, page = 1, count: pageSize = 20, sortOrder = "desc" } = params;

        const offset = (page - 1) * pageSize;

        // Post query conditions
        const postConditions: SQL[] = [
            eq(Post.library_id, libraryId),
            eq(Post.delete_status, DeleteStatus.ACTIVE),
            isNotNull(Post.recycle_time),
        ];

        // Standalone Media query conditions (only unattached media or media not inside an active/trashed post)
        const mediaConditions: SQL[] = [
            eq(Media.library_id, libraryId),
            eq(Media.delete_status, DeleteStatus.ACTIVE),
            isNotNull(Media.recycle_time),
            isNull(Media.post_id),
        ];

        if (keyword && keyword.trim()) {
            const kw = containsPattern(keyword.trim());
            postConditions.push(or(ilike(Post.title, kw), ilike(Post.description, kw))!);
            mediaConditions.push(or(ilike(Media.title, kw), ilike(Media.description, kw))!);
        }

        if (type === "post") {
            const totalResult = await db
                .select({ count: count() })
                .from(Post)
                .where(and(...postConditions));
            const total = totalResult[0]?.count ?? 0;

            const orderExpr = sortOrder === "asc" ? asc(Post.recycle_time) : desc(Post.recycle_time);

            const postRows = await db
                .select({
                    id: Post.id,
                    library_id: Post.library_id,
                    eid: Post.eid,
                    title: Post.title,
                    description: Post.description,
                    source: Post.source,
                    author_name: Post.author_name,
                    create_time: Post.create_time,
                    published_time: Post.published_time,
                    recycle_time: Post.recycle_time,
                    media_count: Post.media_count,
                    author_avatar_bucket: DbFile.bucket,
                    author_avatar_path: DbFile.path,
                })
                .from(Post)
                .leftJoin(Author, and(eq(Post.author_id, Author.id), eq(Author.delete_status, DeleteStatus.ACTIVE)))
                .leftJoin(DbFile, and(eq(Author.avatar_file_id, DbFile.id), eq(DbFile.status, FileStatus.ACTIVE)))
                .where(and(...postConditions))
                .orderBy(orderExpr)
                .limit(pageSize)
                .offset(offset);

            const items = await this.hydratePostItems(postRows);
            return { list: items, total };
        }

        if (type === "media") {
            const totalResult = await db
                .select({ count: count() })
                .from(Media)
                .where(and(...mediaConditions));
            const total = totalResult[0]?.count ?? 0;

            const orderExpr = sortOrder === "asc" ? asc(Media.recycle_time) : desc(Media.recycle_time);

            const mediaRows = await db
                .select({
                    id: Media.id,
                    library_id: Media.library_id,
                    eid: Media.eid,
                    title: Media.title,
                    description: Media.description,
                    source: Media.source,
                    type: Media.type,
                    create_time: Media.create_time,
                    published_time: Media.published_time,
                    recycle_time: Media.recycle_time,
                })
                .from(Media)
                .where(and(...mediaConditions))
                .orderBy(orderExpr)
                .limit(pageSize)
                .offset(offset);

            const items = await this.hydrateMediaItems(mediaRows);
            return { list: items, total };
        }

        // type === "all": Union posts and standalone media
        const [postCountResult, mediaCountResult] = await Promise.all([
            db
                .select({ count: count() })
                .from(Post)
                .where(and(...postConditions)),
            db
                .select({ count: count() })
                .from(Media)
                .where(and(...mediaConditions)),
        ]);
        const total = (postCountResult[0]?.count ?? 0) + (mediaCountResult[0]?.count ?? 0);

        if (total === 0) {
            return { list: [], total: 0 };
        }

        // Fetch IDs and types ordered by recycle_time
        const postSelect = db
            .select({
                id: Post.id,
                item_type: sql<string>`'post'`.as("item_type"),
                recycle_time: Post.recycle_time,
            })
            .from(Post)
            .where(and(...postConditions));

        const mediaSelect = db
            .select({
                id: Media.id,
                item_type: sql<string>`'media'`.as("item_type"),
                recycle_time: Media.recycle_time,
            })
            .from(Media)
            .where(and(...mediaConditions));

        const unionQuery = postSelect.unionAll(mediaSelect);
        const orderDirection = sortOrder === "asc" ? sql`asc` : sql`desc`;

        const pagedRows = await db
            .select()
            .from(unionQuery.as("trash_items"))
            .orderBy(sql`recycle_time ${orderDirection}`)
            .limit(pageSize)
            .offset(offset);

        const postIds = pagedRows.filter((r) => r.item_type === "post").map((r) => r.id);
        const mediaIds = pagedRows.filter((r) => r.item_type === "media").map((r) => r.id);

        const [postsData, mediaData] = await Promise.all([
            postIds.length > 0
                ? db
                      .select({
                          id: Post.id,
                          library_id: Post.library_id,
                          eid: Post.eid,
                          title: Post.title,
                          description: Post.description,
                          source: Post.source,
                          author_name: Post.author_name,
                          create_time: Post.create_time,
                          published_time: Post.published_time,
                          recycle_time: Post.recycle_time,
                          media_count: Post.media_count,
                          author_avatar_bucket: DbFile.bucket,
                          author_avatar_path: DbFile.path,
                      })
                      .from(Post)
                      .leftJoin(Author, and(eq(Post.author_id, Author.id), eq(Author.delete_status, DeleteStatus.ACTIVE)))
                      .leftJoin(DbFile, and(eq(Author.avatar_file_id, DbFile.id), eq(DbFile.status, FileStatus.ACTIVE)))
                      .where(inArray(Post.id, postIds))
                : Promise.resolve([]),
            mediaIds.length > 0
                ? db
                      .select({
                          id: Media.id,
                          library_id: Media.library_id,
                          eid: Media.eid,
                          title: Media.title,
                          description: Media.description,
                          source: Media.source,
                          type: Media.type,
                          create_time: Media.create_time,
                          published_time: Media.published_time,
                          recycle_time: Media.recycle_time,
                      })
                      .from(Media)
                      .where(inArray(Media.id, mediaIds))
                : Promise.resolve([]),
        ]);

        const [hydratedPosts, hydratedMedia] = await Promise.all([this.hydratePostItems(postsData), this.hydrateMediaItems(mediaData)]);

        const postMap = new Map(hydratedPosts.map((p) => [p.id, p]));
        const mediaMap = new Map(hydratedMedia.map((m) => [m.id, m]));

        const combinedList: TrashItem[] = [];
        for (const row of pagedRows) {
            if (row.item_type === "post") {
                const item = postMap.get(row.id);
                if (item) combinedList.push(item);
            } else {
                const item = mediaMap.get(row.id);
                if (item) combinedList.push(item);
            }
        }

        return { list: combinedList, total };
    }

    /**
     * Batch restores posts and media from recycle bin. Only media in the trash on their own count; those of a post in
     * the trash come back with it.
     */
    static async batchRestore(params: {
        library: typeof Library.$inferSelect;
        postIds?: string[];
        mediaIds?: string[];
    }): Promise<{ restored_posts: number; restored_media: number }> {
        const { library, postIds = [], mediaIds = [] } = params;
        const libraryId = library.id;

        let restoredPosts = 0;
        let restoredMedia = 0;

        if (postIds.length > 0) {
            const validPosts = await db
                .select({ id: Post.id })
                .from(Post)
                .where(
                    and(
                        inArray(Post.id, postIds),
                        eq(Post.library_id, libraryId),
                        eq(Post.delete_status, DeleteStatus.ACTIVE),
                        isNotNull(Post.recycle_time),
                    ),
                );

            if (validPosts.length > 0) {
                const validPostIds = validPosts.map((p) => p.id);
                const res = await batchRestorePost(validPostIds);
                restoredPosts = res.postUpdated;
            }
        }

        if (mediaIds.length > 0) {
            const validMedia = await db
                .select({ id: Media.id })
                .from(Media)
                .where(
                    and(
                        inArray(Media.id, mediaIds),
                        eq(Media.library_id, libraryId),
                        eq(Media.delete_status, DeleteStatus.ACTIVE),
                        isNotNull(Media.recycle_time),
                        isNull(Media.post_id),
                    ),
                );

            if (validMedia.length > 0) {
                const res = await batchRestoreMedia(validMedia.map((m) => m.id));
                restoredMedia = res.mediaUpdated;
            }
        }

        return { restored_posts: restoredPosts, restored_media: restoredMedia };
    }

    /**
     * Batch permanently deletes posts and media from recycle bin.
     */
    static async batchDelete(params: {
        libraryId: string;
        postIds?: string[];
        mediaIds?: string[];
    }): Promise<{ deleted_posts: number; deleted_media: number }> {
        const { libraryId, postIds = [], mediaIds = [] } = params;

        let deletedPosts = 0;
        let deletedMedia = 0;

        if (postIds.length > 0) {
            const validPosts = await db
                .select({ id: Post.id })
                .from(Post)
                .where(
                    and(
                        inArray(Post.id, postIds),
                        eq(Post.library_id, libraryId),
                        eq(Post.delete_status, DeleteStatus.ACTIVE),
                        isNotNull(Post.recycle_time),
                    ),
                );

            if (validPosts.length > 0) {
                const res = await batchDeletePost(validPosts.map((p) => p.id));
                deletedPosts = res.postUpdated;
            }
        }

        if (mediaIds.length > 0) {
            const validMedia = await db
                .select({ id: Media.id })
                .from(Media)
                .where(
                    and(
                        inArray(Media.id, mediaIds),
                        eq(Media.library_id, libraryId),
                        eq(Media.delete_status, DeleteStatus.ACTIVE),
                        isNotNull(Media.recycle_time),
                        isNull(Media.post_id),
                    ),
                );

            if (validMedia.length > 0) {
                const res = await batchDeleteMedia(validMedia.map((m) => m.id));
                deletedMedia = res.mediaUpdated;
            }
        }

        return { deleted_posts: deletedPosts, deleted_media: deletedMedia };
    }

    /**
     * Empties all trashed posts and media in a library permanently.
     */
    static async emptyTrash(libraryId: string): Promise<{ deleted_posts: number; deleted_media: number }> {
        const trashedPosts = await db
            .select({ id: Post.id })
            .from(Post)
            .where(and(eq(Post.library_id, libraryId), eq(Post.delete_status, DeleteStatus.ACTIVE), isNotNull(Post.recycle_time)));

        let deletedPosts = 0;
        if (trashedPosts.length > 0) {
            const res = await batchDeletePost(trashedPosts.map((p) => p.id));
            deletedPosts = res.postUpdated;
        }

        const trashedMedia = await db
            .select({ id: Media.id })
            .from(Media)
            .where(
                and(
                    eq(Media.library_id, libraryId),
                    eq(Media.delete_status, DeleteStatus.ACTIVE),
                    isNotNull(Media.recycle_time),
                    isNull(Media.post_id),
                ),
            );

        let deletedMedia = 0;
        if (trashedMedia.length > 0) {
            const res = await batchDeleteMedia(trashedMedia.map((m) => m.id));
            deletedMedia = res.mediaUpdated;
        }

        return { deleted_posts: deletedPosts, deleted_media: deletedMedia };
    }

    /**
     * Helper to hydrate post items with previews and tags.
     */
    private static async hydratePostItems(
        posts: Array<{
            id: string;
            library_id: string;
            eid: string;
            title: string;
            description: string;
            source: PostSource;
            author_name: string;
            create_time: Temporal.Instant;
            published_time: Temporal.Instant | null;
            recycle_time: Temporal.Instant | null;
            media_count: number;
            author_avatar_bucket: string | null;
            author_avatar_path: string | null;
        }>,
    ): Promise<TrashPostItem[]> {
        if (posts.length === 0) return [];

        const postIds = posts.map((p) => p.id);

        // The media of each post, for its previews
        const mediaRows = await db
            .select({
                id: Media.id,
                post_id: Media.post_id,
                type: Media.type,
                sort_order: Media.sort_order,
            })
            .from(Media)
            .where(and(inArray(Media.post_id, postIds), eq(Media.delete_status, DeleteStatus.ACTIVE)))
            .orderBy(asc(Media.sort_order));

        const allMediaIds = mediaRows.map((mr) => mr.id);
        const previewsByMediaId = await loadPreviewImages(allMediaIds);

        // A post shows the previews of its first media that has any.
        const previewsByPostId = new Map<string, PreviewImages>();
        for (const mr of mediaRows) {
            if (!mr.post_id || previewsByPostId.has(mr.post_id)) continue;
            const previews = previewsByMediaId.get(mr.id);
            if (previews && (previews.small || previews.medium || previews.large)) previewsByPostId.set(mr.post_id, previews);
        }

        // Fetch active tags
        const tagRows = await db
            .select({
                post_id: PostTag.post_id,
                tag_name: Tag.name,
            })
            .from(PostTag)
            .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
            .where(and(inArray(PostTag.post_id, postIds), eq(Tag.status, TagStatus.ACTIVE)))
            .orderBy(asc(PostTag.id));

        const tagsByPostId = new Map<string, string[]>();
        for (const tr of tagRows) {
            let list = tagsByPostId.get(tr.post_id);
            if (!list) {
                list = [];
                tagsByPostId.set(tr.post_id, list);
            }
            list.push(tr.tag_name);
        }

        return posts.map((p) => ({
            item_type: "post",
            id: p.id,
            library_id: p.library_id,
            eid: p.eid,
            title: p.title,
            description: p.description,
            source: p.source,
            author_name: p.author_name,
            author_avatar_url: buildCdnUrl(p.author_avatar_bucket, p.author_avatar_path),
            create_time: toIsoTimestamp(p.create_time),
            published_time: toIsoTimestamp(p.published_time),
            recycle_time: toIsoTimestamp(p.recycle_time),
            media_count: p.media_count,
            previews: previewsByPostId.get(p.id) ?? NO_PREVIEWS,
            tags: tagsByPostId.get(p.id) || [],
        }));
    }

    /**
     * Helper to hydrate standalone media items with their previews.
     */
    private static async hydrateMediaItems(
        mediaList: Array<{
            id: string;
            library_id: string;
            eid: string;
            title: string;
            description: string;
            source: PostSource;
            type: MediaType;
            create_time: Temporal.Instant;
            published_time: Temporal.Instant | null;
            recycle_time: Temporal.Instant | null;
        }>,
    ): Promise<TrashMediaItem[]> {
        if (mediaList.length === 0) return [];

        const mediaIds = mediaList.map((m) => m.id);
        const previewsByMediaId = await loadPreviewImages(mediaIds);

        return mediaList.map((m) => ({
            item_type: "media",
            id: m.id,
            library_id: m.library_id,
            eid: m.eid,
            title: m.title,
            description: m.description,
            source: m.source,
            type: m.type,
            create_time: toIsoTimestamp(m.create_time),
            published_time: toIsoTimestamp(m.published_time),
            recycle_time: toIsoTimestamp(m.recycle_time),
            previews: previewsByMediaId.get(m.id) ?? NO_PREVIEWS,
            url: null,
        }));
    }
}
