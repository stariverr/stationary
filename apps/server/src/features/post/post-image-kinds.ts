/**
 * The images a post owns directly: its inline images and its cover (docs/content_model.zh-Hans.md "3.6 富文本正文与正文
 * 插图", "3.7 Post 封面"). For each table of them this builds its `download` and `preview` kinds (docs/job_queue.md
 * "Subject kinds") and the operations every lifecycle of their post goes through: deleting, moving to another library,
 * copying and the daily sweep of orphans. They share how an image is fetched, checked, rendered, scanned, counted,
 * deleted, moved and copied; each has its own table, aspects, preview sizes and recipe, and names its failures in its
 * own way. One run per image; its owner is the post, the only row a transaction writing it locks.
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
    DeleteStatus,
    File as DbFile,
    FileStatus,
    InlineImage,
    InlineImagePreview,
    MediaType,
    Post,
    PostCover,
    PostCoverPreview,
    SyncStatus,
} from "@/db/schema";
import type { DownloadKind, SourceRow } from "@/features/ingest/download-kinds";
import { lockPosts, type Owners } from "@/features/media/composition";
import type { PreviewKind } from "@/features/media/preview-kinds";
import { probeBitmap } from "@/features/media/probe";
import { failedSource, needsDownload, NO_SOURCE_ERROR } from "@/features/media/source-rows";
import { softDeleteFiles } from "@/features/media/storage";
import { db, isAnyOf, type DbClient, type Transaction } from "@/global/db";
import type { Aspect } from "@/infra/queue/pipelines";
import { newestFirst } from "@/infra/queue/kinds";
import type { PipelineFailure } from "@/infra/queue/types";
import type { PreviewProfile } from "@/lib/utils/preview_profiles";

/** A table of images a post owns: the source row columns, with `library_id`, `post_id`, `eid`, `width` and `height`. */
type PostImageTable = typeof InlineImage | typeof PostCover;

/** Posts that are neither deleted nor in the trash; the images of other posts are left alone. */
const livePost = and(eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time))!;

export interface PostImageRow extends SourceRow {
    readonly post_id: string;
}

/** A failed image as the jobs page needs it, before its kind names it. */
export interface FailedPostImage {
    subjectId: string;
    eid: string;
    error: string | null;
    time: Temporal.Instant | null;
    kind?: string | null;
    postId: string;
    postUrl: string | null;
    postTitle: string | null;
}

/** The subject kind of a table of post images, in `download` and in `preview` alike. */
export type PostImageKindName = "inline_image" | "post_cover";

export interface PostImageKindSpec<Size extends string> {
    readonly subjectKind: PostImageKindName;
    readonly table: PostImageTable;
    readonly previewTable: typeof InlineImagePreview | typeof PostCoverPreview;
    /** The column of `previewTable` that names the image. */
    readonly previewSubject: typeof InlineImagePreview.inline_image_id | typeof PostCoverPreview.post_cover_id;
    /** `<kind>.source`, reported by every writer of its rows' addresses. */
    readonly sourceAspect: Aspect;
    /** `<kind>.content`, reported once its original lands; `preview` reads it. */
    readonly contentAspect: Aspect;
    readonly profiles: Readonly<Record<Size, PreviewProfile>>;
    readonly recipeVersion: number;
    /** Names failed images for the jobs page, in the order given. */
    name(rows: readonly FailedPostImage[]): Promise<PipelineFailure[]>;
}

/**
 * One table of post images: its two kinds and the operations of its rows that follow their post. Every lifecycle of a
 * post reaches these tables through POST_IMAGES (post-images.ts), never by naming them.
 */
export interface PostImages<Size extends string = string> {
    readonly subjectKind: PostImageKindName;
    readonly table: PostImageTable;
    readonly previewTable: typeof InlineImagePreview | typeof PostCoverPreview;
    readonly download: DownloadKind<PostImageRow, { width: number; height: number }>;
    readonly preview: PreviewKind<Size>;
    /** Deletes rows with their previews; their files are soft deleted for the purge to remove later. */
    deleteRows(client: DbClient, ids: readonly string[]): Promise<void>;
    /** Deletes every row of posts deleted for good, as deleteRows does; the caller holds the posts' locks. */
    deleteOfPosts(client: DbClient, postIds: readonly string[]): Promise<void>;
    /** Points the rows of posts that moved at their new library; the caller relocates their queued work. */
    moveToLibrary(client: DbClient, postIds: readonly string[], libraryId: string): Promise<void>;
    /**
     * Copies the rows of posts into their copies (`copies`: id of each copy by its post's id) in `libraryId`. A copy
     * starts PENDING with the file it is copied from in `copy_file_id`, for `download` to copy once the caller reports
     * its `.source`; its previews are rendered again from that copy. The copies own their own files.
     */
    copyToPosts(tx: Transaction, copies: ReadonlyMap<string, string>, libraryId: string): Promise<number>;
    /**
     * Deletes, as deleteRows does, one batch of at most `limit` orphans: rows whose post is gone or deleted for good,
     * and previews whose image row is gone. Returns how many of each it deleted.
     */
    sweepOrphans(limit: number): Promise<{ images: number; previews: number }>;
}

/**
 * The two kinds of one table of post images and the operations of its rows. An image is fetched as it is, checked to
 * be a bitmap, and its size read so readers can reserve its place. Its eid never changes on a row (another image is
 * another row), so the row being there is enough for a fetched file to still belong to it. Its previews are rendered
 * from its own original and read by no pipeline.
 */
export function postImageKinds<Size extends string>(spec: PostImageKindSpec<Size>): PostImages<Size> {
    const { table, previewTable, previewSubject } = spec;

    const ofPosts = async (client: DbClient, { postIds = [] }: Owners, which: "all" | "pending") => {
        if (postIds.length === 0) return [];
        const rows = await client
            .select({ id: table.id })
            .from(table)
            .where(and(inArray(table.post_id, [...postIds]), which === "pending" ? needsDownload(table) : undefined))
            .orderBy(asc(table.id));
        return rows.map((row) => row.id);
    };

    const failedColumns = {
        subjectId: table.id,
        eid: table.eid,
        postId: Post.id,
        postUrl: Post.url,
        postTitle: Post.title,
    };

    const download: DownloadKind<PostImageRow, { width: number; height: number }> = {
        table,
        sourceAspect: spec.sourceAspect,

        async load(id) {
            const [row] = await db
                .select({ id: table.id, post_id: table.post_id, source_urls: table.source_urls, copy_file_id: table.copy_file_id })
                .from(table)
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(and(eq(table.id, id), livePost, needsDownload(table)))
                .limit(1);
            return row ?? null;
        },

        sameSource: () => undefined,

        owners: (row) => ({ postIds: [row.post_id] }),

        async ownersOf(client, ids) {
            if (ids.length === 0) return { postIds: [] };
            const rows = await client
                .selectDistinct({ postId: table.post_id })
                .from(table)
                .where(inArray(table.id, [...ids]));
            return { postIds: rows.map((row) => row.postId) };
        },

        prepare: (_ctx, _row, file) => probeBitmap(file),

        async commit(tx, row, fileId, { width, height }) {
            await tx
                .update(table)
                .set({
                    file_id: fileId,
                    width,
                    height,
                    copy_file_id: null,
                    status: SyncStatus.COMPLETED,
                    ...NO_SOURCE_ERROR,
                    update_time: Temporal.Now.instant(),
                })
                .where(eq(table.id, row.id));
            return [{ aspect: spec.contentAspect, ids: [row.id] }];
        },

        // A failed image has nothing to render; no pipeline waits on it.
        failed: async () => [],

        subjectsOf: ofPosts,

        async scanPage(libraryId, cursor, limit) {
            const rows = await db
                .select({ id: table.id })
                .from(table)
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(and(eq(table.library_id, libraryId), livePost, needsDownload(table), cursor ? gt(table.id, cursor) : undefined))
                .orderBy(asc(table.id))
                .limit(limit);
            return { subjectIds: rows.map((row) => row.id), nextCursor: rows.length === limit ? rows[rows.length - 1]!.id : null };
        },

        async countFailures(libraryIds) {
            if (libraryIds.length === 0) return new Map();
            const rows = await db
                .select({ libraryId: table.library_id, count: sql<number>`count(*)::int` })
                .from(table)
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(and(inArray(table.library_id, [...libraryIds]), livePost, failedSource(table)))
                .groupBy(table.library_id);
            return new Map(rows.map((row) => [row.libraryId, row.count]));
        },

        async listFailures(libraryId, limit) {
            const query = db
                .select({ ...failedColumns, error: table.last_error, kind: table.error_kind, time: table.update_time })
                .from(table)
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(and(eq(table.library_id, libraryId), livePost, failedSource(table)))
                .orderBy(desc(table.update_time), asc(table.id))
                .$dynamic();
            return spec.name(limit === undefined ? await query : await query.limit(limit));
        },
    };

    /** Live images failing to render, by library. */
    const failedPreviews = (libraryIds: readonly string[]) =>
        and(inArray(table.library_id, [...libraryIds]), livePost, isNotNull(previewTable.last_error));

    const preview: PreviewKind<Size> = {
        table: previewTable,
        subject: previewSubject,
        profiles: spec.profiles,
        recipeVersion: spec.recipeVersion,
        contentAspect: spec.contentAspect,
        output: null,

        async sources(client, ids) {
            if (ids.length === 0) return new Map();
            const rows = await client
                .select({ id: table.id, file: { id: DbFile.id, path: DbFile.path, bucket: DbFile.bucket } })
                .from(table)
                .innerJoin(Post, eq(Post.id, table.post_id))
                .leftJoin(DbFile, and(eq(DbFile.id, table.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
                .where(and(inArray(table.id, [...ids]), livePost));
            return new Map(
                rows.map(({ id, file }) => [
                    id,
                    file ? { fileId: file.id, path: file.path, bucket: file.bucket, renderAs: MediaType.IMAGE as const } : null,
                ]),
            );
        },

        async page(libraryId, cursor, limit) {
            const rows = await db
                .select({ id: table.id })
                .from(table)
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(and(eq(table.library_id, libraryId), livePost, cursor ? gt(table.id, cursor) : undefined))
                .orderBy(asc(table.id))
                .limit(limit);
            return rows.map((row) => row.id);
        },

        inLibrary: (client, libraryId) => sql`${client.select({ id: table.id }).from(table).where(eq(table.library_id, libraryId))}`,

        subjectsOf: (client, owners) => ofPosts(client, owners, "all"),

        async countFailures(libraryIds) {
            if (libraryIds.length === 0) return new Map();
            const rows = await db
                .select({ libraryId: table.library_id, count: sql<number>`count(DISTINCT ${table.id})::int` })
                .from(previewTable)
                .innerJoin(table, eq(table.id, previewSubject))
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(failedPreviews(libraryIds))
                .groupBy(table.library_id);
            return new Map(rows.map((row) => [row.libraryId, row.count]));
        },

        async listFailures(libraryId, limit) {
            // One row per image, its latest failure; failed images are few, so they are ordered once named.
            const rows = await db
                .selectDistinctOn([table.id], { ...failedColumns, error: previewTable.last_error, time: previewTable.update_time })
                .from(previewTable)
                .innerJoin(table, eq(table.id, previewSubject))
                .innerJoin(Post, eq(Post.id, table.post_id))
                .where(failedPreviews([libraryId]))
                .orderBy(table.id, desc(previewTable.update_time));
            return newestFirst(await spec.name(rows), limit);
        },
    };

    const deleteRows = async (client: DbClient, ids: readonly string[]) => {
        if (ids.length === 0) return;
        const previews = await client.delete(previewTable).where(isAnyOf(previewSubject, ids)).returning({ fileId: previewTable.file_id });
        const images = await client.delete(table).where(isAnyOf(table.id, ids)).returning({ fileId: table.file_id });
        await softDeleteFiles(
            client,
            [...previews, ...images].map((row) => row.fileId),
        );
    };

    const deleteOfPosts = async (client: DbClient, postIds: readonly string[]) => {
        if (postIds.length === 0) return;
        const rows = await client.select({ id: table.id }).from(table).where(isAnyOf(table.post_id, postIds));
        await deleteRows(
            client,
            rows.map((row) => row.id),
        );
    };

    const moveToLibrary = async (client: DbClient, postIds: readonly string[], libraryId: string) => {
        if (postIds.length === 0) return;
        await client.update(table).set({ library_id: libraryId }).where(isAnyOf(table.post_id, postIds));
    };

    const copyToPosts = async (tx: Transaction, copies: ReadonlyMap<string, string>, libraryId: string) => {
        if (copies.size === 0) return 0;
        const rows = await tx
            .select({
                post_id: table.post_id,
                eid: table.eid,
                source_urls: table.source_urls,
                file_id: table.file_id,
                copy_file_id: table.copy_file_id,
            })
            .from(table)
            .where(isAnyOf(table.post_id, [...copies.keys()]));
        if (rows.length === 0) return 0;
        // Both tables have the same source row columns (PostImageTable); a union of tables takes no insert.
        await tx.insert(table as typeof InlineImage).values(
            rows.map((row) => ({
                library_id: libraryId,
                post_id: copies.get(row.post_id)!,
                eid: row.eid,
                source_urls: row.source_urls,
                // A completed image is copied from its file; one still waiting copies what it waited for.
                copy_file_id: row.file_id ?? row.copy_file_id,
                status: SyncStatus.PENDING,
                ...NO_SOURCE_ERROR,
            })),
        );
        return rows.length;
    };

    /** No live post (one neither deleted for good nor missing) owns the row; the trash still owns its rows. */
    const postGone = or(isNull(Post.id), ne(Post.delete_status, DeleteStatus.ACTIVE))!;

    const sweepOrphans = async (limit: number) => {
        // Read outside any transaction, then deleted under the locks of their posts, which every writer of these rows
        // holds, checking again that they are still orphans: a run that loaded one may still be committing.
        const candidates = await db
            .select({ id: table.id, postId: table.post_id })
            .from(table)
            .leftJoin(Post, eq(Post.id, table.post_id))
            .where(postGone)
            .orderBy(asc(table.id))
            .limit(limit);
        const images =
            candidates.length === 0
                ? 0
                : await db.transaction(async (tx) => {
                      await lockPosts(tx, { postIds: [...new Set(candidates.map((row) => row.postId))] });
                      const orphans = await tx
                          .select({ id: table.id })
                          .from(table)
                          .leftJoin(Post, eq(Post.id, table.post_id))
                          .where(
                              and(
                                  isAnyOf(
                                      table.id,
                                      candidates.map((row) => row.id),
                                  ),
                                  postGone,
                              ),
                          );
                      await deleteRows(
                          tx,
                          orphans.map((row) => row.id),
                      );
                      return orphans.length;
                  });

        // A preview whose image row is gone: written by a render that committed after its image was deleted.
        const previews = await db.transaction(async (tx) => {
            const rows = await tx
                .delete(previewTable)
                .where(
                    inArray(
                        previewTable.id,
                        tx
                            .select({ id: previewTable.id })
                            .from(previewTable)
                            .leftJoin(table, eq(table.id, previewSubject))
                            .where(isNull(table.id))
                            .orderBy(asc(previewTable.id))
                            .limit(limit),
                    ),
                )
                .returning({ fileId: previewTable.file_id });
            await softDeleteFiles(
                tx,
                rows.map((row) => row.fileId),
            );
            return rows.length;
        });
        return { images, previews };
    };

    return {
        subjectKind: spec.subjectKind,
        table,
        previewTable,
        download,
        preview,
        deleteRows,
        deleteOfPosts,
        moveToLibrary,
        copyToPosts,
        sweepOrphans,
    };
}
