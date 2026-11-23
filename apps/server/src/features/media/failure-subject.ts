/**
 * How the pipelines whose subject is a media name a failed one on the jobs page (docs/failure_handling.zh-Hans.md,
 * 9.2): its title, and for one without a title its type, its place in its post and the post's title.
 */
import { sql } from "drizzle-orm";
import { Media, Post, type MediaType } from "@/db/schema";

/**
 * Columns to select for a failed media from a query that left-joins Post on Media.post_id. They are aliased, so they
 * stay distinct when the query is a subquery that also selects another `id` or `title`.
 */
export const failedMediaColumns = () => ({
    label: sql<string | null>`${Media.title}`.as("failed_media_title"),
    mediaType: sql<MediaType>`${Media.type}`.as("failed_media_type"),
    sortOrder: sql<number>`${Media.sort_order}`.as("failed_media_sort_order"),
    postId: sql<string | null>`${Post.id}`.as("failed_post_id"),
    postUrl: sql<string | null>`${Post.url}`.as("failed_post_url"),
    postTitle: sql<string | null>`${Post.title}`.as("failed_post_title"),
});

interface FailedMediaRow {
    label: string | null;
    mediaType: MediaType;
    sortOrder: number;
    postId: string | null;
    postUrl: string | null;
    postTitle: string | null;
}

/** The naming fields of a pipeline failure, from a row selected with `failedMediaColumns`. */
export function failedMediaSubject(row: FailedMediaRow) {
    return {
        label: row.label,
        media: { type: row.mediaType, position: row.sortOrder + 1 },
        post: row.postId ? { id: row.postId, url: row.postUrl || null, title: row.postTitle || null } : null,
    };
}
