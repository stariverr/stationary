/**
 * The inline images of a post's description: its `inline_image` rows, which follow the description
 * (docs/content_model.zh-Hans.md "3.6 富文本正文与正文插图"). Only the images the description references have rows.
 */
import { eq, inArray } from "drizzle-orm";
import { InlineImage, InlineImagePreview, PostFormat, SyncStatus } from "@/db/schema";
import type { DbClient } from "@/global/db";
import { refreshSource } from "@/features/media/source-rows";
import { softDeleteFiles } from "@/features/media/storage";
import { inlineImageRefs } from "@/lib/markdown/body";

/** The `eid`s a description references; a TEXT description shows no images. */
export async function bodyImageRefs(description: string, format: PostFormat): Promise<Set<string>> {
    return new Set(format === PostFormat.MARKDOWN ? await inlineImageRefs(description) : []);
}

/** Deletes `inline_image` rows with their previews; their files are soft deleted for the purge to remove later. */
export async function deleteInlineImages(client: DbClient, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const previews = await client
        .delete(InlineImagePreview)
        .where(inArray(InlineImagePreview.inline_image_id, [...ids]))
        .returning({ fileId: InlineImagePreview.file_id });
    const images = await client
        .delete(InlineImage)
        .where(inArray(InlineImage.id, [...ids]))
        .returning({ fileId: InlineImage.file_id });
    await softDeleteFiles(
        client,
        [...previews, ...images].map((row) => row.fileId),
    );
}

/**
 * Brings a post's inline image rows in line with its description, as now saved: rows the description no longer
 * references go. With `offered` (an import's `inline_images`), every offered image the description references gets its
 * row or its new addresses; one already downloaded keeps its file. Offered images it does not reference are ignored,
 * and a referenced image no import has offered has no row: clients show a placeholder.
 * The caller holds the post's row lock, which every writer of a description takes.
 */
export async function reconcileBodyImages(
    client: DbClient,
    post: { id: string; library_id: string; description: string; format: PostFormat },
    offered?: readonly { external_id: string; urls: string[] }[],
): Promise<void> {
    const refs = await bodyImageRefs(post.description, post.format);
    const existing = await client
        .select({ id: InlineImage.id, eid: InlineImage.eid, status: InlineImage.status, source_urls: InlineImage.source_urls })
        .from(InlineImage)
        .where(eq(InlineImage.post_id, post.id))
        .for("update");

    await deleteInlineImages(
        client,
        existing.filter((image) => !refs.has(image.eid)).map((image) => image.id),
    );

    const byEid = new Map(existing.map((image) => [image.eid, image]));
    const now = Temporal.Now.instant();
    for (const image of offered ?? []) {
        if (!refs.has(image.external_id)) continue;
        const current = byEid.get(image.external_id);
        if (current) {
            const { values } = refreshSource(current, image.urls);
            if (Object.keys(values).length > 0) {
                await client
                    .update(InlineImage)
                    .set({ ...values, update_time: now })
                    .where(eq(InlineImage.id, current.id));
            }
            continue;
        }
        await client.insert(InlineImage).values({
            library_id: post.library_id,
            post_id: post.id,
            eid: image.external_id,
            source_urls: image.urls,
            status: SyncStatus.PENDING,
        });
    }
}
