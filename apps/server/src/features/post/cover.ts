/**
 * The cover of a post: its `post_cover` row and that row's `post_cover_preview` rows (docs/content_model.zh-Hans.md
 * "3.7 Post 封面"). Only imports set a cover; it is never an inline image or a media, and a post has one at most.
 */
import { and, eq, inArray } from "drizzle-orm";
import { File as DbFile, FileStatus, PostCover, PostCoverPreview, SyncStatus } from "@/db/schema";
import { refreshPostSyncStatus } from "@/features/media/composition";
import { loadSizedPreviews, NO_PREVIEWS, type PreviewImages } from "@/features/media/preview";
import { refreshSource } from "@/features/media/source-rows";
import { db, type Transaction } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { buildCdnUrl } from "@/lib/utils/cdn";
import { postCovers } from "./post-cover-kinds";

/** A cover as an import offers it: its id within the post and its addresses in order of preference. */
export interface OfferedCover {
    external_id: string;
    urls: string[];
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
        if (current) await postCovers.deleteRows(tx, [current.id]);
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

/**
 * A post's cover as the summary and the detail both show it (docs/content_model.zh-Hans.md "3.7 Post 封面"): its
 * download state, the original's size once downloaded, and its previews in the media sizes. The original is not here:
 * a reader asks for it only to show more than a preview (`loadCoverOriginalUrl`).
 */
export interface PostCoverView {
    status: SyncStatus;
    width: number | null;
    height: number | null;
    previews: PreviewImages;
}

/** The cover of each of `postIds` that has one; posts without a cover are missing. */
export async function loadCovers(postIds: readonly string[]): Promise<Map<string, PostCoverView>> {
    if (postIds.length === 0) return new Map();
    const covers = await db
        .select({ id: PostCover.id, postId: PostCover.post_id, status: PostCover.status, width: PostCover.width, height: PostCover.height })
        .from(PostCover)
        .where(inArray(PostCover.post_id, [...postIds]));
    const previews = await loadSizedPreviews(
        PostCoverPreview,
        PostCoverPreview.post_cover_id,
        covers.map((cover) => cover.id),
    );
    return new Map(
        covers.map((cover) => [
            cover.postId,
            { status: cover.status, width: cover.width, height: cover.height, previews: previews.get(cover.id) ?? { ...NO_PREVIEWS } },
        ]),
    );
}

/** The address of a post cover's original, null while it is not downloaded; undefined when the post has no cover. */
export async function loadCoverOriginalUrl(postId: string): Promise<string | null | undefined> {
    const [cover] = await db
        .select({ bucket: DbFile.bucket, path: DbFile.path })
        .from(PostCover)
        .leftJoin(DbFile, and(eq(DbFile.id, PostCover.file_id), eq(DbFile.status, FileStatus.ACTIVE)))
        .where(eq(PostCover.post_id, postId))
        .limit(1);
    if (!cover) return undefined;
    return buildCdnUrl(cover.bucket, cover.path);
}
