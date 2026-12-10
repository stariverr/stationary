import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { Author, DeleteStatus, Library, Media, MediaTag, Post, PostRef, PostTag, Tag } from "@/db/schema";
import { db } from "@/global/db";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { relocate } from "@/infra/queue/store";
import { lockActiveLibraryForWrite, type LibraryAuth } from "./access";
import { LibraryMoveError, LibraryNotFoundError } from "./errors";
import type { LibraryMoveItemsInput } from "./schema";

export const uniqueIds = (ids: string[]) => Array.from(new Set(ids));

export const getAttachedMediaIds = (media: Pick<typeof Media.$inferSelect, "id" | "post_id">[]) =>
    media.filter((item) => item.post_id !== null).map((item) => item.id);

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
                      .select({ id: Post.id, author_id: Post.author_id, library_id: Post.library_id, source: Post.source, eid: Post.eid })
                      .from(Post)
                      .where(and(inArray(Post.id, input.post_ids), eq(Post.delete_status, DeleteStatus.ACTIVE), isNull(Post.recycle_time)))
                : [];

        // Items in the trash stay in their library: they are restored or deleted there.
        if (selectedPosts.length !== input.post_ids.length) {
            throw new LibraryMoveError("INVALID_PARAMETER", "One or more posts were not found or not active");
        }

        // A library holds one live post per source item, so a post the target already has cannot move in.
        const incomingPosts = selectedPosts.filter((post) => post.library_id !== input.target_library_id);
        if (incomingPosts.length > 0) {
            const [duplicate] = await tx
                .select({ id: Post.id })
                .from(Post)
                .where(
                    and(
                        eq(Post.library_id, input.target_library_id),
                        eq(Post.delete_status, DeleteStatus.ACTIVE),
                        or(...incomingPosts.map((post) => and(eq(Post.source, post.source), eq(Post.eid, post.eid)))),
                    ),
                )
                .limit(1);
            if (duplicate) {
                throw new LibraryMoveError("INVALID_PARAMETER", "One or more posts already exist in the target library");
            }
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

        const sourceAuthorIds = uniqueIds(selectedPosts.map((post) => post.author_id).filter((id): id is string => !!id));
        const sourceAuthors =
            sourceAuthorIds.length > 0
                ? await tx
                      .select()
                      .from(Author)
                      .where(and(inArray(Author.id, sourceAuthorIds), eq(Author.delete_status, DeleteStatus.ACTIVE)))
                : [];

        const authorMap = new Map<string, string>();

        if (sourceAuthors.length > 0) {
            // (library, platform, eid) is unique whatever the status, so the target's deleted authors count too: one
            // with the same identity is brought back rather than inserted beside it.
            const identity = (author: { platform: string; eid: string }) => `${author.platform}\u0000${author.eid}`;
            const targetAuthors = await tx
                .select({ id: Author.id, platform: Author.platform, eid: Author.eid, delete_status: Author.delete_status })
                .from(Author)
                .where(
                    and(
                        eq(Author.library_id, input.target_library_id),
                        or(...sourceAuthors.map((author) => and(eq(Author.platform, author.platform), eq(Author.eid, author.eid)))),
                    ),
                );
            const targetByIdentity = new Map(targetAuthors.map((author) => [identity(author), author]));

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
                const key = identity(source);
                const target = targetByIdentity.get(key);
                if (!target) {
                    if (!inserts.has(key)) {
                        inserts.set(key, {
                            library_id: input.target_library_id,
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
                const insertedByIdentity = new Map(inserted.map((author) => [identity(author), author.id]));
                for (const source of sourceAuthors) {
                    const id = insertedByIdentity.get(identity(source));
                    if (id) authorMap.set(source.id, id);
                }
                changedAuthorIds.push(...inserted.map((author) => author.id));
            }
            await markChanged(tx, Aspect.AUTHOR_AVATAR_SOURCE, changedAuthorIds, Priority.CHANGE);
        }

        const postTags =
            input.post_ids.length > 0
                ? await tx
                      .select({
                          post_id: PostTag.post_id,
                          link_source: PostTag.source,
                          tag_name: Tag.name,
                          tag_normalized: Tag.normalized_name,
                          tag_color: Tag.color,
                          tag_status: Tag.status,
                          tag_source: Tag.source,
                          tag_source_field: Tag.source_field,
                      })
                      .from(PostTag)
                      .innerJoin(Tag, eq(PostTag.tag_id, Tag.id))
                      .where(inArray(PostTag.post_id, input.post_ids))
                : [];

        // A post takes its live media; deleted ones are history and stay where they were.
        const livePostMedia = and(inArray(Media.post_id, input.post_ids), eq(Media.delete_status, DeleteStatus.ACTIVE));
        const postMediaRows = input.post_ids.length > 0 ? await tx.select({ id: Media.id }).from(Media).where(livePostMedia) : [];
        const postMediaIds = postMediaRows.map((media) => media.id);
        const allMovedMediaIds = uniqueIds([...input.media_ids, ...postMediaIds]);

        const mediaTags =
            allMovedMediaIds.length > 0
                ? await tx
                      .select({
                          media_id: MediaTag.media_id,
                          link_source: MediaTag.source,
                          tag_name: Tag.name,
                          tag_normalized: Tag.normalized_name,
                          tag_color: Tag.color,
                          tag_status: Tag.status,
                          tag_source: Tag.source,
                          tag_source_field: Tag.source_field,
                      })
                      .from(MediaTag)
                      .innerJoin(Tag, eq(MediaTag.tag_id, Tag.id))
                      .where(inArray(MediaTag.media_id, allMovedMediaIds))
                : [];

        const uniqueTagsMap = new Map<
            string,
            {
                name: string;
                color: string | null;
                status: (typeof Tag.$inferSelect)["status"];
                source: (typeof Tag.$inferSelect)["source"];
                sourceField: string | null;
            }
        >();

        for (const tag of [...postTags, ...mediaTags]) {
            if (!uniqueTagsMap.has(tag.tag_normalized)) {
                uniqueTagsMap.set(tag.tag_normalized, {
                    name: tag.tag_name,
                    color: tag.tag_color,
                    status: tag.tag_status,
                    source: tag.tag_source,
                    sourceField: tag.tag_source_field,
                });
            }
        }

        const targetTagMap = new Map<string, string>();
        if (uniqueTagsMap.size > 0) {
            const existingTargetTags = await tx.select().from(Tag).where(eq(Tag.library_id, input.target_library_id));

            for (const [normalizedName, info] of uniqueTagsMap.entries()) {
                const matched = existingTargetTags.find((tag) => tag.normalized_name === normalizedName);
                if (matched) {
                    targetTagMap.set(normalizedName, matched.id);
                    continue;
                }

                const [inserted] = await tx
                    .insert(Tag)
                    .values({
                        name: info.name,
                        normalized_name: normalizedName,
                        color: info.color,
                        library_id: input.target_library_id,
                        status: info.status,
                        source: info.source,
                        source_field: info.sourceField,
                    })
                    .returning({ id: Tag.id });
                if (inserted) {
                    targetTagMap.set(normalizedName, inserted.id);
                }
            }
        }

        let posts = 0;
        let media = 0;
        let postMedia = 0;
        const movedMediaIds: string[] = [];

        if (input.post_ids.length > 0) {
            for (const post of selectedPosts) {
                await tx
                    .update(Post)
                    .set({
                        library_id: input.target_library_id,
                        author_id: post.author_id ? authorMap.get(post.author_id) || null : null,
                    })
                    .where(eq(Post.id, post.id));
            }
            posts = selectedPosts.length;
            // A post's references go with it. Its context posts stay behind: they may be the context of other posts too.
            await tx.update(PostRef).set({ library_id: input.target_library_id }).where(inArray(PostRef.post_id, input.post_ids));

            const updatedPostMedia = await tx
                .update(Media)
                .set({ library_id: input.target_library_id })
                .where(livePostMedia)
                .returning({ id: Media.id });
            postMedia = updatedPostMedia.length;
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

        if (postTags.length > 0) {
            await tx.delete(PostTag).where(inArray(PostTag.post_id, input.post_ids));
            const newPostTags = postTags
                .map((tag) => {
                    const targetId = targetTagMap.get(tag.tag_normalized);
                    return targetId ? { post_id: tag.post_id, tag_id: targetId, source: tag.link_source } : null;
                })
                .filter((tag) => !!tag);
            if (newPostTags.length > 0) {
                await tx.insert(PostTag).values(newPostTags);
            }
        }

        if (mediaTags.length > 0) {
            await tx.delete(MediaTag).where(inArray(MediaTag.media_id, allMovedMediaIds));
            const newMediaTags = mediaTags
                .map((tag) => {
                    const targetId = targetTagMap.get(tag.tag_normalized);
                    return targetId ? { media_id: tag.media_id, tag_id: targetId, source: tag.link_source } : null;
                })
                .filter((tag) => !!tag);
            if (newMediaTags.length > 0) {
                await tx.insert(MediaTag).values(newMediaTags);
            }
        }

        // Queued work follows its subjects into the target library.
        await relocate(tx, movedMediaIds, input.target_library_id);
        await markChanged(tx, Aspect.MEDIA_LIBRARY, movedMediaIds, Priority.CHANGE);

        return { posts, media, post_media: postMedia };
    });

    return {
        posts: moved.posts,
        media: moved.media,
        post_media: moved.post_media,
    };
}
