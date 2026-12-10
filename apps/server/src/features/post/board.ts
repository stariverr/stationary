import { eq, sql } from "drizzle-orm";
import { Media, Post } from "@/db/schema";

/**
 * Context posts show only inside the posts that refer to them, never on their own: not on the board, in counts or
 * among the authors (docs/content_model.zh-Hans.md "4.4 展示规则").
 */
export const postOnBoard = eq(Post.is_context, false);

/**
 * The media of a context post were saved to explain another post, not chosen by the user, so they stay out of All
 * Pins and search as well. A subquery, so the filter needs no join to `post`.
 */
export const mediaOnBoard = sql`not exists (select 1 from ${Post} where ${Post.id} = ${Media.post_id} and ${Post.is_context})`;
