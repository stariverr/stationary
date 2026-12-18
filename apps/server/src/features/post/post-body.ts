/**
 * A post's body (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"): the description, its format, the excerpt
 * read from it and the inline images it references.
 *
 * `setPostBody` is the only writer of `post.description`, `post.format` and `post.excerpt` (tests/post-body-writers.test.ts
 * holds every other code to that; copying a post copies its row as it is). Reading the body is for the detail,
 * `/context` and `/conversation`; summaries read only the excerpt, since a body can run to hundreds of thousands of
 * characters.
 */
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import {
    File as DbFile,
    FileStatus,
    InlineImage,
    InlineImagePreview,
    InlineImagePreviewSize,
    Post,
    type PostFormat,
    type SyncStatus,
} from "@/db/schema";
import type { PreviewImage } from "@/features/media/preview";
import { db, type Transaction } from "@/global/db";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { reconcileBodyImages } from "./body-images";
import { excerptOf, readPostBody } from "./body-text";

/**
 * An inline image as a reader needs it before its original loads. `width` and `height` are the original's, null until
 * it is downloaded; `preview` is the READING rendition, null until rendered or when rendering failed, when a reader
 * shows a placeholder and offers the original (`GET /post/:id/inline-image/:eid/original-url`).
 */
export interface InlineImageView {
    status: SyncStatus;
    width: number | null;
    height: number | null;
    preview: PreviewImage | null;
}

export interface PostBody {
    description: string;
    format: PostFormat;
    /**
     * The images the description references that an import has sent, keyed by their `eid`. A referenced `eid` missing
     * here has no address yet, and readers show a placeholder. Empty for a TEXT description.
     */
    inline_images: Record<string, InlineImageView>;
}

/** A write of a post row by anyone but `setPostBody`: everything but the body. */
export type PostRowWrite = Omit<typeof Post.$inferInsert, "description" | "format" | "excerpt">;

/**
 * Writes a post's description and format, with the excerpt and the inline image rows read from one parse of it. With
 * `offered` (an import's `inline_images`), the images it references take the offered addresses (`reconcileBodyImages`).
 * Writing the body a post already has is harmless, and is how an import refreshes the images of a body the user edited.
 * The caller holds the post's row lock, or has just inserted the post.
 */
export async function setPostBody(
    tx: Transaction,
    post: { id: string; library_id: string },
    body: { description: string; format: PostFormat },
    offered?: readonly { external_id: string; urls: string[] }[],
): Promise<void> {
    const read = await readPostBody(body.description, body.format);
    await tx
        .update(Post)
        .set({ description: body.description, format: body.format, excerpt: excerptOf(read.plainText) })
        .where(eq(Post.id, post.id));
    await reconcileBodyImages(tx, post, new Set(read.inlineImageRefs), offered);
}

const EXCERPT_BATCH_SIZE = 200;

/**
 * Gives an excerpt to every post written before the column existed, a batch at a time, each batch its own short
 * statement: a library can hold many posts and long bodies, which no request and no migration should parse
 * (docs/content_model.zh-Hans.md "4.1"). A post whose body was written in the meantime already has its excerpt, so
 * the write only fills one still missing and never replaces a newer one. Safe on several replicas at once.
 */
export async function fillMissingExcerpts(): Promise<{ filled: number }> {
    let filled = 0;
    let after: string | null = null;
    for (;;) {
        const rows: { id: string; description: string; format: PostFormat }[] = await db
            .select({ id: Post.id, description: Post.description, format: Post.format })
            .from(Post)
            .where(after === null ? isNull(Post.excerpt) : and(isNull(Post.excerpt), gt(Post.id, after)))
            .orderBy(asc(Post.id))
            .limit(EXCERPT_BATCH_SIZE);
        for (const row of rows) {
            const excerpt = excerptOf((await readPostBody(row.description, row.format)).plainText);
            const updated = await db
                .update(Post)
                .set({ excerpt })
                .where(and(eq(Post.id, row.id), isNull(Post.excerpt)))
                .returning({ id: Post.id });
            filled += updated.length;
        }
        if (rows.length < EXCERPT_BATCH_SIZE) return { filled };
        after = rows.at(-1)!.id;
    }
}

/** The bodies of the given posts; posts that are not found are missing from the map. */
export async function loadPostBodies(postIds: readonly string[]): Promise<Map<string, PostBody>> {
    if (postIds.length === 0) return new Map();
    const ids = [...new Set(postIds)];
    const [posts, images] = await Promise.all([
        db.select({ id: Post.id, description: Post.description, format: Post.format }).from(Post).where(inArray(Post.id, ids)),
        db
            .select({
                post_id: InlineImage.post_id,
                eid: InlineImage.eid,
                status: InlineImage.status,
                width: InlineImage.width,
                height: InlineImage.height,
                preview_width: InlineImagePreview.width,
                preview_height: InlineImagePreview.height,
                preview_bucket: DbFile.bucket,
                preview_path: DbFile.path,
            })
            .from(InlineImage)
            .leftJoin(
                InlineImagePreview,
                and(eq(InlineImagePreview.inline_image_id, InlineImage.id), eq(InlineImagePreview.size, InlineImagePreviewSize.READING)),
            )
            .leftJoin(DbFile, and(eq(DbFile.id, InlineImagePreview.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
            .where(inArray(InlineImage.post_id, ids)),
    ]);

    const bodies = new Map(
        posts.map((post): [string, PostBody] => [post.id, { description: post.description, format: post.format, inline_images: {} }]),
    );
    for (const image of images) {
        const body = bodies.get(image.post_id);
        if (!body) continue;
        // A failed render has a row without a file, and so no size either.
        const preview =
            image.preview_path !== null && image.preview_width !== null && image.preview_height !== null
                ? { url: buildCdnUrl(image.preview_bucket, image.preview_path), width: image.preview_width, height: image.preview_height }
                : null;
        body.inline_images[image.eid] = { status: image.status, width: image.width, height: image.height, preview };
    }
    return bodies;
}

/** The address of a downloaded inline image's original, null while it is not downloaded; undefined for an unknown `eid`. */
export async function loadInlineImageOriginalUrl(postId: string, eid: string): Promise<string | null | undefined> {
    const [image] = await db
        .select({ bucket: DbFile.bucket, path: DbFile.path })
        .from(InlineImage)
        .leftJoin(DbFile, and(eq(DbFile.id, InlineImage.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
        .where(and(eq(InlineImage.post_id, postId), eq(InlineImage.eid, eid)))
        .limit(1);
    if (!image) return undefined;
    return buildCdnUrl(image.bucket, image.path);
}
