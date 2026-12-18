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
    SyncStatus,
    EntityType,
    Rating,
} from "@/db/schema";
import { and, eq, ilike, SQL, count, asc, desc, sql, isNull, inArray, exists, or } from "drizzle-orm";
import { containsPattern } from "@/lib/utils/like";
import { PostService, PostServiceError } from "@/features/post/post-service";
import { deletePost, restorePost, trashPost } from "@/features/post/lifecycle";
import { assertPostAccess, PostAccessError } from "@/features/post/access";
import {
    loadConversationReplies,
    loadConversationTree,
    loadPostContextRefs,
    loadQuestionAnswers,
    type ContextTarget,
} from "@/features/post/refs";
import {
    PostAnswersQuerySchema,
    PostConversationQuerySchema,
    PostConversationRepliesQuerySchema,
    PostInlineImageParamSchema,
    type PostAnswersResponse,
    type PostContextNode,
    type PostContextResponse,
    type PostConversationRepliesResponse,
    type PostConversationResponse,
    type PostDetailResponse,
    type PostImageOriginalResponse,
} from "./schemas/post";
import { loadInlineImageOriginalUrl, loadPostBodies } from "@/features/post/post-body";
import { loadPostSummaries } from "@/features/post/summary";
import { loadCoverOriginalUrl } from "@/features/post/cover";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { FormTimestampSchema } from "@/lib/utils/time";
import { validate } from "@/lib/validation/validator";
import { MediaService } from "@/features/media/queries";
import { CreatePostSchema } from "@/features/post/schema";
import { CreatePostError, createPost } from "@/features/post/create-post";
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

    const basePostQuery = db.select({ id: Post.id }).from(Post).$dynamic();

    if (sortBy === "rating") {
        basePostQuery.leftJoin(Rating, ratingJoinCondition(user.id, EntityType.POST, Post.id));
    }

    const pagePosts = await basePostQuery
        .where(and(boardPostFilter, ...where))
        .orderBy(...orderByExprs)
        .limit(pageSize)
        .offset(offset);
    const posts = await loadPostSummaries(
        user.id,
        pagePosts.map((post) => post.id),
    );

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

/**
 * A post's detail: its summary as it is, its body with its inline images, and what only the detail shows
 * (docs/content_model.zh-Hans.md "3.6", "4.1").
 */
router.get("/detail/:id", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const id = c.req.valid("param").id;
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;
    const post = access.post!;
    const user = c.get("user")!;

    const [[summary], bodies] = await Promise.all([loadPostSummaries(user.id, [id]), loadPostBodies([id])]);
    const body = bodies.get(id);
    if (!summary || !body) return c.json(error(Code.NOT_FOUND, "Post not found"), 404);

    const result: PostDetailResponse = {
        ...summary,
        ...body,
        eid: post.eid,
        url: post.url,
        author_external_id: post.author_external_id,
        media_count: post.media_count,
    };
    return c.json(success(Code.SUCCESS, result));
});

/**
 * The posts a post depends on and its same-author thread (docs/content_model.zh-Hans.md "4.1"). Each node is a post in
 * the library (`post`) or one known only by the reference, with `post` null. A reply whose parent chain does not end
 * at the root has a gap between the root and its saved parents.
 *
 * The posts here carry their full text, which the reading layout shows; the board's summaries do not, since a Zhihu
 * answer can run to tens of thousands of characters.
 */
router.get("/:id/context", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;
    const user = c.get("user")!;

    const refs = await loadPostContextRefs(id);
    const targets = [...refs.quotes, refs.question, refs.root, ...refs.parents].filter((target) => target !== null);
    const postIds = [...targets.flatMap((target) => target.post_id ?? []), ...refs.thread];
    const [summaries, bodies] = await Promise.all([loadPostSummaries(user.id, postIds), loadPostBodies(postIds)]);
    const postById = new Map(
        summaries.flatMap((summary) => {
            const body = bodies.get(summary.id);
            return body ? [[summary.id, { ...summary, ...body }] as const] : [];
        }),
    );

    const node = (target: ContextTarget): PostContextNode => ({
        source: target.source,
        eid: target.eid,
        url: target.url,
        post: (target.post_id && postById.get(target.post_id)) || null,
    });

    const result: PostContextResponse = {
        quotes: refs.quotes.map(node),
        question: refs.question && node(refs.question),
        root: refs.root && node(refs.root),
        parents: refs.parents.map(node),
        thread: refs.thread.flatMap((postId) => postById.get(postId) ?? []),
    };
    return c.json(success(Code.SUCCESS, result));
});

/**
 * The other replies saved in the post's conversation (docs/content_model.zh-Hans.md "4.1"), oldest first, as post
 * summaries without the full text: the list points the user at them, and the post opened from it shows the rest. A
 * root can gather any number of saved replies, so the list comes in pages.
 */
router.get(
    "/:id/conversation-replies",
    requireAuth,
    validate("param", PostIdParamSchema),
    validate("query", PostConversationRepliesQuerySchema),
    async (c) => {
        const { id } = c.req.valid("param");
        const { page, page_size } = c.req.valid("query");
        const access = await checkPostAccess(c, id, true);
        if (access.errorResponse) return access.errorResponse;
        const user = c.get("user")!;

        const replies = await loadConversationReplies(id, { page, pageSize: page_size });
        const result: PostConversationRepliesResponse = {
            list: await loadPostSummaries(user.id, replies.ids),
            total: replies.total,
            page,
            page_size,
        };
        return c.json(success(Code.SUCCESS, result));
    },
);

/**
 * The saved answers pointing to a question (docs/content_model.zh-Hans.md "4.1"), oldest first, as post summaries
 * without the full text: a Zhihu answer can run to tens of thousands of characters, so the list shows excerpts and
 * loads the full detail only when expanded or opened.
 */
router.get("/:id/answers", requireAuth, validate("param", PostIdParamSchema), validate("query", PostAnswersQuerySchema), async (c) => {
    const { id } = c.req.valid("param");
    const { page, page_size } = c.req.valid("query");
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;
    const user = c.get("user")!;

    const answers = await loadQuestionAnswers(id, { page, pageSize: page_size });
    const result: PostAnswersResponse = {
        list: await loadPostSummaries(user.id, answers.ids),
        total: answers.total,
        page,
        page_size,
    };
    return c.json(success(Code.SUCCESS, result));
});

/**
 * The whole conversation below a post opened as its root (docs/content_model.zh-Hans.md "4.1"): its branches, a page
 * at a time. Every post carries its full text, since the reading layout reads the conversation in place, and whether
 * it is context, which reads muted.
 */
router.get(
    "/:id/conversation",
    requireAuth,
    validate("param", PostIdParamSchema),
    validate("query", PostConversationQuerySchema),
    async (c) => {
        const { id } = c.req.valid("param");
        const { page, page_size } = c.req.valid("query");
        const access = await checkPostAccess(c, id, true);
        if (access.errorResponse) return access.errorResponse;
        const user = c.get("user")!;

        const tree = await loadConversationTree(id, { page, pageSize: page_size });
        const postIds = tree.branches.flatMap((branch) => branch.posts.map((post) => post.id));
        const [summaries, bodies, rows] = await Promise.all([
            loadPostSummaries(user.id, postIds),
            loadPostBodies(postIds),
            postIds.length > 0 ? db.select({ id: Post.id, is_context: Post.is_context }).from(Post).where(inArray(Post.id, postIds)) : [],
        ]);
        const rowById = new Map(rows.map((row) => [row.id, row]));
        const summaryById = new Map(summaries.map((summary) => [summary.id, summary]));
        const result: PostConversationResponse = {
            list: tree.branches.map((branch) => ({
                gap: branch.gap,
                posts: branch.posts.flatMap((post) => {
                    const summary = summaryById.get(post.id);
                    const body = bodies.get(post.id);
                    const row = rowById.get(post.id);
                    return summary && body && row ? [{ ...summary, ...body, is_context: row.is_context, parent_id: post.parent_id }] : [];
                }),
            })),
            total: tree.total,
            page,
            page_size,
        };
        return c.json(success(Code.SUCCESS, result));
    },
);

/**
 * The saved answers pointing to a question (docs/content_model.zh-Hans.md "4.1"), oldest first, as post summaries
 * without the full text: a Zhihu answer can run to tens of thousands of characters, so the list shows excerpts and
 * loads the full detail only when expanded or opened.
 */
router.get("/:id/answers", requireAuth, validate("param", PostIdParamSchema), validate("query", PostAnswersQuerySchema), async (c) => {
    const { id } = c.req.valid("param");
    const { page, page_size } = c.req.valid("query");
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;
    const user = c.get("user")!;

    const answers = await loadQuestionAnswers(id, { page, pageSize: page_size });
    const result: PostAnswersResponse = {
        list: await loadPostSummaries(user.id, answers.ids),
        total: answers.total,
        page,
        page_size,
    };
    return c.json(success(Code.SUCCESS, result));
});

/**
 * Where an inline image's original loads from, asked only when a reader wants more than its preview: zoomed past it in
 * the lightbox, or the original chosen (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"). The image is the
 * post's, so whoever may read the post may read it, and no one else.
 */
router.get("/:id/inline-image/:eid/original-url", requireAuth, validate("param", PostInlineImageParamSchema), async (c) => {
    const { id, eid } = c.req.valid("param");
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;

    const url = await loadInlineImageOriginalUrl(id, eid);
    if (url === undefined) return c.json(error(Code.NOT_FOUND, "Inline image not found"), 404);
    const result: PostImageOriginalResponse = { url };
    return c.json(success(Code.SUCCESS, result));
});

/**
 * Where a post cover's original loads from, asked only when a reader opens it past its preview
 * (docs/content_model.zh-Hans.md "3.7 Post 封面"). Whoever may read the post may read it, and no one else.
 */
router.get("/:id/cover/original-url", requireAuth, validate("param", PostIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    const access = await checkPostAccess(c, id, true);
    if (access.errorResponse) return access.errorResponse;

    const url = await loadCoverOriginalUrl(id);
    if (url === undefined) return c.json(error(Code.NOT_FOUND, "Post has no cover"), 404);
    const result: PostImageOriginalResponse = { url };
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
