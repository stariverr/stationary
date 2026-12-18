import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { AssetOrigin, DeleteStatus, Media, MediaCaption, MediaCover, MediaOriginal, Post, PostRef, SyncStatus } from "@/db/schema";
import type { Transaction } from "@/global/db";
import { copyPostImages } from "@/features/post/post-images";

type PostRow = typeof Post.$inferSelect;

/**
 * Copies posts into another library with their references, their images (POST_IMAGES: inline images and cover) and
 * live media (docs/content_model.zh-Hans.md "4.5 跨库移动"). Only rows are written: every source row of a copy starts
 * PENDING with the file it is copied from in `copy_file_id`, and the download pipeline copies the files once the caller
 * reports each kind's `.source` (reportSources with the copied posts and media). Previews, probes and what is extracted
 * from an original (embedded captions and lyrics) are derived again from the copies.
 *
 * Returns the id of each copy by the id of its post or media.
 */
export async function copyPostsTx(
    tx: Transaction,
    posts: PostRow[],
    targetLibraryId: string,
    authorMap: ReadonlyMap<string, string>,
): Promise<{ posts: Map<string, string>; media: Map<string, string> }> {
    const postIds = new Map(posts.map((post) => [post.id, uuidv7()]));
    const mediaIds = new Map<string, string>();
    if (posts.length === 0) return { posts: postIds, media: mediaIds };
    const now = Temporal.Now.instant();

    await tx.insert(Post).values(
        posts.map(({ id, create_time: _created, ...post }) => ({
            ...post,
            id: postIds.get(id)!,
            library_id: targetLibraryId,
            author_id: post.author_id ? (authorMap.get(post.author_id) ?? null) : null,
            update_time: now,
        })),
    );

    const refs = await tx
        .select()
        .from(PostRef)
        .where(inArray(PostRef.post_id, [...postIds.keys()]));
    if (refs.length > 0) {
        await tx.insert(PostRef).values(
            refs.map(({ id: _id, create_time: _created, ...ref }) => ({
                ...ref,
                post_id: postIds.get(ref.post_id)!,
                library_id: targetLibraryId,
            })),
        );
    }

    await copyPostImages(tx, postIds, targetLibraryId);

    // Deleted media are history and stay with the post they were deleted from, as when a post moves.
    const media = await tx
        .select()
        .from(Media)
        .where(and(inArray(Media.post_id, [...postIds.keys()]), eq(Media.delete_status, DeleteStatus.ACTIVE)));
    if (media.length === 0) return { posts: postIds, media: mediaIds };
    for (const item of media) mediaIds.set(item.id, uuidv7());

    await tx.insert(Media).values(
        media.map(({ id, create_time: _created, ...item }) => ({
            ...item,
            id: mediaIds.get(id)!,
            post_id: postIds.get(item.post_id!)!,
            library_id: targetLibraryId,
            // Probed again from the copied originals.
            display_width: null,
            display_height: null,
            duration: null,
            sync_status: SyncStatus.PENDING,
            update_time: now,
        })),
    );

    const sourceMediaIds = [...mediaIds.keys()];
    // A completed source is copied from its file; one still waiting copies what it waited for, its URLs or its file.
    const pending = { status: SyncStatus.PENDING, last_error: null, error_kind: null, error_source_urls: null };

    const originals = await tx.select().from(MediaOriginal).where(inArray(MediaOriginal.media_id, sourceMediaIds));
    if (originals.length > 0) {
        await tx.insert(MediaOriginal).values(
            originals.map((original) => ({
                media_id: mediaIds.get(original.media_id)!,
                source_urls: original.source_urls,
                source_key: original.source_key,
                copy_file_id: original.file_id ?? original.copy_file_id,
                declared_language: original.declared_language,
                declared_label: original.declared_label,
                declared_default: original.declared_default,
                declared_kind: original.declared_kind,
                ...pending,
            })),
        );
    }

    // Embedded captions are extracted again from the copied originals.
    const captions = await tx
        .select()
        .from(MediaCaption)
        .where(and(inArray(MediaCaption.media_id, sourceMediaIds), eq(MediaCaption.origin, AssetOrigin.FILE)));
    if (captions.length > 0) {
        await tx.insert(MediaCaption).values(
            captions.map((caption) => ({
                media_id: mediaIds.get(caption.media_id)!,
                origin: AssetOrigin.FILE,
                language: caption.language,
                label: caption.label,
                is_default: caption.is_default,
                source_urls: caption.source_urls,
                source_key: caption.source_key,
                copy_file_id: caption.source_file_id ?? caption.copy_file_id,
                ...pending,
            })),
        );
    }

    const covers = await tx.select().from(MediaCover).where(inArray(MediaCover.media_id, sourceMediaIds));
    if (covers.length > 0) {
        await tx.insert(MediaCover).values(
            covers.map((cover) => ({
                media_id: mediaIds.get(cover.media_id)!,
                source_urls: cover.source_urls,
                source_key: cover.source_key,
                copy_file_id: cover.file_id ?? cover.copy_file_id,
                ...pending,
            })),
        );
    }

    return { posts: postIds, media: mediaIds };
}
