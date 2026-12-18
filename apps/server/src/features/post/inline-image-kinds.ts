/**
 * The `inline_image` kinds of `download` and `preview` (docs/job_queue.md "Subject kinds"): the images a post's
 * Markdown description shows inline (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"). One run per image;
 * their owner is the post, the only row a transaction writing them locks.
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
    DeleteStatus,
    File as DbFile,
    FileStatus,
    InlineImage,
    InlineImagePreview,
    InlineImagePreviewSize,
    MediaType,
    Post,
    SyncStatus,
} from "@/db/schema";
import type { DownloadKind, SourceRow } from "@/features/ingest/download-kinds";
import type { Owners } from "@/features/media/composition";
import type { PreviewKind } from "@/features/media/preview-kinds";
import { probeBitmap } from "@/features/media/probe";
import { failedSource, needsDownload, NO_SOURCE_ERROR } from "@/features/media/source-rows";
import { db, type DbClient } from "@/global/db";
import { Aspect } from "@/infra/queue/pipelines";
import { newestFirst } from "@/infra/queue/kinds";
import type { PipelineFailure } from "@/infra/queue/types";
import { INLINE_IMAGE_PROFILES, INLINE_IMAGE_RECIPE_VERSION } from "@/lib/utils/preview_profiles";
import { bodyImageRefs } from "./body-images";

/** Posts that are neither deleted nor in the trash; the images of other posts are left alone. */
const livePost = and(eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time))!;

interface InlineImageRow extends SourceRow {
    readonly post_id: string;
}

const ofPosts = async (client: DbClient, { postIds = [] }: Owners, which: "all" | "pending") => {
    if (postIds.length === 0) return [];
    const rows = await client
        .select({ id: InlineImage.id })
        .from(InlineImage)
        .where(and(inArray(InlineImage.post_id, [...postIds]), which === "pending" ? needsDownload(InlineImage) : undefined))
        .orderBy(asc(InlineImage.id));
    return rows.map((row) => row.id);
};

interface FailedImage {
    subjectId: string;
    eid: string;
    error: string | null;
    time: Temporal.Instant | null;
    kind?: string | null;
    postId: string;
    postUrl: string | null;
    postTitle: string | null;
}

/**
 * Names failed images for the jobs page by their post and their place in its description, read from the description
 * once per post: rows exist only for the images it references, in the order it first does.
 */
async function nameFailedImages(rows: readonly FailedImage[]): Promise<PipelineFailure[]> {
    const postIds = [...new Set(rows.map((row) => row.postId))];
    const posts =
        postIds.length === 0
            ? []
            : await db
                  .select({ id: Post.id, description: Post.description, format: Post.format })
                  .from(Post)
                  .where(inArray(Post.id, postIds));
    const order = new Map<string, string[]>();
    for (const post of posts) order.set(post.id, [...(await bodyImageRefs(post.description, post.format))]);
    return rows.map((row) => {
        const position = (order.get(row.postId) ?? []).indexOf(row.eid) + 1;
        return {
            subjectKind: "inline_image",
            subjectId: row.subjectId,
            label: null,
            error: row.error ?? "",
            time: row.time,
            ...(row.kind === undefined ? {} : { kind: row.kind }),
            inlineImage: { id: row.subjectId, position: position > 0 ? position : null },
            post: { id: row.postId, url: row.postUrl || null, title: row.postTitle || null },
        };
    });
}

const failedImageColumns = {
    subjectId: InlineImage.id,
    eid: InlineImage.eid,
    postId: Post.id,
    postUrl: Post.url,
    postTitle: Post.title,
};

/**
 * An inline image is fetched as it is, checked to be a bitmap, and its size read so readers can reserve its place.
 * Its eid never changes on a row (a description referencing another image gets another row), so the row being there is
 * enough for a fetched file to still belong to it.
 */
export const inlineImageDownloadKind: DownloadKind<InlineImageRow, { width: number; height: number }> = {
    table: InlineImage,
    sourceAspect: Aspect.INLINE_IMAGE_SOURCE,

    async load(id) {
        const [row] = await db
            .select({
                id: InlineImage.id,
                post_id: InlineImage.post_id,
                source_urls: InlineImage.source_urls,
                copy_file_id: InlineImage.copy_file_id,
            })
            .from(InlineImage)
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(and(eq(InlineImage.id, id), livePost, needsDownload(InlineImage)))
            .limit(1);
        return row ?? null;
    },

    sameSource: () => undefined,

    owners: (row) => ({ postIds: [row.post_id] }),

    async ownersOf(client, ids) {
        if (ids.length === 0) return { postIds: [] };
        const rows = await client
            .selectDistinct({ postId: InlineImage.post_id })
            .from(InlineImage)
            .where(inArray(InlineImage.id, [...ids]));
        return { postIds: rows.map((row) => row.postId) };
    },

    prepare: (_ctx, _row, file) => probeBitmap(file),

    async commit(tx, row, fileId, { width, height }) {
        await tx
            .update(InlineImage)
            .set({
                file_id: fileId,
                width,
                height,
                copy_file_id: null,
                status: SyncStatus.COMPLETED,
                ...NO_SOURCE_ERROR,
                update_time: Temporal.Now.instant(),
            })
            .where(eq(InlineImage.id, row.id));
        return [{ aspect: Aspect.INLINE_IMAGE_CONTENT, ids: [row.id] }];
    },

    // A failed image has nothing to render; no pipeline waits on it.
    failed: async () => [],

    subjectsOf: ofPosts,

    async scanPage(libraryId, cursor, limit) {
        const rows = await db
            .select({ id: InlineImage.id })
            .from(InlineImage)
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(
                and(
                    eq(InlineImage.library_id, libraryId),
                    livePost,
                    needsDownload(InlineImage),
                    cursor ? gt(InlineImage.id, cursor) : undefined,
                ),
            )
            .orderBy(asc(InlineImage.id))
            .limit(limit);
        return { subjectIds: rows.map((row) => row.id), nextCursor: rows.length === limit ? rows[rows.length - 1]!.id : null };
    },

    async countFailures(libraryIds) {
        if (libraryIds.length === 0) return new Map();
        const rows = await db
            .select({ libraryId: InlineImage.library_id, count: sql<number>`count(*)::int` })
            .from(InlineImage)
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(and(inArray(InlineImage.library_id, [...libraryIds]), livePost, failedSource(InlineImage)))
            .groupBy(InlineImage.library_id);
        return new Map(rows.map((row) => [row.libraryId, row.count]));
    },

    async listFailures(libraryId, limit) {
        const query = db
            .select({
                ...failedImageColumns,
                error: InlineImage.last_error,
                kind: InlineImage.error_kind,
                time: InlineImage.update_time,
            })
            .from(InlineImage)
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(and(eq(InlineImage.library_id, libraryId), livePost, failedSource(InlineImage)))
            .orderBy(desc(InlineImage.update_time), asc(InlineImage.id))
            .$dynamic();
        return nameFailedImages(limit === undefined ? await query : await query.limit(limit));
    },
};

/** Live images failing to render, by library. */
const failedPreviews = (libraryIds: readonly string[]) =>
    and(inArray(InlineImage.library_id, [...libraryIds]), livePost, isNotNull(InlineImagePreview.last_error));

/** An inline image renders its READING preview from its own original; no pipeline reads it. */
export const inlineImagePreviewKind: PreviewKind<InlineImagePreviewSize> = {
    table: InlineImagePreview,
    subject: InlineImagePreview.inline_image_id,
    profiles: INLINE_IMAGE_PROFILES,
    recipeVersion: INLINE_IMAGE_RECIPE_VERSION,
    contentAspect: Aspect.INLINE_IMAGE_CONTENT,
    output: null,

    async sources(client, ids) {
        if (ids.length === 0) return new Map();
        const rows = await client
            .select({ id: InlineImage.id, file: { id: DbFile.id, path: DbFile.path, bucket: DbFile.bucket } })
            .from(InlineImage)
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .leftJoin(DbFile, and(eq(DbFile.id, InlineImage.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
            .where(and(inArray(InlineImage.id, [...ids]), livePost));
        return new Map(
            rows.map(({ id, file }) => [
                id,
                file ? { fileId: file.id, path: file.path, bucket: file.bucket, renderAs: MediaType.IMAGE as const } : null,
            ]),
        );
    },

    async page(libraryId, cursor, limit) {
        const rows = await db
            .select({ id: InlineImage.id })
            .from(InlineImage)
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(and(eq(InlineImage.library_id, libraryId), livePost, cursor ? gt(InlineImage.id, cursor) : undefined))
            .orderBy(asc(InlineImage.id))
            .limit(limit);
        return rows.map((row) => row.id);
    },

    inLibrary: (client, libraryId) =>
        sql`${client.select({ id: InlineImage.id }).from(InlineImage).where(eq(InlineImage.library_id, libraryId))}`,

    subjectsOf: (client, owners) => ofPosts(client, owners, "all"),

    async countFailures(libraryIds) {
        if (libraryIds.length === 0) return new Map();
        const rows = await db
            .select({ libraryId: InlineImage.library_id, count: sql<number>`count(DISTINCT ${InlineImage.id})::int` })
            .from(InlineImagePreview)
            .innerJoin(InlineImage, eq(InlineImage.id, InlineImagePreview.inline_image_id))
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(failedPreviews(libraryIds))
            .groupBy(InlineImage.library_id);
        return new Map(rows.map((row) => [row.libraryId, row.count]));
    },

    async listFailures(libraryId, limit) {
        // One row per image, its latest failure; failed images are few, so they are ordered once named.
        const rows = await db
            .selectDistinctOn([InlineImage.id], {
                ...failedImageColumns,
                error: InlineImagePreview.last_error,
                time: InlineImagePreview.update_time,
            })
            .from(InlineImagePreview)
            .innerJoin(InlineImage, eq(InlineImage.id, InlineImagePreview.inline_image_id))
            .innerJoin(Post, eq(Post.id, InlineImage.post_id))
            .where(failedPreviews([libraryId]))
            .orderBy(InlineImage.id, desc(InlineImagePreview.update_time));
        return newestFirst(await nameFailedImages(rows), limit);
    },
};
