import * as v from "valibot";
import { PostSource, MediaType } from "@/db/schema";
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

/** `GET /post/:id/conversation`: the branches below a root, a page of branches at a time. */
export const PostConversationQuerySchema = v.object({
    page: positiveIntParam(1),
    page_size: positiveIntParam(10, 50),
});

/** A post of a conversation tree: its summary, full text, whether it is context, and the post it replies to. */
export type ConversationPost = PostSummary & { description: string; is_context: boolean; parent_id: string | null };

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
