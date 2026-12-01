import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import {
    AssetAiMetadata,
    AssetSearchDocument,
    DeleteStatus,
    DraftFile,
    DraftFileStatus,
    EntityType,
    ExternalApiToken,
    File as DbFile,
    FileStatus,
    Library,
    Post,
    User,
} from "@/db/schema";
import { ApiTokenService } from "@/features/auth/api-token";
import { deleteLibrary } from "@/features/library/delete-library";
import { LibraryDeleteError } from "@/features/library/errors";
import * as composition from "@/features/media/composition";
import * as storage from "@/features/media/storage";
import { createPost, CreatePostError } from "@/features/post/create-post";
import { db } from "@/global/db";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("deleteLibrary cleanup", () => {
    let ownerId: string;
    let targetLibraryId: string;
    let siblingLibraryId: string;
    const extraLibraryIds: string[] = [];
    const createdFileIds: string[] = [];

    const insertFile = async (status: FileStatus = FileStatus.ACTIVE) => {
        const id = crypto.randomUUID();
        const [file] = await db
            .insert(DbFile)
            .values({
                id,
                path: `v3/f/${id.slice(-2)}/${id}.bin`,
                bucket: "stationary-test",
                mime_type: "application/octet-stream",
                status,
            })
            .returning();
        createdFileIds.push(file!.id);
        return file!.id;
    };

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "lib-deleter" }).returning();
        ownerId = user!.id;

        const [targetLib, siblingLib] = await db
            .insert(Library)
            .values([
                { name: "to-delete", description: "", owner_id: ownerId },
                { name: "keep-me", description: "", owner_id: ownerId },
            ])
            .returning();
        targetLibraryId = targetLib!.id;
        siblingLibraryId = siblingLib!.id;
    });

    afterAll(async () => {
        const allLibraryIds = [targetLibraryId, siblingLibraryId, ...extraLibraryIds];
        await db.delete(Post).where(inArray(Post.library_id, allLibraryIds));
        await db.delete(AssetAiMetadata).where(inArray(AssetAiMetadata.library_id, allLibraryIds));
        await db.delete(AssetSearchDocument).where(inArray(AssetSearchDocument.library_id, allLibraryIds));
        await db.delete(DraftFile).where(inArray(DraftFile.library_id, allLibraryIds));
        await db.delete(ExternalApiToken).where(eq(ExternalApiToken.owner_id, ownerId));
        if (createdFileIds.length > 0) {
            await db.delete(DbFile).where(inArray(DbFile.id, createdFileIds));
        }
        await db.delete(Library).where(inArray(Library.id, allLibraryIds));
        await db.delete(User).where(eq(User.id, ownerId));
    });

    test("refuses to delete a non-empty library and cleans up DraftFile, ExternalApiToken, AssetSearchDocument, and AssetAiMetadata when empty", async () => {
        const draftFileStorageId = await insertFile(FileStatus.ACTIVE);
        const consumedFileStorageId = await insertFile(FileStatus.ACTIVE);
        const siblingDraftStorageId = await insertFile(FileStatus.ACTIVE);

        await db.insert(DraftFile).values([
            {
                file_id: draftFileStorageId,
                library_id: targetLibraryId,
                owner_id: ownerId,
                original_name: "pending.jpg",
                status: DraftFileStatus.DRAFT,
            },
            {
                file_id: consumedFileStorageId,
                library_id: targetLibraryId,
                owner_id: ownerId,
                original_name: "moved.jpg",
                status: DraftFileStatus.CONSUMED,
            },
            {
                file_id: siblingDraftStorageId,
                library_id: siblingLibraryId,
                owner_id: ownerId,
                original_name: "sibling.jpg",
                status: DraftFileStatus.DRAFT,
            },
        ]);

        const scopedToken = await ApiTokenService.generateToken(ownerId, "scoped-target", targetLibraryId);
        const siblingToken = await ApiTokenService.generateToken(ownerId, "scoped-sibling", siblingLibraryId);
        const accountToken = await ApiTokenService.generateToken(ownerId, "account-wide", null);

        await db.insert(AssetSearchDocument).values([
            {
                library_id: targetLibraryId,
                entity_type: EntityType.MEDIA,
                entity_id: crypto.randomUUID(),
                source: "UNKNOWN",
                content_hash: "hash-target",
            },
            {
                library_id: siblingLibraryId,
                entity_type: EntityType.MEDIA,
                entity_id: crypto.randomUUID(),
                source: "UNKNOWN",
                content_hash: "hash-sibling",
            },
        ]);

        await db.insert(AssetAiMetadata).values([
            {
                library_id: targetLibraryId,
                entity_type: EntityType.MEDIA,
                entity_id: crypto.randomUUID(),
                model: "test-model",
                prompt_version: "1",
                language: "en-US",
            },
            {
                library_id: siblingLibraryId,
                entity_type: EntityType.MEDIA,
                entity_id: crypto.randomUUID(),
                model: "test-model",
                prompt_version: "1",
                language: "en-US",
            },
        ]);

        const [blockingPost] = await db
            .insert(Post)
            .values({
                eid: crypto.randomUUID(),
                title: "blocking",
                description: "",
                media_count: 0,
                library_id: targetLibraryId,
            })
            .returning();

        await expect(deleteLibrary(targetLibraryId, { ownerId })).rejects.toMatchObject({
            name: LibraryDeleteError.name,
            kind: "NOT_EMPTY",
        });

        await db.update(Post).set({ delete_status: DeleteStatus.DELETED }).where(eq(Post.id, blockingPost!.id));

        await deleteLibrary(targetLibraryId, { ownerId });

        const [deletedLibrary] = await db.select().from(Library).where(eq(Library.id, targetLibraryId));
        expect(deletedLibrary?.delete_status).toBe(DeleteStatus.DELETED);

        expect(await db.select().from(DraftFile).where(eq(DraftFile.library_id, targetLibraryId))).toHaveLength(0);
        expect(await db.select().from(ExternalApiToken).where(eq(ExternalApiToken.library_id, targetLibraryId))).toHaveLength(0);
        expect(await db.select().from(AssetSearchDocument).where(eq(AssetSearchDocument.library_id, targetLibraryId))).toHaveLength(0);
        expect(await db.select().from(AssetAiMetadata).where(eq(AssetAiMetadata.library_id, targetLibraryId))).toHaveLength(0);

        const [draftStorage] = await db.select().from(DbFile).where(eq(DbFile.id, draftFileStorageId));
        expect(draftStorage?.status).toBe(FileStatus.DELETED);
        const [consumedStorage] = await db.select().from(DbFile).where(eq(DbFile.id, consumedFileStorageId));
        expect(consumedStorage?.status).toBe(FileStatus.ACTIVE);

        // Unrelated libraries and account-wide tokens are untouched.
        expect(await db.select().from(DraftFile).where(eq(DraftFile.library_id, siblingLibraryId))).toHaveLength(1);
        expect(await db.select().from(ExternalApiToken).where(eq(ExternalApiToken.id, siblingToken.token!.id))).toHaveLength(1);
        expect(await db.select().from(ExternalApiToken).where(eq(ExternalApiToken.id, accountToken.token!.id))).toHaveLength(1);
        expect(await db.select().from(AssetSearchDocument).where(eq(AssetSearchDocument.library_id, siblingLibraryId))).toHaveLength(1);
        expect(await db.select().from(AssetAiMetadata).where(eq(AssetAiMetadata.library_id, siblingLibraryId))).toHaveLength(1);
        expect(scopedToken.token?.library_id).toBe(targetLibraryId);
    });

    test("concurrent createPost waits on Library lock and fails when deleteLibrary commits first", async () => {
        const [raceLib] = await db.insert(Library).values({ name: "race-delete-wins", description: "", owner_id: ownerId }).returning();
        extraLibraryIds.push(raceLib!.id);

        const pausedAfterEmptyCheck = Promise.withResolvers<void>();
        const releaseDeleteCommit = Promise.withResolvers<void>();
        const originalSoftDelete = storage.softDeleteFiles;
        const softDeleteSpy = spyOn(storage, "softDeleteFiles").mockImplementation(async (client, fileIds, deleteTime) => {
            pausedAfterEmptyCheck.resolve();
            await releaseDeleteCommit.promise;
            return originalSoftDelete(client, fileIds, deleteTime);
        });

        try {
            const deletePromise = deleteLibrary(raceLib!.id, { ownerId });
            await pausedAfterEmptyCheck.promise;

            let writeSettled = false;
            const createPromise = createPost(
                { library_id: raceLib!.id, title: "raced post", description: "", tag_ids: [], media_items: [] },
                { ownerId },
            ).finally(() => {
                writeSettled = true;
            });

            // `createPost` must block on `lockActiveLibraryForWrite` (`FOR SHARE`) until `deleteLibrary` (`FOR UPDATE`) commits.
            await Bun.sleep(50);
            expect(writeSettled).toBe(false);

            releaseDeleteCommit.resolve();
            await expect(deletePromise).resolves.toMatchObject({ libraryUpdated: 1 });
            await expect(createPromise).rejects.toMatchObject({
                name: CreatePostError.name,
                kind: "NOT_FOUND",
            });

            const [libRow] = await db.select().from(Library).where(eq(Library.id, raceLib!.id));
            expect(libRow?.delete_status).toBe(DeleteStatus.DELETED);
            expect(await db.select().from(Post).where(eq(Post.library_id, raceLib!.id))).toHaveLength(0);
        } finally {
            releaseDeleteCommit.resolve();
            softDeleteSpy.mockRestore();
        }
    });

    test("concurrent deleteLibrary waits on Library lock and aborts as NOT_EMPTY when createPost commits first", async () => {
        const [raceLib] = await db.insert(Library).values({ name: "race-write-wins", description: "", owner_id: ownerId }).returning();
        extraLibraryIds.push(raceLib!.id);

        const pausedAfterPostInsert = Promise.withResolvers<void>();
        const releaseCreateCommit = Promise.withResolvers<void>();
        const originalRefreshPostSyncStatus = composition.refreshPostSyncStatus;
        const refreshSpy = spyOn(composition, "refreshPostSyncStatus").mockImplementation(async (tx, postIds, now) => {
            pausedAfterPostInsert.resolve();
            await releaseCreateCommit.promise;
            return originalRefreshPostSyncStatus(tx, postIds, now);
        });

        try {
            const createPromise = createPost(
                { library_id: raceLib!.id, title: "committed post", description: "", tag_ids: [], media_items: [] },
                { ownerId },
            );
            await pausedAfterPostInsert.promise;

            let deleteSettled = false;
            const deletePromise = deleteLibrary(raceLib!.id, { ownerId }).finally(() => {
                deleteSettled = true;
            });

            // `deleteLibrary` (`FOR UPDATE`) must block on `createPost`'s `FOR SHARE` lock until `createPost` commits.
            await Bun.sleep(50);
            expect(deleteSettled).toBe(false);

            releaseCreateCommit.resolve();
            const { postId } = await createPromise;
            await expect(deletePromise).rejects.toMatchObject({
                name: LibraryDeleteError.name,
                kind: "NOT_EMPTY",
            });

            const [libRow] = await db.select().from(Library).where(eq(Library.id, raceLib!.id));
            expect(libRow?.delete_status).toBe(DeleteStatus.ACTIVE);
            const posts = await db.select().from(Post).where(eq(Post.library_id, raceLib!.id));
            expect(posts.map((post) => post.id)).toEqual([postId]);
        } finally {
            releaseCreateCommit.resolve();
            refreshSpy.mockRestore();
        }
    });
});
