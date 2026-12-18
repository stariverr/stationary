import { type Transaction } from "@/global/db";
import { Post, Media, Author, DeleteStatus, EntityType, PostFormat, SyncStatus, TagSource } from "@/db/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import { avatarOrigin } from "@/features/author/avatar-pipeline";
import { lockActiveLibraryForWrite } from "@/features/library/access";
import { refreshMediaSyncStatus, refreshPostSyncStatus } from "@/features/media/composition";
import { releaseMediaAssets } from "@/features/media/release";
import { renumberPostMedia } from "@/features/media/sort-order";
import { deleteNotes } from "@/features/note/note-service";
import { deleteRatings } from "@/features/rating/rating-service";
import { markChanged } from "@/infra/queue/changes";
import { Aspect } from "@/infra/queue/pipelines";
import { Priority } from "@/infra/queue/policy";
import { normalizeExternalId, assertUniqueExternalIds } from "@/lib/utils/media-identity";
import { unedited } from "@/features/media/ownership";
import { reconcileBodyImages } from "@/features/post/body-images";
import { syncPostCover } from "@/features/post/cover";
import { syncPostRefs } from "@/features/post/refs";
import { syncImportedSources, type ImportTarget } from "./media-sources";
import type { PostItemData, MediaItemData } from "./schema";
import { loadTagLookup, syncEntityTags } from "./tag-sync";

export async function saveIngestMetadata(postData: PostItemData, targetLibraryId: string, tx: Transaction) {
    await lockActiveLibraryForWrite(tx, targetLibraryId);

    const postExternalId = normalizeExternalId(postData.external_id, "post.external_id");
    const mediaItems = postData.media.map((media, index) => ({
        ...media,
        external_id: normalizeExternalId(media.external_id, `media[${index}].external_id`),
    }));
    assertUniqueExternalIds(
        mediaItems.map((media) => media.external_id),
        `media in post ${postExternalId}`,
    );

    // 1. Author logic
    let authorId: string | null = null;
    const avatarUrl = postData.author.avatar_file_url || null;
    if (postData.author.external_id && postData.platform) {
        const results = await tx
            .insert(Author)
            .values({
                library_id: targetLibraryId,
                eid: postData.author.external_id,
                short_eid: postData.author.short_id ?? "",
                signature: postData.author.signature ?? "",
                nickname: postData.author.name,
                platform: postData.platform,
                avatar_source_url: avatarUrl,
            })
            .onConflictDoUpdate({
                target: [Author.library_id, Author.platform, Author.eid],
                set: {
                    nickname: postData.author.name,
                    short_eid: postData.author.short_id ?? undefined,
                    signature: postData.author.signature ?? undefined,
                    delete_status: DeleteStatus.ACTIVE,
                    delete_time: null,
                    // A fresh avatar URL from the platform replaces any other wanted source.
                    ...(avatarUrl ? { avatar_source_url: avatarUrl, avatar_source_file_id: null } : {}),
                },
            })
            .returning();
        const author = results[0];
        if (author) {
            authorId = author.id;
            const origin = avatarOrigin(author);
            if (origin && origin !== author.avatar_origin && origin !== author.avatar_error_origin) {
                await markChanged(tx, Aspect.AUTHOR_AVATAR_SOURCE, [author.id], Priority.CHANGE);
            }
        }
    }

    // 2. Post logic
    let postId: string;
    // A deleted post is history: importing it again creates a new post. One in the recycle bin is restored below.
    const existingPost = await tx.query.Post.findFirst({
        where: {
            library_id: targetLibraryId,
            source: postData.platform,
            eid: postExternalId,
            delete_status: DeleteStatus.ACTIVE,
        },
    });

    // Partial data only fills what is missing and never removes anything (docs/external_api.contract.md "Partial data").
    const partial = postData.partial;

    // The description as saved once this import is written, and the inline images the import offers for it; null
    // when the import leaves the description and its images alone.
    let body: { description: string; format: PostFormat; offered: PostItemData["inline_images"] } | null = null;

    if (existingPost && partial) {
        postId = existingPost.id;
        const filled = unedited(
            {
                ...(existingPost.title === "" ? { title: postData.title } : {}),
                ...(!existingPost.published_time && postData.published_time ? { published_time: postData.published_time } : {}),
            },
            existingPost.user_edited_fields,
        );
        // An empty description is filled with its format and inline images; otherwise partial data leaves all three alone.
        if (existingPost.description === "" && postData.description !== "" && !existingPost.user_edited_fields.includes("description")) {
            body = { description: postData.description, format: postData.format, offered: postData.inline_images };
        }
        await tx
            .update(Post)
            .set({
                ...filled,
                ...(body ? { description: body.description, format: body.format } : {}),
                ...(!existingPost.url ? { url: postData.url } : {}),
                ...(existingPost.author_name === "" ? { author_name: postData.author.name } : {}),
                ...(!existingPost.author_external_id ? { author_external_id: postData.author.external_id || "" } : {}),
                ...(!existingPost.author_id ? { author_id: authorId } : {}),
                update_time: Temporal.Now.instant(),
            })
            .where(eq(Post.id, postId));
    } else if (existingPost) {
        postId = existingPost.id;
        // The description and its format are one: once the user edited the description, imports keep both. The images
        // the edited description still references take the offered addresses, so a broken one can be repaired.
        const bodyEdited = existingPost.user_edited_fields.includes("description");
        body = bodyEdited
            ? { description: existingPost.description, format: existingPost.format, offered: postData.inline_images }
            : { description: postData.description, format: postData.format, offered: postData.inline_images };
        // Fields the user edited stay as they set them (docs/ingest.md "The sync never undoes the user's fixes").
        const postUpdateData: Partial<typeof Post.$inferInsert> = {
            ...unedited(
                {
                    title: postData.title,
                    description: postData.description,
                    ...(postData.published_time ? { published_time: postData.published_time } : {}),
                },
                existingPost.user_edited_fields,
            ),
            format: body.format,
            kind: postData.kind,
            url: postData.url,
            tags: postData.tags,
            author_name: postData.author.name,
            author_external_id: postData.author.external_id || "",
            author_id: authorId,
            media_count: mediaItems.length,
            update_time: Temporal.Now.instant(),
            // Importing a post from the recycle bin restores it; its media are restored as the import reaches them.
            recycle_time: null,
            // A full import of a post the user saved puts it on the board; nothing takes it off again.
            ...(postData.is_context ? {} : { is_context: false }),
        };

        await tx.update(Post).set(postUpdateData).where(eq(Post.id, postId));
    } else {
        const postInsertData: typeof Post.$inferInsert = {
            eid: postExternalId,
            source: postData.platform,
            title: postData.title,
            description: postData.description,
            kind: postData.kind,
            format: postData.format,
            published_time: postData.published_time,
            tags: postData.tags,
            author_name: postData.author.name,
            author_external_id: postData.author.external_id || "",
            author_id: authorId,
            media_count: mediaItems.length,
            library_id: targetLibraryId,
            update_time: Temporal.Now.instant(),
            url: postData.url,
            sync_status: SyncStatus.PENDING,
            is_context: postData.is_context,
        };
        const results = await tx.insert(Post).values(postInsertData).returning({ id: Post.id, eid: Post.eid });
        postId = results[0].id;
        body = { description: postData.description, format: postData.format, offered: postData.inline_images };
    }

    if (body) {
        await reconcileBodyImages(
            tx,
            { id: postId, library_id: targetLibraryId, description: body.description, format: body.format },
            body.offered,
        );
    }

    // A partial import only fills a missing cover (docs/external_api.contract.md "Post covers").
    await syncPostCover(tx, { id: postId, library_id: targetLibraryId }, postData.cover, partial);

    const tagLookup =
        postData.tags?.length || mediaItems.some((media) => media.tags?.length) ? await loadTagLookup(targetLibraryId, tx) : undefined;

    if (!(existingPost && partial)) {
        await syncEntityTags(targetLibraryId, "post", postId, postData.tags || [], TagSource.SCRAPER, "post.tags", tagLookup, tx);
    }

    if (postData.refs) {
        await syncPostRefs(tx, { libraryId: targetLibraryId, postId, refs: postData.refs, partial });
    }

    // 3. Media sync
    const mediaEidSet = new Set(mediaItems.map((media) => media.external_id));
    // Deleted media are history like deleted posts: a media the import still lists comes back as a new row.
    const activeMediaRecords = await tx
        .select()
        .from(Media)
        .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)))
        .orderBy(asc(Media.sort_order), asc(Media.id));

    // A partial import keeps every media the post has and leaves them as they are; it only adds new ones after them.
    const keptAsIs = partial ? activeMediaRecords.filter((media) => mediaEidSet.has(media.eid)) : [];
    const keptAsIsEids = new Set(keptAsIs.map((media) => media.eid));
    const mediaToDelete = partial ? [] : activeMediaRecords.filter((media) => !mediaEidSet.has(media.eid));

    const mediaToDeleteIds = new Set(mediaToDelete.map((media) => media.id));
    if (mediaToDelete.length > 0) {
        const deleteTime = Temporal.Now.instant();
        const deletedMediaIds = [...mediaToDeleteIds];

        await tx
            .update(Media)
            .set({
                delete_status: DeleteStatus.DELETED,
                delete_time: deleteTime,
                update_time: deleteTime,
            })
            .where(and(inArray(Media.id, deletedMediaIds), eq(Media.delete_status, DeleteStatus.ACTIVE)));

        await deleteRatings(tx, EntityType.MEDIA, deletedMediaIds);
        await deleteNotes(tx, EntityType.MEDIA, deletedMediaIds);
        await releaseMediaAssets(tx, deletedMediaIds);
    }

    const retainedActiveMedia = activeMediaRecords.filter((media) => !mediaToDeleteIds.has(media.id));
    const findMedia = (records: (typeof Media.$inferSelect)[], mediaData: MediaItemData) =>
        records.find((media) => media.eid === mediaData.external_id);
    const mediaIds: string[] = partial ? activeMediaRecords.map((media) => media.id) : [];

    for (const mediaData of mediaItems) {
        if (keptAsIsEids.has(mediaData.external_id)) continue;
        const incomingPublishedTime = mediaData.published_time;
        const fallbackPublishedTime = incomingPublishedTime ?? postData.published_time;
        const media = findMedia(retainedActiveMedia, mediaData);

        let target: ImportTarget;

        if (!media) {
            const insertedMedia = await tx
                .insert(Media)
                .values({
                    eid: mediaData.external_id,
                    post_id: postId,
                    library_id: targetLibraryId,
                    source: postData.platform,
                    title: mediaData.title || "",
                    description: mediaData.description || "",
                    type: mediaData.type,
                    // Its final place, negated: below every order in use, and where renumberPostMedia moves it first.
                    sort_order: -(mediaIds.length + 1),
                    published_time: fallbackPublishedTime,
                    sync_status: SyncStatus.PENDING,
                    update_time: Temporal.Now.instant(),
                    // A partial import leaves a post in the recycle bin there, and its new media with it.
                    recycle_time: partial ? existingPost?.recycle_time : undefined,
                })
                .returning({ id: Media.id });
            target = { id: insertedMedia[0].id, type: mediaData.type, excluded_source_keys: [] };
        } else {
            // Fields the user edited stay as they set them, the type included, which then decides what sources the
            // media takes (docs/ingest.md "The sync never undoes the user's fixes").
            const edited = media.user_edited_fields;
            const updateData: Partial<typeof Media.$inferInsert> = {
                ...unedited(
                    {
                        title: mediaData.title || "",
                        description: mediaData.description || "",
                        type: mediaData.type,
                        ...(incomingPublishedTime || (!media.published_time && fallbackPublishedTime)
                            ? { published_time: incomingPublishedTime ?? fallbackPublishedTime }
                            : {}),
                    },
                    edited,
                ),
                update_time: Temporal.Now.instant(),
                // Importing a media from the recycle bin restores it.
                recycle_time: null,
            };
            await tx.update(Media).set(updateData).where(eq(Media.id, media.id));
            target = {
                id: media.id,
                type: edited.includes("type") ? media.type : mediaData.type,
                excluded_source_keys: media.excluded_source_keys,
            };
        }

        mediaIds.push(target.id);
        await syncEntityTags(targetLibraryId, "media", target.id, mediaData.tags || [], TagSource.SCRAPER, "media.tags", tagLookup, tx);

        await syncImportedSources(tx, target, mediaData);
    }

    await renumberPostMedia(tx, postId, mediaIds);
    if (partial && existingPost) {
        const restingInTrash = existingPost.recycle_time ? 0 : activeMediaRecords.filter((media) => media.recycle_time).length;
        await tx
            .update(Post)
            .set({ media_count: mediaIds.length - restingInTrash })
            .where(eq(Post.id, postId));
    }

    // The media's sources changed with the import; their status and the post's follow.
    await refreshMediaSyncStatus(tx, mediaIds);
    await refreshPostSyncStatus(tx, [postId]);

    return {
        postId,
        authorId,
        mediaIds,
    };
}
