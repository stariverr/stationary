import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { Author, DeleteStatus, Library, Media, MediaTag, Post, PostRef, PostTag, Tag, type PostSource } from "@/db/schema";
import { db, type Transaction } from "@/global/db";
import { lockPosts, refreshMediaSyncStatus, refreshPostSyncStatus } from "@/features/media/composition";
import { previewSubjectsOf } from "@/features/media/preview-kinds";
import { deletePostsTx } from "@/features/post/lifecycle";
import { movePostImages } from "@/features/post/post-images";
import { contextReachedFrom, contextWithoutAnchor } from "@/features/post/refs";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { relocate } from "@/infra/queue/store";
import { reportSources, subjectsOf } from "@/features/ingest/download-kinds";
import { lockActiveLibraryForWrite, type LibraryAuth } from "./access";
import { copyPostsTx } from "./copy-posts";
import { LibraryMoveError, LibraryNotFoundError } from "./errors";
import type { LibraryMoveItemsInput } from "./schema";

export const uniqueIds = (ids: string[]) => Array.from(new Set(ids));

export const getAttachedMediaIds = (media: Pick<typeof Media.$inferSelect, "id" | "post_id">[]) =>
    media.filter((item) => item.post_id !== null).map((item) => item.id);

/** A post's identity in a library, which holds one live post per source item. */
const identity = (post: { source: PostSource; eid: string }) => `${post.source}\u0000${post.eid}`;

export async function moveLibraryItems(input: LibraryMoveItemsInput, auth: LibraryAuth) {
    const [targetLibrary] = await db
        .select({ id: Library.id })
        .from(Library)
        .where(
            and(
                eq(Library.id, input.target_library_id),
                eq(Library.owner_id, auth.ownerId),
                eq(Library.delete_status, DeleteStatus.ACTIVE),
            ),
        )
        .limit(1);

    if (!targetLibrary || (auth.scopedLibraryId && auth.scopedLibraryId !== input.target_library_id)) {
        throw new LibraryMoveError("NOT_FOUND", "Target library not found");
    }

    const moved = await db.transaction(async (tx) => {
        try {
            await lockActiveLibraryForWrite(tx, input.target_library_id);
        } catch (error) {
            if (error instanceof LibraryNotFoundError) {
                throw new LibraryMoveError("NOT_FOUND", "Target library not found");
            }
            throw error;
        }

        const selectedPosts =
            input.post_ids.length > 0
                ? await tx
                      .select({
                          id: Post.id,
                          author_id: Post.author_id,
                          library_id: Post.library_id,
                          source: Post.source,
                          eid: Post.eid,
                          is_context: Post.is_context,
                      })
                      .from(Post)
                      .where(and(inArray(Post.id, input.post_ids), eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time)))
                : [];

        // Items in the trash stay in their library: they are restored or deleted there.
        if (selectedPosts.length !== input.post_ids.length) {
            throw new LibraryMoveError("INVALID_PARAMETER", "One or more posts were not found or not active");
        }
        // A context post only moves with the posts that show it (docs/content_model.zh-Hans.md "4.5 跨库移动").
        if (selectedPosts.some((post) => post.is_context)) {
            throw new LibraryMoveError("INVALID_PARAMETER", "Context posts move only with the posts they belong to");
        }

        const selectedMedia =
            input.media_ids.length > 0
                ? await tx
                      .select({ id: Media.id, post_id: Media.post_id, library_id: Media.library_id })
                      .from(Media)
                      .where(
                          and(inArray(Media.id, input.media_ids), eq(Media.delete_status, DeleteStatus.ACTIVE), isNull(Media.recycle_time)),
                      )
                : [];

        if (selectedMedia.length !== input.media_ids.length) {
            throw new LibraryMoveError("INVALID_PARAMETER", "One or more media items were not found or not active");
        }

        const sourceLibraryIds = uniqueIds([
            ...selectedPosts.map((post) => post.library_id),
            ...selectedMedia.map((media) => media.library_id),
        ]);
        if (sourceLibraryIds.length > 0) {
            const sourceLibraries = await tx
                .select({ id: Library.id })
                .from(Library)
                .where(
                    and(
                        inArray(Library.id, sourceLibraryIds),
                        eq(Library.owner_id, auth.ownerId),
                        eq(Library.delete_status, DeleteStatus.ACTIVE),
                    ),
                );
            const outOfScope = auth.scopedLibraryId && sourceLibraryIds.some((libraryId) => libraryId !== auth.scopedLibraryId);
            if (sourceLibraries.length !== sourceLibraryIds.length || outOfScope) {
                throw new LibraryMoveError("NOT_FOUND", "One or more items were not found");
            }
        }

        if (getAttachedMediaIds(selectedMedia).length > 0) {
            throw new LibraryMoveError("INVALID_PARAMETER", "Only independent media can be moved directly");
        }

        const incomingPosts = selectedPosts.filter((post) => post.library_id !== input.target_library_id);
        const plan = await planContext(tx, input.target_library_id, incomingPosts);
        // A context post in the target that a moving post replaces goes for good, with what only it kept alive.
        const targetCandidates = await contextReachedFrom(tx, plan.displaced);

        // Every post this may write, locked in id order before any media is written, as every writer of media does.
        await lockPosts(tx, {
            postIds: [...selectedPosts.map((post) => post.id), ...plan.reached, ...plan.displaced, ...targetCandidates],
        });

        const now = Temporal.Now.instant();
        if (plan.displaced.length > 0) await deletePostsTx(tx, plan.displaced, now);

        const movedPostIds = [...selectedPosts.map((post) => post.id), ...plan.moved];
        const isMovedPost = new Set(movedPostIds);
        const copiedPosts = plan.copied.length > 0 ? await tx.select().from(Post).where(inArray(Post.id, plan.copied)) : [];
        const movedContext = plan.moved.length > 0 ? await tx.select().from(Post).where(inArray(Post.id, plan.moved)) : [];

        const authorMap = await mapAuthors(
            tx,
            input.target_library_id,
            [...selectedPosts, ...movedContext, ...copiedPosts].map((post) => post.author_id),
        );

        // A post takes its live media; deleted ones are history and stay where they were.
        const livePostMedia = and(inArray(Media.post_id, movedPostIds), eq(Media.delete_status, DeleteStatus.ACTIVE));
        const postMediaRows = movedPostIds.length > 0 ? await tx.select({ id: Media.id }).from(Media).where(livePostMedia) : [];
        const allMovedMediaIds = uniqueIds([...input.media_ids, ...postMediaRows.map((media) => media.id)]);
        const isMovedMedia = new Set(allMovedMediaIds);

        // Tags are read before the copies are made, and the links of the copies are taken from their originals.
        const postTags = await loadPostTags(tx, [...movedPostIds, ...plan.copied]);
        const copiedMediaSources =
            plan.copied.length > 0
                ? await tx
                      .select({ id: Media.id })
                      .from(Media)
                      .where(and(inArray(Media.post_id, plan.copied), eq(Media.delete_status, DeleteStatus.ACTIVE)))
                : [];
        const mediaTags = await loadMediaTags(tx, [...allMovedMediaIds, ...copiedMediaSources.map((media) => media.id)]);
        const targetTagMap = await mapTags(tx, input.target_library_id, [...postTags, ...mediaTags]);

        let posts = 0;
        let media = 0;
        let postMedia = 0;
        const movedMediaIds: string[] = [];

        if (movedPostIds.length > 0) {
            for (const post of [...selectedPosts, ...movedContext]) {
                await tx
                    .update(Post)
                    .set({
                        library_id: input.target_library_id,
                        author_id: post.author_id ? authorMap.get(post.author_id) || null : null,
                    })
                    .where(eq(Post.id, post.id));
            }
            posts = selectedPosts.length;
            await tx.update(PostRef).set({ library_id: input.target_library_id }).where(inArray(PostRef.post_id, movedPostIds));
            await movePostImages(tx, movedPostIds, input.target_library_id);

            const updatedPostMedia = await tx
                .update(Media)
                .set({ library_id: input.target_library_id })
                .where(livePostMedia)
                .returning({ id: Media.id, post_id: Media.post_id });
            const isMovedContext = new Set(plan.moved);
            postMedia = updatedPostMedia.filter((row) => !isMovedContext.has(row.post_id!)).length;
            movedMediaIds.push(...updatedPostMedia.map((row) => row.id));
        }

        if (input.media_ids.length > 0) {
            const updatedMedia = await tx
                .update(Media)
                .set({ library_id: input.target_library_id })
                .where(and(inArray(Media.id, input.media_ids), isNull(Media.post_id)))
                .returning({ id: Media.id });
            media = updatedMedia.length;
            movedMediaIds.push(...updatedMedia.map((row) => row.id));
        }

        const copies = await copyPostsTx(tx, copiedPosts, input.target_library_id, authorMap);

        // Moved posts and media are linked again to the target's tags; copies get links like their originals'.
        if (postTags.some((tag) => isMovedPost.has(tag.post_id))) {
            await tx.delete(PostTag).where(inArray(PostTag.post_id, movedPostIds));
        }
        const newPostTags = postTags.flatMap((tag) => {
            const tagId = targetTagMap.get(tag.tag_normalized);
            const postId = copies.posts.get(tag.post_id) ?? (isMovedPost.has(tag.post_id) ? tag.post_id : undefined);
            return tagId && postId ? [{ post_id: postId, tag_id: tagId, source: tag.link_source }] : [];
        });
        if (newPostTags.length > 0) await tx.insert(PostTag).values(newPostTags);

        if (mediaTags.some((tag) => isMovedMedia.has(tag.media_id))) {
            await tx.delete(MediaTag).where(inArray(MediaTag.media_id, allMovedMediaIds));
        }
        const newMediaTags = mediaTags.flatMap((tag) => {
            const tagId = targetTagMap.get(tag.tag_normalized);
            const mediaId = copies.media.get(tag.media_id) ?? (isMovedMedia.has(tag.media_id) ? tag.media_id : undefined);
            return tagId && mediaId ? [{ media_id: mediaId, tag_id: tagId, source: tag.link_source }] : [];
        });
        if (newMediaTags.length > 0) await tx.insert(MediaTag).values(newMediaTags);

        // Queued work follows its subjects into the target library: the media themselves (their previews and AI work)
        // and every row of every kind the moved posts and media own.
        const movedOwners = { postIds: movedPostIds, mediaIds: movedMediaIds };
        const movedSubjects = [...(await subjectsOf(tx, movedOwners, "all")), ...(await previewSubjectsOf(tx, movedOwners))];
        await relocate(tx, uniqueIds([...movedMediaIds, ...movedSubjects.map((subject) => subject.subjectId)]), input.target_library_id);
        await markChanged(tx, Aspect.MEDIA_LIBRARY, movedMediaIds, Priority.CHANGE);

        // The copies' files are copied by the download pipeline once this commits.
        const copiedMediaIds = [...copies.media.values()];
        await refreshMediaSyncStatus(tx, copiedMediaIds, now);
        await refreshPostSyncStatus(tx, [...copies.posts.values()], now);
        await reportSources(tx, { postIds: [...copies.posts.values()], mediaIds: copiedMediaIds }, Priority.CHANGE);

        // Neither library keeps a context post nothing reaches any more: in the source, those that could not go
        // because the target already had them; in the target, those that only a replaced post or a skipped one led to.
        const left = plan.reached.filter((id) => !isMovedPost.has(id));
        await deleteOrphans(tx, left, now);
        await deleteOrphans(tx, [...targetCandidates, ...plan.moved, ...copies.posts.values()], now);

        return { posts, media, post_media: postMedia };
    });

    return {
        posts: moved.posts,
        media: moved.media,
        post_media: moved.post_media,
    };
}

/**
 * Decides what happens to the context of the posts moving in (docs/content_model.zh-Hans.md "4.5 跨库移动"):
 * - A post the target already has refuses the move, unless the target only has it as context: then the moving post
 *   takes its place (`displaced`).
 * - The context posts the moving posts reach (`reached`) go with them. One that a post staying behind still reaches
 *   is copied (`copied`), the rest move (`moved`). One whose item the target already has, or that another post moving
 *   in claims first, stays where it is.
 */
async function planContext(
    tx: Transaction,
    targetLibraryId: string,
    incoming: { id: string; source: PostSource; eid: string }[],
): Promise<{ displaced: string[]; reached: string[]; moved: string[]; copied: string[] }> {
    if (incoming.length === 0) return { displaced: [], reached: [], moved: [], copied: [] };

    const claimed = new Set<string>();
    for (const post of incoming) {
        // Posts from two source libraries can be the same item; only one of them fits.
        if (claimed.has(identity(post))) {
            throw new LibraryMoveError("INVALID_PARAMETER", "One or more posts already exist in the target library");
        }
        claimed.add(identity(post));
    }

    const reached = await contextReachedFrom(
        tx,
        incoming.map((post) => post.id),
    );
    const reachedPosts =
        reached.length > 0
            ? await tx.select({ id: Post.id, source: Post.source, eid: Post.eid }).from(Post).where(inArray(Post.id, reached))
            : [];

    const items = [...incoming, ...reachedPosts];
    const existing = await tx
        .select({ id: Post.id, source: Post.source, eid: Post.eid, is_context: Post.is_context })
        .from(Post)
        .where(
            and(
                eq(Post.library_id, targetLibraryId),
                eq(Post.delete_status, DeleteStatus.ACTIVE),
                or(...items.map((post) => and(eq(Post.source, post.source), eq(Post.eid, post.eid)))),
            ),
        );
    const displaced: string[] = [];
    for (const post of existing) {
        if (!claimed.has(identity(post))) {
            claimed.add(identity(post));
            continue;
        }
        if (!post.is_context) {
            throw new LibraryMoveError("INVALID_PARAMETER", "One or more posts already exist in the target library");
        }
        displaced.push(post.id);
    }

    // Context posts only the moving posts reach lose every anchor once they leave.
    const exclusive = new Set(
        await contextWithoutAnchor(
            tx,
            reached,
            incoming.map((post) => post.id),
        ),
    );
    const moved: string[] = [];
    const copied: string[] = [];
    for (const post of reachedPosts.sort((a, b) => a.id.localeCompare(b.id))) {
        if (claimed.has(identity(post))) continue;
        claimed.add(identity(post));
        (exclusive.has(post.id) ? moved : copied).push(post.id);
    }
    return { displaced, reached, moved, copied };
}

/** Deletes those of the given context posts no saved post reaches any more, as a permanent delete does. */
async function deleteOrphans(tx: Transaction, candidates: string[], now: Temporal.Instant) {
    const orphans = await contextWithoutAnchor(tx, uniqueIds(candidates));
    if (orphans.length === 0) return;
    await lockPosts(tx, { postIds: orphans });
    await deletePostsTx(tx, orphans, now);
}

/** Maps the authors of the given posts to authors of the target library, which are created or brought back. */
async function mapAuthors(tx: Transaction, targetLibraryId: string, authorIds: (string | null)[]) {
    const authorMap = new Map<string, string>();
    const sourceAuthorIds = uniqueIds(authorIds.filter((id): id is string => !!id));
    const sourceAuthors =
        sourceAuthorIds.length > 0
            ? await tx
                  .select()
                  .from(Author)
                  .where(and(inArray(Author.id, sourceAuthorIds), eq(Author.delete_status, DeleteStatus.ACTIVE)))
            : [];
    if (sourceAuthors.length === 0) return authorMap;

    // (library, platform, eid) is unique whatever the status, so the target's deleted authors count too: one
    // with the same identity is brought back rather than inserted beside it.
    const authorIdentity = (author: { platform: string; eid: string }) => `${author.platform}\u0000${author.eid}`;
    const targetAuthors = await tx
        .select({ id: Author.id, platform: Author.platform, eid: Author.eid, delete_status: Author.delete_status })
        .from(Author)
        .where(
            and(
                eq(Author.library_id, targetLibraryId),
                or(...sourceAuthors.map((author) => and(eq(Author.platform, author.platform), eq(Author.eid, author.eid)))),
            ),
        );
    const targetByIdentity = new Map(targetAuthors.map((author) => [authorIdentity(author), author]));

    // What the target author takes from the source. Its avatar is copied by the avatar pipeline so each author
    // owns its own file; an avatar that was never downloaded is fetched from its URL instead.
    const copied = (source: (typeof sourceAuthors)[number]) => ({
        short_eid: source.short_eid,
        nickname: source.nickname,
        signature: source.signature,
        avatar_file_id: null,
        avatar_thumb_file_id: null,
        avatar_source_file_id: source.avatar_file_id,
        avatar_source_url: source.avatar_file_id ? null : source.avatar_source_url,
        avatar_origin: null,
        avatar_error: null,
        avatar_error_origin: null,
    });

    const changedAuthorIds: string[] = [];
    const inserts = new Map<string, typeof Author.$inferInsert>();
    for (const source of sourceAuthors) {
        const key = authorIdentity(source);
        const target = targetByIdentity.get(key);
        if (!target) {
            if (!inserts.has(key)) {
                inserts.set(key, {
                    library_id: targetLibraryId,
                    eid: source.eid,
                    platform: source.platform,
                    ...copied(source),
                });
            }
            continue;
        }
        authorMap.set(source.id, target.id);
        if (target.delete_status === DeleteStatus.ACTIVE) continue;

        // Deleting the author released its avatar files, so it starts again from the source's avatar.
        const now = Temporal.Now.instant();
        await tx
            .update(Author)
            .set({ ...copied(source), delete_status: DeleteStatus.ACTIVE, delete_time: null, update_time: now })
            .where(eq(Author.id, target.id));
        // Another source author with this identity (from another library) now finds it active.
        target.delete_status = DeleteStatus.ACTIVE;
        changedAuthorIds.push(target.id);
    }

    if (inserts.size > 0) {
        const inserted = await tx
            .insert(Author)
            .values([...inserts.values()])
            .returning({ id: Author.id, platform: Author.platform, eid: Author.eid });
        const insertedByIdentity = new Map(inserted.map((author) => [authorIdentity(author), author.id]));
        for (const source of sourceAuthors) {
            const id = insertedByIdentity.get(authorIdentity(source));
            if (id) authorMap.set(source.id, id);
        }
        changedAuthorIds.push(...inserted.map((author) => author.id));
    }
    await markChanged(tx, Aspect.AUTHOR_AVATAR_SOURCE, changedAuthorIds, Priority.CHANGE);
    return authorMap;
}

const tagColumns = {
    tag_name: Tag.name,
    tag_normalized: Tag.normalized_name,
    tag_color: Tag.color,
    tag_status: Tag.status,
    tag_source: Tag.source,
    tag_source_field: Tag.source_field,
};
type TagInfo = {
    tag_name: string;
    tag_normalized: string;
    tag_color: string | null;
    tag_status: (typeof Tag.$inferSelect)["status"];
    tag_source: (typeof Tag.$inferSelect)["source"];
    tag_source_field: string | null;
};

const loadPostTags = (tx: Transaction, postIds: string[]) =>
    postIds.length > 0
        ? tx
              .select({ post_id: PostTag.post_id, link_source: PostTag.source, ...tagColumns })
              .from(PostTag)
              .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
              .where(inArray(PostTag.post_id, postIds))
        : Promise.resolve([]);

const loadMediaTags = (tx: Transaction, mediaIds: string[]) =>
    mediaIds.length > 0
        ? tx
              .select({ media_id: MediaTag.media_id, link_source: MediaTag.source, ...tagColumns })
              .from(MediaTag)
              .innerJoin(Tag, eq(MediaTag.tag_id, Tag.id))
              .where(inArray(MediaTag.media_id, mediaIds))
        : Promise.resolve([]);

/** Finds or creates in the target library a tag for each normalized name, keyed by that name. */
async function mapTags(tx: Transaction, targetLibraryId: string, tags: TagInfo[]) {
    const targetTagMap = new Map<string, string>();
    const unique = new Map<string, TagInfo>();
    for (const tag of tags) if (!unique.has(tag.tag_normalized)) unique.set(tag.tag_normalized, tag);
    if (unique.size === 0) return targetTagMap;

    const existingTargetTags = await tx.select().from(Tag).where(eq(Tag.library_id, targetLibraryId));
    for (const [normalizedName, info] of unique.entries()) {
        const matched = existingTargetTags.find((tag) => tag.normalized_name === normalizedName);
        if (matched) {
            targetTagMap.set(normalizedName, matched.id);
            continue;
        }

        const [inserted] = await tx
            .insert(Tag)
            .values({
                name: info.tag_name,
                normalized_name: normalizedName,
                color: info.tag_color,
                library_id: targetLibraryId,
                status: info.tag_status,
                source: info.tag_source,
                source_field: info.tag_source_field,
            })
            .returning({ id: Tag.id });
        if (inserted) targetTagMap.set(normalizedName, inserted.id);
    }
    return targetTagMap;
}
