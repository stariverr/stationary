import { Context, Hono } from "hono";
import { postOnBoard } from "@/features/post/board";
import { db } from "@/global/db";
import * as v from "valibot";
import { error, success } from "@/lib/response";
import { Code } from "@/lib/code";
import { AuthEnv, ownedLibrary, requireAuth } from "@/lib/auth/middleware";
import {
    Media,
    Post,
    File as DbFile,
    FileStatus,
    DeleteStatus,
    PostSource,
    Author,
    MediaType,
    PostTag,
    Tag,
    TagStatus,
    SourceErrorKind,
    SyncStatus,
    EntityType,
    Rating,
} from "@/db/schema";
import { and, eq, ilike, SQL, count, asc, desc, sql, isNull, inArray, lte, exists, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { containsPattern } from "@/lib/utils/like";
import { PostService, PostServiceError } from "@/features/post/post-service";
import { deletePost, restorePost, trashPost } from "@/features/post/lifecycle";
import { assertPostAccess, PostAccessError } from "@/features/post/access";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { toIsoTimestamp, FormTimestampSchema } from "@/lib/utils/time";
import { validate } from "@/lib/validation/validator";
import { MediaService } from "@/features/media/queries";
import { loadPreviewImages, NO_PREVIEWS, type PreviewImages } from "@/features/media/preview";
import { CreatePostSchema } from "@/features/post/schema";
import { CreatePostError, createPost } from "@/features/post/create-post";
import { loadPostErrorKinds } from "@/features/media/source-rows";
import {
    clearRating,
    loadRatings,
    minRatingFilter,
    MinRatingQuerySchema,
    ratingJoinCondition,
    ratingOrderBy,
    RatingTargetNotFoundError,
    RatingValueSchema,
    setRating,
} from "@/features/rating/rating-service";
import { noteKeywordFilter } from "@/features/note/note-service";
import { noteRoutes } from "./notes";

const router = new Hono<AuthEnv>();
/** Posts the board lists: live and saved by the user, not only as context. */
const boardPostFilter = and(eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time), postOnBoard);
const activeMediaFilter = and(eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time));

export const PostListRequestBodySchema = v.object({
    library_id: v.pipe(v.string(), v.uuid()),
    page: v.optional(
        v.pipe(
            v.unknown(),
            v.transform((val) => (val === "" || val === undefined ? undefined : Number(val))),
            v.optional(v.pipe(v.number(), v.integer(), v.minValue(1, "Page must be 1 or greater."))),
        ),
    ),
    count: v.optional(
        v.pipe(
            v.unknown(),
            v.transform((val) => (val === "" || val === undefined ? undefined : Number(val))),
            v.optional(
                v.pipe(
                    v.number(),
                    v.integer(),
                    v.minValue(10, "Count must be 10 or greater."),
                    v.maxValue(100, "Count must be 100 or less."),
                ),
            ),
        ),
    ),
    keyword: v.optional(v.string()),
    source: v.optional(v.enum(PostSource)),
    sort_by: v.optional(v.picklist(["import_time", "published_time", "rating"])),
    sort_order: v.optional(v.picklist(["asc", "desc"])),
    author_ids: v.optional(v.string()),
    media_type: v.optional(v.enum(MediaType)),
    tag_ids: v.optional(v.string()),
    sync_status: v.optional(v.enum(SyncStatus)),
    /** Only posts the caller rated at least this many stars. */
    min_rating: MinRatingQuerySchema,
});

// Post List - Cover-only media hydration (no primary content track queries)
router.get("/list", requireAuth, validate("query", PostListRequestBodySchema), async (c) => {
    const user = c.get("user");
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    const query = c.req.valid("query");
    const page = query.page ?? 1;
    let pageSize = query.count ?? 20;
    if (pageSize > 100) {
        pageSize = 100;
    }
    const offset = (page - 1) * pageSize;

    const {
        keyword,
        source,
        sort_by,
        sort_order,
        author_ids: authorIdsStr,
        media_type: mediaType,
        tag_ids: tagIdsStr,
        library_id,
        sync_status,
        min_rating,
    } = query;
    const sortBy = sort_by ?? "published_time";
    const sortOrder = sort_order ?? "desc";

    if (!(await ownedLibrary(c, user.id, library_id))) {
        return c.json(error(Code.NOT_FOUND, "Library not found"), 404);
    }

    const where: SQL[] = [eq(Post.library_id, library_id)];

    if (keyword) {
        where.push(or(ilike(Post.title, containsPattern(keyword)), noteKeywordFilter(EntityType.POST, Post.id, keyword))!);
    }
    if (source) {
        where.push(eq(Post.source, source));
    }
    if (sync_status) {
        where.push(eq(Post.sync_status, sync_status));
    }
    if (min_rating) {
        where.push(minRatingFilter(user.id, EntityType.POST, Post.id, min_rating));
    }
    if (authorIdsStr) {
        const authorIds = authorIdsStr.split(",").filter((id) => id.trim().length > 0);
        if (authorIds.length > 0) {
            where.push(inArray(Post.author_id, authorIds));
        }
    }
    if (tagIdsStr) {
        const tagIds = tagIdsStr.split(",").filter((id) => id.trim().length > 0);
        if (tagIds.length > 0) {
            where.push(
                exists(
                    db
                        .select()
                        .from(PostTag)
                        .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
                        .where(and(eq(PostTag.post_id, Post.id), or(inArray(Tag.id, tagIds), inArray(Tag.canonical_tag_id, tagIds)))),
                ),
            );
        }
    }
    if (mediaType) {
        where.push(
            exists(
                db
                    .select()
                    .from(Media)
                    .where(
                        and(
                            eq(Media.post_id, Post.id),
                            eq(Media.type, mediaType),
                            eq(Media.delete_status, DeleteStatus.ACTIVE),
                            isNull(Media.recycle_time),
                        ),
                    ),
            ),
        );
    }

    const orderByExprs: SQL[] =
        sortBy === "rating"
            ? [ratingOrderBy(sortOrder), desc(Post.create_time), desc(Post.id)]
            : [
                  sortOrder === "asc"
                      ? asc(sortBy === "import_time" ? Post.create_time : sql`coalesce(${Post.published_time}, ${Post.create_time})`)
                      : desc(sortBy === "import_time" ? Post.create_time : sql`coalesce(${Post.published_time}, ${Post.create_time})`),
                  sortOrder === "asc" ? asc(Post.id) : desc(Post.id),
              ];

    const basePostQuery = db
        .select({
            id: Post.id,
            library_id: Post.library_id,
            eid: Post.eid,
            title: Post.title,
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
        .$dynamic();

    if (sortBy === "rating") {
        basePostQuery.leftJoin(Rating, ratingJoinCondition(user.id, EntityType.POST, Post.id));
    }

    const rawPosts = await basePostQuery
        .where(and(boardPostFilter, ...where))
        .orderBy(...orderByExprs)
        .limit(pageSize)
        .offset(offset);

    const postIds = rawPosts.map((p) => p.id);
    const [errorKinds, ratings] = await Promise.all([loadPostErrorKinds(db, postIds), loadRatings(user.id, EntityType.POST, postIds)]);

    type MediaItem = Pick<typeof Media.$inferSelect, "id" | "post_id" | "type" | "sort_order"> & {
        previews: PreviewImages;
        url: string | null;
    };
    const mediaByPostId = new Map<string, MediaItem[]>();

    if (postIds.length > 0) {
        const mediaRows = await db
            .select({
                id: Media.id,
                post_id: Media.post_id,
                type: Media.type,
                sort_order: Media.sort_order,
            })
            .from(Media)
            .where(and(inArray(Media.post_id, postIds), lte(Media.sort_order, 3), activeMediaFilter))
            .orderBy(asc(Media.sort_order));

        const allMediaIds = mediaRows.map((mr) => mr.id);
        const [previewsByMediaId, mainUrls] = await Promise.all([loadPreviewImages(allMediaIds), MediaService.getMainUrls(mediaRows)]);

        for (const row of mediaRows) {
            if (!row.post_id) continue;

            const previews = previewsByMediaId.get(row.id) ?? NO_PREVIEWS;

            let mediaList = mediaByPostId.get(row.post_id);
            if (!mediaList) {
                mediaList = [];
                mediaByPostId.set(row.post_id, mediaList);
            }

            mediaList.push({
                id: row.id,
                post_id: row.post_id,
                type: row.type,
                sort_order: row.sort_order,
                previews,
                url: mainUrls.get(row.id) ?? null,
            });
        }
    }

    const postTagsMap = new Map<string, string[]>();
    if (postIds.length > 0) {
        const allTags = await db
            .select({
                post_id: PostTag.post_id,
                tag_name: Tag.name,
            })
            .from(PostTag)
            .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
            .where(and(inArray(PostTag.post_id, postIds), eq(Tag.status, TagStatus.ACTIVE)))
            .orderBy(asc(PostTag.id));

        for (const row of allTags) {
            let tags = postTagsMap.get(row.post_id);
            if (!tags) {
                tags = [];
                postTagsMap.set(row.post_id, tags);
            }
            tags.push(row.tag_name);
        }
    }

    const posts = rawPosts.map((post) => {
        const postMedia = mediaByPostId.get(post.id) || [];
        const type: "MULTI_MEDIA" | "TEXT" = postMedia.length > 0 ? "MULTI_MEDIA" : "TEXT";
        const postTags = postTagsMap.get(post.id) || [];
        return {
            id: post.id,
            library_id: post.library_id,
            type: type,
            title: post.title,
            source: post.source,
            tags: postTags,
            author_name: post.author_name,
            author_avatar_url: buildCdnUrl(post.author_avatar_bucket, post.author_avatar_path),
            create_time: toIsoTimestamp(post.create_time),
            published_time: toIsoTimestamp(post.published_time),
            sync_status: post.sync_status,
            error_kind: errorKinds.get(post.id) ?? null,
            rating: ratings.get(post.id) ?? null,
            media: postMedia,
        };
    });

    const total = await db
        .select({ total: count() })
        .from(Post)
        .where(and(boardPostFilter, ...where));

    return c.json(
        success(Code.SUCCESS, {
            list: posts,
            total: total[0]?.total ?? 0,
        }),
    );
});

const PostAuthorsQuerySchema = v.object({
    library_id: v.pipe(v.string(), v.uuid()),
    keyword: v.optional(v.string()),
    author_ids: v.optional(v.string()),
    platform: v.optional(v.enum(PostSource)),
});

router.get("/authors", requireAuth, validate("query", PostAuthorsQuerySchema), async (c) => {
    const user = c.get("user");
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    const { library_id, keyword, author_ids, platform } = c.req.valid("query");

    if (!(await ownedLibrary(c, user.id, library_id))) {
        return c.json(error(Code.NOT_FOUND, "Library not found"), 404);
    }

    const whereClause: SQL[] = [
        eq(Author.library_id, library_id),
        eq(Post.library_id, library_id),
        eq(Post.delete_status, DeleteStatus.ACTIVE),
        isNull(Post.recycle_time),
        postOnBoard,
        eq(Author.delete_status, DeleteStatus.ACTIVE),
    ];

    if (keyword) {
        whereClause.push(ilike(Author.nickname, containsPattern(keyword)));
    }

    if (author_ids) {
        const ids = author_ids.split(",").filter((id) => id.trim().length > 0);
        if (ids.length > 0) {
            whereClause.push(inArray(Author.id, ids));
        }
    }

    if (platform) {
        whereClause.push(eq(Author.platform, platform));
    }

    const authorList = await db
        .select({
            id: Author.id,
            nickname: Author.nickname,
            platform: Author.platform,
            avatar_file_id: Author.avatar_file_id,
            avatar_bucket: DbFile.bucket,
            avatar_path: DbFile.path,
        })
        .from(Author)
        .innerJoin(Post, eq(Post.author_id, Author.id))
        .leftJoin(DbFile, and(eq(Author.avatar_file_id, DbFile.id), eq(DbFile.status, FileStatus.ACTIVE)))
        .where(and(...whereClause))
        .groupBy(Author.id, Author.nickname, Author.platform, Author.avatar_file_id, DbFile.bucket, DbFile.path)
        .orderBy(asc(Author.nickname))
        .limit(50);

    const result = authorList.map((auth) => ({
        id: auth.id,
        nickname: auth.nickname,
        platform: auth.platform,
        avatar_url: auth.avatar_path ? buildCdnUrl(auth.avatar_bucket, auth.avatar_path) : null,
    }));

    return c.json(success(Code.SUCCESS, result));
});

const PostIdParamSchema = v.object({
    id: v.pipe(v.string(), v.uuid("Invalid post ID format")),
});

const PostMediaRemoveParamSchema = v.object({
    id: v.pipe(v.string(), v.uuid("Invalid post ID format")),
    mediaId: v.pipe(v.string(), v.uuid("Invalid media ID format")),
});

export const PostDetailResponseBodySchema = v.object({
    id: v.optional(v.pipe(v.string(), v.uuid())),
    library_id: v.optional(v.pipe(v.string(), v.uuid())),
    source: v.optional(v.string()),
    eid: v.optional(v.string()),
    title: v.optional(v.nullable(v.string())),
    description: v.optional(v.nullable(v.string())),
    tags: v.optional(v.nullable(v.array(v.string()))),
    author_name: v.optional(v.nullable(v.string())),
    author_avatar_url: v.optional(v.nullable(v.string())),
    author_external_id: v.optional(v.nullable(v.string())),
    create_time: v.optional(v.string()),
    published_time: v.optional(v.nullable(v.string())),
    media_count: v.optional(v.number()),
    type: v.optional(v.picklist(["TEXT", "MULTI_MEDIA"])),
    url: v.optional(v.nullable(v.string())),
    sync_status: v.optional(v.string()),
    /** The kind that sums up the errors of its media (docs/ingest.md "Repairs and views"). */
    error_kind: v.nullable(v.enum(SourceErrorKind)),
    /** The caller's own rating, 1–5, or null when unrated. */
    rating: v.nullable(RatingValueSchema),
});

router.get("/detail/:id", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const id = c.req.valid("param").id;
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;
    const postData = access.post!;
    const user = c.get("user")!;

    const authorAvatarFile = alias(DbFile, "author_avatar_file");
    const avatarRows = await db
        .select({
            author_avatar_bucket: authorAvatarFile.bucket,
            author_avatar_path: authorAvatarFile.path,
        })
        .from(Post)
        .leftJoin(Author, and(eq(Post.author_id, Author.id), eq(Author.delete_status, DeleteStatus.ACTIVE)))
        .leftJoin(authorAvatarFile, and(eq(Author.avatar_file_id, authorAvatarFile.id), eq(authorAvatarFile.status, FileStatus.ACTIVE)))
        .where(eq(Post.id, id))
        .limit(1);

    const avatar = avatarRows[0];

    const postTagsList = await db
        .select({ name: Tag.name })
        .from(PostTag)
        .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
        .where(and(eq(PostTag.post_id, id), eq(Tag.status, TagStatus.ACTIVE)))
        .orderBy(asc(PostTag.id));
    const postTags = postTagsList.map((pt) => pt.name);
    const [errorKinds, ratings] = await Promise.all([loadPostErrorKinds(db, [id]), loadRatings(user.id, EntityType.POST, [id])]);

    const result: v.InferOutput<typeof PostDetailResponseBodySchema> = {
        id: postData.id,
        library_id: postData.library_id,
        source: postData.source,
        eid: postData.eid,
        title: postData.title,
        description: postData.description,
        tags: postTags,
        author_name: postData.author_name,
        author_avatar_url: avatar ? buildCdnUrl(avatar.author_avatar_bucket, avatar.author_avatar_path) : null,
        author_external_id: postData.author_external_id,
        create_time: toIsoTimestamp(postData.create_time) ?? undefined,
        published_time: toIsoTimestamp(postData.published_time),
        media_count: postData.media_count,
        type: (postData.media_count ?? 0) > 0 ? "MULTI_MEDIA" : "TEXT",
        sync_status: postData.sync_status,
        error_kind: errorKinds.get(id) ?? null,
        rating: ratings.get(id) ?? null,
        url: postData.url,
    };

    return c.json(success(Code.SUCCESS, result));
});

const PostMediaListQuerySchema = v.object({
    page: v.optional(
        v.pipe(
            v.unknown(),
            v.transform((val) => (val === undefined ? 1 : Number(val))),
            v.pipe(v.number(), v.integer(), v.minValue(1)),
        ),
        1,
    ),
    limit: v.optional(
        v.pipe(
            v.unknown(),
            v.transform((val) => (val === undefined ? 50 : Number(val))),
            v.pipe(v.number(), v.integer(), v.minValue(1)),
        ),
        50,
    ),
    keyword: v.optional(v.string()),
    type: v.optional(v.picklist([MediaType.IMAGE, MediaType.VIDEO, MediaType.LIVE_PHOTO, MediaType.AUDIO, MediaType.PDF])),
});

// Detail route for media under a post
router.get("/:id/media", requireAuth, validate("param", PostIdParamSchema), validate("query", PostMediaListQuerySchema), async (c) => {
    const postId = c.req.valid("param").id;
    const { page, limit, keyword, type } = c.req.valid("query");

    const access = await checkPostAccess(c, postId, true);
    if (access.errorResponse) return access.errorResponse;
    const post = access.post!;

    const conditions: SQL[] = [eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)];

    if (post.recycle_time !== null) {
        conditions.push(or(isNull(Media.recycle_time), eq(Media.recycle_time, post.recycle_time))!);
    } else {
        conditions.push(isNull(Media.recycle_time));
    }

    if (type) {
        conditions.push(eq(Media.type, type));
    }
    if (keyword) {
        conditions.push(ilike(Media.title, containsPattern(keyword)));
    }

    const totalResult = await db
        .select({ count: count() })
        .from(Media)
        .where(and(...conditions));
    const total = totalResult[0].count;

    const offset = (page - 1) * limit;

    const finalRows = await db
        .select()
        .from(Media)
        .where(and(...conditions))
        .orderBy(asc(Media.sort_order), asc(Media.id))
        .limit(limit)
        .offset(offset);

    const totalPages = Math.ceil(total / limit);

    const mediaIds = finalRows.map((media) => media.id);
    const [details, ratings] = await Promise.all([
        MediaService.getDetails(finalRows, offset),
        loadRatings(c.get("user")!.id, EntityType.MEDIA, mediaIds),
    ]);
    const mediaList = details.map((media) => ({ ...media, rating: ratings.get(media.id) ?? null }));

    return c.json(
        success(Code.SUCCESS, {
            list: mediaList,
            page,
            limit,
            total,
            total_pages: totalPages,
        }),
    );
});

router.post("/trash/:id", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");

    const access = await checkPostAccess(c, id);
    if (access.errorResponse) return access.errorResponse;

    const result = await trashPost(id);
    if (result.postUpdated === 0) {
        return c.json(error(Code.NOT_FOUND, "Post not found"), 404);
    }

    return c.json(success(Code.SUCCESS, result));
});

router.post("/restore/:id", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");

    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;

    const result = await restorePost(id);
    if (result.postUpdated === 0) {
        return c.json(error(Code.NOT_FOUND, "Post not found"), 404);
    }

    return c.json(success(Code.SUCCESS, result));
});

router.post("/delete/:id", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");

    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;
    if (access.post!.recycle_time === null) {
        return c.json(error(Code.NOT_IN_TRASH, "Move the post to the trash before deleting it"), 409);
    }

    const result = await deletePost(id);
    if (result.postUpdated === 0) {
        return c.json(error(Code.NOT_FOUND, "Post not found"), 404);
    }

    return c.json(success(Code.SUCCESS, result));
});

const SetRatingSchema = v.object({ value: RatingValueSchema });

router.post("/:id/rating", requireAuth, validate("param", PostIdParamSchema), validate("json", SetRatingSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { value } = c.req.valid("json");

    const access = await checkPostAccess(c, id);
    if (access.errorResponse) return access.errorResponse;

    try {
        const rating = await setRating(c.get("user")!.id, EntityType.POST, id, value);
        return c.json(success(Code.SUCCESS, { rating }));
    } catch (cause) {
        if (!(cause instanceof RatingTargetNotFoundError)) throw cause;
        return c.json(error(Code.NOT_FOUND, cause.message), 404);
    }
});

router.post("/:id/rating/delete", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");

    const access = await checkPostAccess(c, id);
    if (access.errorResponse) return access.errorResponse;

    await clearRating(c.get("user")!.id, EntityType.POST, id);
    return c.json(success(Code.SUCCESS, { rating: null }));
});

router.route(
    "/:id/notes",
    noteRoutes(EntityType.POST, async (c, id) => (await checkPostAccess(c, id)).errorResponse),
);

async function checkPostAccess(
    c: Context<AuthEnv>,
    postId: string,
    allowRecycled = false,
): Promise<{ post: typeof Post.$inferSelect; errorResponse: null } | { post: null; errorResponse: Response }> {
    const user = c.get("user");
    if (!user) {
        return {
            post: null,
            errorResponse: c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401),
        };
    }

    try {
        const post = await assertPostAccess(
            postId,
            {
                ownerId: user.id,
            },
            { allowRecycled },
        );
        return { post, errorResponse: null };
    } catch (cause) {
        if (!(cause instanceof PostAccessError)) throw cause;

        return { post: null, errorResponse: c.json(error(Code.NOT_FOUND, cause.message), 404) };
    }
}

const PostUpdateInfoSchema = v.pipe(
    v.object({
        title: v.optional(v.pipe(v.string(), v.nonEmpty("Title cannot be empty"))),
        description: v.optional(v.string()),
        published_time: FormTimestampSchema,
        url: v.optional(v.nullable(v.union([v.pipe(v.string(), v.url()), v.literal("")]))),
    }),
    v.check((data) => Object.keys(data).length > 0, "At least one field must be provided for update"),
);

function handlePostServiceError(c: Context<AuthEnv>, cause: unknown): Response {
    if (!(cause instanceof PostServiceError)) throw cause;

    if (cause.kind === "NOT_FOUND") {
        return c.json(error(Code.NOT_FOUND, cause.message), 404);
    }
    return c.json(error(Code.INVALID_PARAMETER, cause.message), 400);
}

router.post("/update-info/:id", requireAuth, validate("param", PostIdParamSchema), validate("json", PostUpdateInfoSchema), async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");

    const access = await checkPostAccess(c, id);
    if (access.errorResponse) return access.errorResponse;

    try {
        const updated = await PostService.updateInfo(id, body);
        return c.json(success(Code.SUCCESS, updated));
    } catch (cause) {
        return handlePostServiceError(c, cause);
    }
});

const PostReplaceTagsSchema = v.object({
    tag_ids: v.array(v.pipe(v.string(), v.uuid())),
});

router.post("/:id/tags/replace", requireAuth, validate("param", PostIdParamSchema), validate("json", PostReplaceTagsSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { tag_ids } = c.req.valid("json");

    const access = await checkPostAccess(c, id);
    if (!access.post || access.errorResponse) return access.errorResponse;
    const post = access.post;

    try {
        const resolvedTagIds = await PostService.replaceTags(id, post.library_id, tag_ids);
        return c.json(success(Code.SUCCESS, { tag_ids: resolvedTagIds }));
    } catch (cause) {
        return handlePostServiceError(c, cause);
    }
});

const PostAttachMediaSchema = v.object({
    media_ids: v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.minLength(1, "media_ids must contain at least one ID")),
});

router.post("/:id/bind_media", requireAuth, validate("param", PostIdParamSchema), validate("json", PostAttachMediaSchema), async (c) => {
    const { id } = c.req.valid("param");
    const { media_ids } = c.req.valid("json");

    const access = await checkPostAccess(c, id);
    if (access.errorResponse) return access.errorResponse;
    const post = access.post!;

    try {
        const result = await PostService.bindMedia(id, post.library_id, media_ids);
        return c.json(success(Code.SUCCESS, result));
    } catch (cause) {
        return handlePostServiceError(c, cause);
    }
});

const PostReorderMediaSchema = v.object({
    media_ids: v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.minLength(1, "media_ids must contain at least one ID")),
});

router.post(
    "/:id/media/reorder",
    requireAuth,
    validate("param", PostIdParamSchema),
    validate("json", PostReorderMediaSchema),
    async (c) => {
        const { id } = c.req.valid("param");
        const { media_ids } = c.req.valid("json");

        const access = await checkPostAccess(c, id);
        if (access.errorResponse) return access.errorResponse;

        try {
            const result = await PostService.reorderMedia(id, media_ids);
            return c.json(success(Code.SUCCESS, result));
        } catch (cause) {
            return handlePostServiceError(c, cause);
        }
    },
);

router.post("/:id/media/:mediaId/remove", requireAuth, validate("param", PostMediaRemoveParamSchema), async (c) => {
    const { id, mediaId } = c.req.valid("param");

    const access = await checkPostAccess(c, id);
    if (access.errorResponse) return access.errorResponse;

    try {
        const result = await PostService.unbindMedia(id, mediaId);
        return c.json(success(Code.SUCCESS, result));
    } catch (cause) {
        return handlePostServiceError(c, cause);
    }
});

router.post("/create", requireAuth, validate("json", CreatePostSchema), async (c) => {
    const body = c.req.valid("json");
    const user = c.get("user");
    if (!user) {
        return c.json(error(Code.UNAUTHORIZED, "Unauthorized"), 401);
    }

    try {
        const result = await createPost(body, { ownerId: user.id });
        return c.json(success(Code.SUCCESS, { post_id: result.postId }));
    } catch (e) {
        if (!(e instanceof CreatePostError)) throw e;

        if (e.kind === "NOT_FOUND") {
            return c.json(error(Code.NOT_FOUND, e.message), 404);
        }
        if (e.kind === "CONFLICT") {
            return c.json(error(Code.ALREADY_EXISTS, e.message), 409);
        }
        return c.json(error(Code.INVALID_PARAMETER, e.message), 400);
    }
});

export default router;
