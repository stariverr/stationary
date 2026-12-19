import * as v from "valibot";
import { PostSource, MediaType } from "@/db/schema";
import { INLINE_IMAGE_EID } from "@stationary/markdown";
import type { PostBody } from "@/features/post/post-body";
import type { PostSummary } from "@/features/post/summary";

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
    sort_by: v.optional(v.picklist(["import_time", "published_time"])),
    sort_order: v.optional(v.picklist(["asc", "desc"])),
    author_ids: v.optional(v.string()),
    media_type: v.optional(v.enum(MediaType)),
    tag_ids: v.optional(v.string()),
});

export const PostAuthorsQuerySchema = v.object({
    library_id: v.pipe(v.string(), v.uuid()),
});

export const PostDetailRequestPathParamSchema = v.object({
    id: v.pipe(v.string(), v.uuid()),
});

export const PostMediaListQuerySchema = v.object({
    library_id: v.pipe(v.string(), v.uuid()),
});

export const PostMediaListParamSchema = v.object({
    id: v.pipe(v.string(), v.uuid()),
});

export const PostUpdateInfoSchema = v.pipe(
    v.object({
        title: v.optional(v.string()),
        description: v.optional(v.string()),
        author_name: v.optional(v.string()),
        author_external_id: v.optional(v.nullable(v.string())),
        author_avatar_file_id: v.optional(v.nullable(v.pipe(v.string(), v.uuid()))),
        published_time: v.optional(v.nullable(v.string())),
        url: v.optional(v.nullable(v.string())),
    }),
    v.check((data) => Object.keys(data).length > 0, "At least one field must be provided for update"),
);

export const PostReplaceTagsSchema = v.object({
    tags: v.array(v.string()),
});

export const PostAttachMediaSchema = v.object({
    media_ids: v.array(v.pipe(v.string(), v.uuid())),
});

export const PostReorderMediaSchema = v.object({
    media_orders: v.array(
        v.object({
            media_id: v.pipe(v.string(), v.uuid()),
            sort_order: v.pipe(v.number(), v.integer(), v.minValue(0)),
        }),
    ),
});

/** A positive integer query parameter, absent or empty for its default. */
const positiveIntParam = (fallback: number, max?: number) =>
    v.optional(
        v.pipe(
            v.unknown(),
            v.transform((val) => (val === undefined || val === "" ? fallback : Number(val))),
            max === undefined
                ? v.pipe(v.number(), v.integer(), v.minValue(1))
                : v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max)),
        ),
        fallback,
    );

/** `GET /post/:id/conversation-replies`: the other saved replies in the post's conversation, a page at a time. */
export const PostConversationRepliesQuerySchema = v.object({
    page: positiveIntParam(1),
    page_size: positiveIntParam(20, 100),
});

/** The response of `GET /post/:id/conversation-replies`: post summaries, oldest first. */
export interface PostConversationRepliesResponse {
    list: PostSummary[];
    total: number;
    page: number;
    page_size: number;
}

/** `GET /post/:id/answers`: the saved answers pointing to a question, a page at a time. */
export const PostAnswersQuerySchema = v.object({
    page: positiveIntParam(1),
    page_size: positiveIntParam(20, 100),
});

/** The response of `GET /post/:id/answers`: post summaries, oldest first. */
export interface PostAnswersResponse {
    list: PostSummary[];
    total: number;
    page: number;
    page_size: number;
}

/** `GET /post/:id/conversation`: the branches below a root, a page of branches at a time. */
export const PostConversationQuerySchema = v.object({
    page: positiveIntParam(1),
    page_size: positiveIntParam(10, 50),
});

/** A post read in place: its summary and its body, which the reading layout shows (docs/content_model.zh-Hans.md "4.1"). */
export type PostWithBody = PostSummary & PostBody;

/** The response of `GET /post/detail/:id`: the summary, unchanged, with the body and what only the detail shows. */
export type PostDetailResponse = PostWithBody & {
    eid: string;
    url: string | null;
    author_external_id: string | null;
    media_count: number;
};

/** A post the context of another names: in the library (`post`), or known only by the reference (`post` null). */
export interface PostContextNode {
    source: string;
    eid: string;
    url: string | null;
    post: PostWithBody | null;
}

/** The response of `GET /post/:id/context`: the posts a post depends on and its same-author thread. */
export interface PostContextResponse {
    quotes: PostContextNode[];
    question: PostContextNode | null;
    root: PostContextNode | null;
    /** Nearest first, up to the first post not in the library or the first without a parent. */
    parents: PostContextNode[];
    thread: PostWithBody[];
}

/** A post of a conversation tree: its summary and body, whether it is context, and the post it replies to. */
export type ConversationPost = PostWithBody & { is_context: boolean; parent_id: string | null };

/**
 * The response of `GET /post/:id/conversation`: branches oldest first, each behind a gap or not, its posts in reading
 * order. `parent_id` is null for a branch's first posts, which hang below the root or its gap.
 */
export interface PostConversationResponse {
    list: { gap: { url: string | null } | null; posts: ConversationPost[] }[];
    total: number;
    page: number;
    page_size: number;
}

export const PostInlineImageParamSchema = v.object({
    id: v.pipe(v.string(), v.uuid()),
    eid: v.pipe(v.string(), v.regex(INLINE_IMAGE_EID)),
});

/**
 * The response of `GET /post/:id/inline-image/:eid/original-url` and `GET /post/:id/cover/original-url`: where an
 * image's original loads from, null while it is not downloaded. No other response carries an original: readers ask
 * for it only to show more than a preview (docs/content_model.zh-Hans.md "3.6", "3.7").
 */
export interface PostImageOriginalResponse {
    url: string | null;
}
