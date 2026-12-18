import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as dns from "node:dns/promises";
import { and, eq, inArray, sql } from "drizzle-orm";
import importRouter from "@/api/import";
import {
    Author,
    AvFile,
    DeleteStatus,
    DraftFile,
    DraftFileStatus,
    File as DbFile,
    FileStatus,
    Library,
    Media,
    MediaCaption,
    MediaCover,
    MediaLyrics,
    MediaOriginal,
    MediaPreview,
    MediaType,
    PostSource,
    PreviewSize,
    SyncStatus,
    User,
    AssetEmbedding,
} from "@/db/schema";
import { avatarPipeline } from "@/features/author/avatar-pipeline";
import { confirmDraftUpload, listDraftFiles, presignDraftUpload } from "@/features/import/draft-files";
import { ImportError } from "@/features/import/errors";
import { mediaPreviewKind } from "@/features/media/preview";
import { renderAndStorePreview, type PreviewState } from "@/features/media/preview-pipeline";
import { activateFile, createPendingFile, FileActivationError, fileKey, markFileUploaded } from "@/features/media/storage";
import { db } from "@/global/db";
import { deleteSessions, sessionToken } from "./session";
import { env } from "@/global/env";
import { s3 } from "@/global/s3";
import type { ReconcileContext } from "@/infra/queue/types";

const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;
const V3_KEY_PATTERN = /^v3\/f\/[0-9a-f]{2}\/[0-9a-f-]+\.[a-z0-9]+$/;

describe("v3 immutable file keys and lifecycle helpers", () => {
    test("fileKey builds v3/f/<last2>/<id>.<ext> and normalizes extensions", () => {
        const id = "01900000-0000-7000-8000-0000000000ab";
        expect(fileKey(id, "JPG")).toBe(`v3/f/ab/${id}.jpg`);
        expect(fileKey(id, ".png")).toBe(`v3/f/ab/${id}.png`);
        expect(fileKey(id, "")).toBe(`v3/f/ab/${id}.bin`);
        expect(fileKey(id, "avif")).toMatch(V3_KEY_PATTERN);
    });

    test("activateFile throws FileActivationError when 0 rows match UPLOADED", async () => {
        const fakeTx = {
            update: () => ({
                set: () => ({
                    where: () => ({
                        returning: async () => [],
                    }),
                }),
            }),
        };
        await expect(activateFile(fakeTx as never, "01900000-0000-7000-8000-000000000001")).rejects.toBeInstanceOf(FileActivationError);
    });
});

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("file lifecycle and draft upload (DB)", () => {
    const cleanupLibraryIds: string[] = [];
    const cleanupUserIds: string[] = [];
    const cleanupFileIds: string[] = [];

    afterEach(async () => {
        if (cleanupLibraryIds.length > 0) {
            await db.delete(DraftFile).where(inArray(DraftFile.library_id, cleanupLibraryIds));
            const medias = await db.select({ id: Media.id }).from(Media).where(inArray(Media.library_id, cleanupLibraryIds));
            const mediaIds = medias.map((m) => m.id);
            if (mediaIds.length > 0) {
                await db.delete(MediaPreview).where(inArray(MediaPreview.media_id, mediaIds));
                await db.delete(MediaOriginal).where(inArray(MediaOriginal.media_id, mediaIds));
                await db.delete(MediaCover).where(inArray(MediaCover.media_id, mediaIds));
                await db.delete(MediaCaption).where(inArray(MediaCaption.media_id, mediaIds));
                await db.delete(MediaLyrics).where(inArray(MediaLyrics.media_id, mediaIds));
                await db.delete(Media).where(inArray(Media.id, mediaIds));
            }
            await db.delete(Author).where(inArray(Author.library_id, cleanupLibraryIds));
            await db.delete(Library).where(inArray(Library.id, cleanupLibraryIds));
            cleanupLibraryIds.length = 0;
        }
        if (cleanupFileIds.length > 0) {
            await db.delete(DbFile).where(inArray(DbFile.id, cleanupFileIds));
            cleanupFileIds.length = 0;
        }
        if (cleanupUserIds.length > 0) {
            await deleteSessions(cleanupUserIds);
            await db.delete(User).where(inArray(User.id, cleanupUserIds));
            cleanupUserIds.length = 0;
        }
    });

    async function setupLibraryAndUser() {
        const [user] = await db
            .insert(User)
            .values({ auth_id: `auth-${crypto.randomUUID()}`, name: "tester" })
            .returning();
        cleanupUserIds.push(user!.id);
        const [library] = await db.insert(Library).values({ name: "test-lib", description: "", owner_id: user!.id }).returning();
        cleanupLibraryIds.push(library!.id);
        const rawToken = await sessionToken(user!.id);
        return { userId: user!.id, libraryId: library!.id, rawToken };
    }

    databaseTest("re-downloading the same avatar creates two distinct v3 keys and soft-deletes the old File", async () => {
        const { libraryId } = await setupLibraryAndUser();
        const [author] = await db
            .insert(Author)
            .values({
                library_id: libraryId,
                eid: `eid-${crypto.randomUUID()}`,
                nickname: "alice",
                platform: PostSource.X,
                avatar_source_url: "https://example.test/avatar.jpg",
            })
            .returning();

        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
            (async () =>
                new Response(new Uint8Array([1, 2, 3]), {
                    status: 200,
                    headers: { "Content-Type": "image/jpeg" },
                })) as unknown as typeof fetch,
        );
        const writeSpy = spyOn(s3, "write").mockResolvedValue(undefined);
        // The avatar download goes through the outbound URL guard; answer its DNS lookup with a public address.
        const lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
        try {
            const ctx: ReconcileContext = {
                subjectKind: "author",
                subjectId: author!.id,
                libraryId,
                space: null,
                priority: 0,
                signal: new AbortController().signal,
                fence: async () => {},
            };

            await avatarPipeline.reconcile(ctx);
            const [afterFirst] = await db.select().from(Author).where(eq(Author.id, author!.id));
            const firstFileId = afterFirst!.avatar_file_id!;
            cleanupFileIds.push(firstFileId);
            const [firstFile] = await db.select().from(DbFile).where(eq(DbFile.id, firstFileId));
            expect(firstFile!.status).toBe(FileStatus.ACTIVE);
            expect(firstFile!.path).toMatch(V3_KEY_PATTERN);

            // Force a second download of the same avatar URL.
            await db.update(Author).set({ avatar_origin: null }).where(eq(Author.id, author!.id));
            await avatarPipeline.reconcile(ctx);

            const [afterSecond] = await db.select().from(Author).where(eq(Author.id, author!.id));
            const secondFileId = afterSecond!.avatar_file_id!;
            cleanupFileIds.push(secondFileId);
            expect(secondFileId).not.toBe(firstFileId);

            const [oldFile] = await db.select().from(DbFile).where(eq(DbFile.id, firstFileId));
            const [newFile] = await db.select().from(DbFile).where(eq(DbFile.id, secondFileId));
            expect(oldFile!.status).toBe(FileStatus.DELETED);
            expect(newFile!.status).toBe(FileStatus.ACTIVE);
            expect(newFile!.path).toMatch(V3_KEY_PATTERN);
            expect(newFile!.path).not.toBe(oldFile!.path);
        } finally {
            fetchSpy.mockRestore();
            writeSpy.mockRestore();
            lookupSpy.mockRestore();
        }
    });

    databaseTest("leaves the new avatar File in UPLOADED if the author is deleted during download", async () => {
        const { libraryId } = await setupLibraryAndUser();
        const [author] = await db
            .insert(Author)
            .values({
                library_id: libraryId,
                eid: `eid-${crypto.randomUUID()}`,
                nickname: "bob",
                platform: PostSource.X,
                avatar_source_url: "https://example.test/bob.jpg",
            })
            .returning();

        const beforeFiles = await db.select({ id: DbFile.id }).from(DbFile);
        const beforeIds = new Set(beforeFiles.map((f) => f.id));

        const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => {
            await db.update(Author).set({ delete_status: DeleteStatus.DELETED }).where(eq(Author.id, author!.id));
            return new Response(new Uint8Array([4, 5, 6]), { status: 200, headers: { "Content-Type": "image/jpeg" } });
        }) as unknown as typeof fetch);
        const writeSpy = spyOn(s3, "write").mockResolvedValue(undefined);
        // The avatar download goes through the outbound URL guard; answer its DNS lookup with a public address.
        const lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
        try {
            await avatarPipeline.reconcile({
                subjectKind: "author",
                subjectId: author!.id,
                libraryId,
                space: null,
                priority: 0,
                signal: new AbortController().signal,
                fence: async () => {},
            });

            const afterFiles = await db.select().from(DbFile);
            const created = afterFiles.filter((f) => !beforeIds.has(f.id));
            expect(created).toHaveLength(1);
            cleanupFileIds.push(created[0]!.id);
            expect(created[0]!.status).toBe(FileStatus.UPLOADED);
            expect(created[0]!.path).toMatch(V3_KEY_PATTERN);
        } finally {
            fetchSpy.mockRestore();
            writeSpy.mockRestore();
            lookupSpy.mockRestore();
        }
    });

    databaseTest("leaves preview File in UPLOADED when renderAndStorePreview loses the source race", async () => {
        const { libraryId } = await setupLibraryAndUser();
        const sourceFile = await createPendingFile(db, {
            bucket: env.S3_BUCKET,
            mimeType: "image/jpeg",
            extension: "jpg",
            size: 100,
        });
        await markFileUploaded(db, sourceFile.id);
        await activateFile(db, sourceFile.id);
        cleanupFileIds.push(sourceFile.id);

        const [media] = await db
            .insert(Media)
            .values({
                library_id: libraryId,
                eid: `media-${crypto.randomUUID()}`,
                title: "race",
                description: "",
                type: MediaType.IMAGE,
                sort_order: 0,
            })
            .returning();
        await db.insert(MediaOriginal).values({
            media_id: media!.id,
            file_id: sourceFile.id,
            status: SyncStatus.COMPLETED,
        });

        const state: PreviewState & { source: NonNullable<PreviewState["source"]> } = {
            subjectId: media!.id,
            source: { fileId: sourceFile.id, path: sourceFile.path, bucket: sourceFile.bucket, renderAs: MediaType.IMAGE },
            previews: [],
            activePreviewFileIds: new Set(),
        };

        const beforeFiles = await db.select({ id: DbFile.id }).from(DbFile);
        const beforeIds = new Set(beforeFiles.map((f) => f.id));

        const writeSpy = spyOn(s3, "write").mockResolvedValue(undefined);
        try {
            const persisted = await renderAndStorePreview({
                kind: mediaPreviewKind,
                state,
                size: PreviewSize.SMALL,
                preparedSource: {
                    render: async () => {
                        // Simulate source changing mid-render so DB check sees a different source_file_id (or none).
                        await db.delete(MediaOriginal).where(eq(MediaOriginal.media_id, media!.id));
                        return { buffer: new Uint8Array([9, 9]), width: 10, height: 10, size: 2 };
                    },
                    dispose: async () => {},
                },
            });
            expect(persisted).toBe(false);

            const afterFiles = await db.select().from(DbFile);
            const created = afterFiles.filter((f) => !beforeIds.has(f.id));
            expect(created).toHaveLength(1);
            cleanupFileIds.push(created[0]!.id);
            expect(created[0]!.status).toBe(FileStatus.UPLOADED);
            expect(created[0]!.path).toMatch(V3_KEY_PATTERN);
        } finally {
            writeSpy.mockRestore();
        }
    });

    databaseTest("rolls back business transaction when activateFile finds the File already claimed as PURGING", async () => {
        const { userId, libraryId } = await setupLibraryAndUser();
        const file = await createPendingFile(db, {
            bucket: env.S3_BUCKET,
            mimeType: "image/png",
            extension: "png",
            size: 42,
        });
        cleanupFileIds.push(file.id);
        await markFileUploaded(db, file.id);
        await db.update(DbFile).set({ status: FileStatus.PURGING }).where(eq(DbFile.id, file.id));

        await expect(
            db.transaction(async (tx) => {
                await tx.insert(DraftFile).values({
                    file_id: file.id,
                    library_id: libraryId,
                    owner_id: userId,
                    original_name: "claimed.png",
                    status: DraftFileStatus.DRAFT,
                });
                await activateFile(tx, file.id);
            }),
        ).rejects.toBeInstanceOf(FileActivationError);

        const drafts = await db.select().from(DraftFile).where(eq(DraftFile.file_id, file.id));
        expect(drafts).toHaveLength(0);
    });

    databaseTest(
        "presign creates PENDING File hidden from draft box, validates token/S3/size on confirm, and rejects cross-file confirm with 400",
        async () => {
            const { userId, libraryId, rawToken } = await setupLibraryAndUser();
            const auth = { ownerId: userId, scopedLibraryId: null };

            const presignSpy = spyOn(s3, "getUploadPresignedUrl").mockImplementation(async (key) => `https://s3.test/${key}`);
            const statSpy = spyOn(s3, "stat");
            try {
                const presignA = await presignDraftUpload({ library_id: libraryId, fileName: "a.png" }, auth);
                const presignB = await presignDraftUpload({ library_id: libraryId, fileName: "b.png" }, auth);
                cleanupFileIds.push(presignA.file_id, presignB.file_id);

                expect(presignA.path).toMatch(V3_KEY_PATTERN);
                expect("draft_file_id" in presignA).toBe(false);

                // Only presigned, never confirmed -> invisible in draft box, File is PENDING.
                expect(await listDraftFiles(libraryId, auth)).toEqual([]);
                const [fileA] = await db.select().from(DbFile).where(eq(DbFile.id, presignA.file_id));
                expect(fileA!.status).toBe(FileStatus.PENDING);

                // Confirming B with A's upload_token returns 400.
                const crossRes = await importRouter.request("/draft/confirm", {
                    method: "POST",
                    headers: { Authorization: `Bearer ${rawToken}`, "Content-Type": "application/json" },
                    body: JSON.stringify({
                        library_id: libraryId,
                        file_id: presignB.file_id,
                        fileName: "b.png",
                        path: presignB.path,
                        bucket: presignB.bucket,
                        mime_type: presignB.mime_type,
                        size: 123,
                        upload_token: presignA.upload_token,
                    }),
                });
                expect(crossRes.status).toBe(400);

                // Confirming before S3 upload returns 400 and keeps File PENDING.
                statSpy.mockResolvedValueOnce(null);
                const missingRes = await importRouter.request("/draft/confirm", {
                    method: "POST",
                    headers: { Authorization: `Bearer ${rawToken}`, "Content-Type": "application/json" },
                    body: JSON.stringify({
                        library_id: libraryId,
                        file_id: presignA.file_id,
                        fileName: "a.png",
                        path: presignA.path,
                        bucket: presignA.bucket,
                        mime_type: presignA.mime_type,
                        size: 999,
                        upload_token: presignA.upload_token,
                    }),
                });
                expect(missingRes.status).toBe(400);
                const [stillPending] = await db.select().from(DbFile).where(eq(DbFile.id, presignA.file_id));
                expect(stillPending!.status).toBe(FileStatus.PENDING);

                // Confirming after S3 upload overrides client-reported size with ContentLength.
                statSpy.mockResolvedValueOnce({ size: 2048 });
                const confirmed = await confirmDraftUpload(
                    {
                        library_id: libraryId,
                        file_id: presignA.file_id,
                        fileName: "a.png",
                        path: presignA.path,
                        bucket: presignA.bucket,
                        mime_type: presignA.mime_type,
                        size: 999_999,
                        upload_token: presignA.upload_token,
                    },
                    auth,
                );
                expect(confirmed.size).toBe(2048);

                const [activeFileA] = await db.select().from(DbFile).where(eq(DbFile.id, presignA.file_id));
                expect(activeFileA!.status).toBe(FileStatus.ACTIVE);
                expect(activeFileA!.size).toBe(2048);

                const listed = await listDraftFiles(libraryId, auth);
                expect(listed).toHaveLength(1);
                expect(listed[0]!.id).toBe(confirmed.id);

                // Re-confirming throws ImportError("CONFLICT"), not bare Error.
                await expect(
                    confirmDraftUpload(
                        {
                            library_id: libraryId,
                            file_id: presignA.file_id,
                            fileName: "a.png",
                            path: presignA.path,
                            bucket: presignA.bucket,
                            mime_type: presignA.mime_type,
                            size: 2048,
                            upload_token: presignA.upload_token,
                        },
                        auth,
                    ),
                ).rejects.toBeInstanceOf(ImportError);
            } finally {
                presignSpy.mockRestore();
                statSpy.mockRestore();
            }
        },
    );

    databaseTest("invariant: every v3 ACTIVE File is referenced by at least one table", async () => {
        const orphans = await db.execute(sql`
            SELECT ${DbFile.id}
            FROM ${DbFile}
            WHERE ${DbFile.status} = ${FileStatus.ACTIVE}
              AND ${DbFile.path} LIKE 'v3/%'
              AND NOT EXISTS (SELECT 1 FROM ${Author} WHERE ${Author.avatar_file_id} = ${DbFile.id} OR ${Author.avatar_thumb_file_id} = ${DbFile.id} OR ${Author.avatar_source_file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${Library} WHERE ${Library.cover_file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${MediaOriginal} WHERE ${MediaOriginal.file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${MediaCover} WHERE ${MediaCover.file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${MediaPreview} WHERE ${MediaPreview.file_id} = ${DbFile.id} OR ${MediaPreview.source_file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${MediaCaption} WHERE ${MediaCaption.vtt_file_id} = ${DbFile.id} OR ${MediaCaption.source_file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${MediaLyrics} WHERE ${MediaLyrics.lrc_file_id} = ${DbFile.id} OR ${MediaLyrics.source_file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${DraftFile} WHERE ${DraftFile.file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${AvFile} WHERE ${AvFile.file_id} = ${DbFile.id})
              AND NOT EXISTS (SELECT 1 FROM ${AssetEmbedding} WHERE ${AssetEmbedding.source_file_id} = ${DbFile.id})
        `);
        expect(orphans.rows).toHaveLength(0);
    });
});
