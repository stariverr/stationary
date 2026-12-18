/**
 * The cover of a post: its `post_cover` row and that row's `post_cover_preview` rows (docs/content_model.zh-Hans.md
 * "3.7 Post 封面"). Only imports set a cover; it is never an inline image or a media, and a post has one at most.
 */
import { and, eq, inArray } from "drizzle-orm";
import { File as DbFile, FileStatus, PostCover, PostCoverPreview, SyncStatus } from "@/db/schema";
import { refreshPostSyncStatus } from "@/features/media/composition";
import { loadSizedPreviews, NO_PREVIEWS, type PreviewImages } from "@/features/media/preview";
import { refreshSource } from "@/features/media/source-rows";
import { softDeleteFiles } from "@/features/media/storage";
import { db, type DbClient, type Transaction } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { buildCdnUrl } from "@/lib/utils/cdn";

/** A cover as an import offers it: its id within the post and its addresses in order of preference. */
export interface OfferedCover {
    external_id: string;
    urls: string[];
}

/** Deletes `post_cover` rows with their previews; their files are soft deleted for the purge to remove later. */
async function deleteCovers(client: DbClient, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const previews = await client
        .delete(PostCoverPreview)
        .where(inArray(PostCoverPreview.post_cover_id, [...ids]))
        .returning({ fileId: PostCoverPreview.file_id });
    const covers = await client
        .delete(PostCover)
        .where(inArray(PostCover.id, [...ids]))
        .returning({ fileId: PostCover.file_id });
    await softDeleteFiles(
        client,
        [...previews, ...covers].map((row) => row.fileId),
    );
}

/** Deletes the covers of posts deleted for good, with their previews and files; the caller holds the posts' locks. */
export async function deletePostCovers(client: DbClient, postIds: readonly string[]): Promise<void> {
    if (postIds.length === 0) return;
    const covers = await client
        .select({ id: PostCover.id })
        .from(PostCover)
        .where(inArray(PostCover.post_id, [...postIds]));
    await deleteCovers(
        client,
        covers.map((cover) => cover.id),
    );
}

/**
 * Applies an import's `cover` to a post (docs/external_api.contract.md "Post covers"). Left out (`undefined`), the
 * cover stays as it is; `null` removes it. The same `external_id` only takes the new addresses, and an original already
 * downloaded is kept; another `external_id` replaces the cover with a new row, so a download in flight for the old one
 * finds its row gone and writes nothing back. A partial import only sets a cover the post does not have yet.
 *
 * Replaced and removed rows go in this transaction, their files soft deleted for the purge. It reports
 * `post_cover.source` for a cover that waits for a download after it (a new one, one with new addresses, and one still
 * waiting, as when the import restores the post from the trash), at `Priority.CHANGE`, and refreshes the post's sync
 * status, which its cover counts in. The caller holds the post's row lock.
 */
export async function syncPostCover(
    tx: Transaction,
    post: { id: string; library_id: string },
    offered: OfferedCover | null | undefined,
    partial: boolean,
): Promise<void> {
    if (offered === undefined) return;
    const [current] = await tx
        .select({ id: PostCover.id, eid: PostCover.eid, status: PostCover.status, source_urls: PostCover.source_urls })
        .from(PostCover)
        .where(eq(PostCover.post_id, post.id))
        .for("update");
    if (partial && current) return;

    const now = Temporal.Now.instant();
    let pending: string | null = null;
    if (current && offered?.external_id === current.eid) {
        const refreshed = refreshSource(current, offered.urls);
        if (Object.keys(refreshed.values).length > 0) {
            await tx
                .update(PostCover)
                .set({ ...refreshed.values, update_time: now })
                .where(eq(PostCover.id, current.id));
        }
        if (refreshed.pending) pending = current.id;
    } else {
        if (current) await deleteCovers(tx, [current.id]);
        if (offered) {
            const [inserted] = await tx
                .insert(PostCover)
                .values({
                    library_id: post.library_id,
                    post_id: post.id,
                    eid: offered.external_id,
                    source_urls: offered.urls,
                    status: SyncStatus.PENDING,
                })
                .returning({ id: PostCover.id });
            pending = inserted!.id;
        }
    }
    await markChanged(tx, Aspect.POST_COVER_SOURCE, pending ? [pending] : [], Priority.CHANGE);
    await refreshPostSyncStatus(tx, [post.id], now);
}

/** The previews of the cover of each of `postIds` that has one, in the media sizes; posts without a cover are missing. */
export async function loadCoverPreviews(postIds: readonly string[]): Promise<Map<string, PreviewImages>> {
    if (postIds.length === 0) return new Map();
    const covers = await db
        .select({ id: PostCover.id, postId: PostCover.post_id })
        .from(PostCover)
        .where(inArray(PostCover.post_id, [...postIds]));
    const previews = await loadSizedPreviews(
        PostCoverPreview,
        PostCoverPreview.post_cover_id,
        covers.map((cover) => cover.id),
    );
    return new Map(covers.map((cover) => [cover.postId, previews.get(cover.id) ?? { ...NO_PREVIEWS }]));
}

/** The cover of a post as its detail shows it: download state, original and size once downloaded, and previews. */
export interface PostCoverDetail {
    status: SyncStatus;
    original_url: string | null;
    width: number | null;
    height: number | null;
    previews: PreviewImages;
}

export async function loadCoverDetail(postId: string): Promise<PostCoverDetail | null> {
    const [cover] = await db
        .select({
            id: PostCover.id,
            status: PostCover.status,
            width: PostCover.width,
            height: PostCover.height,
            file: { bucket: DbFile.bucket, path: DbFile.path },
        })
        .from(PostCover)
        .leftJoin(DbFile, and(eq(DbFile.id, PostCover.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
        .where(eq(PostCover.post_id, postId))
        .limit(1);
    if (!cover) return null;
    const previews = await loadSizedPreviews(PostCoverPreview, PostCoverPreview.post_cover_id, [cover.id]);
    return {
        status: cover.status,
        original_url: cover.file ? buildCdnUrl(cover.file.bucket, cover.file.path) : null,
        width: cover.width,
        height: cover.height,
        previews: previews.get(cover.id) ?? { ...NO_PREVIEWS },
    };
}
