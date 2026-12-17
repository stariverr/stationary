import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import * as v from "valibot";
import {
    Author,
    DeleteStatus,
    File,
    FileStatus,
    JobQueue,
    Library,
    Media,
    MediaCaption,
    MediaCover,
    MediaOriginal,
    MediaType,
    Post,
    PostRef,
    PostRefKind,
    PostSource,
    SourceErrorKind,
    SyncStatus,
} from "@/db/schema";
import { downloadPipeline } from "@/features/ingest/download-pipeline";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { PostItemSchema } from "@/features/ingest/schema";
import { LibraryMoveError } from "@/features/library/errors";
import { moveLibraryItems } from "@/features/library/move-items";
import { batchRestorePost, trashPost } from "@/features/post/lifecycle";
import { loadPostContextRefs } from "@/features/post/refs";
import { db } from "@/global/db";
import { s3 } from "@/global/s3";
import { Priority } from "@/infra/queue/policy";
import type { ReconcileContext } from "@/infra/queue/types";

/**
 * Moving posts with their context posts (docs/content_model.zh-Hans.md "4.5 跨库移动"), and copying the files of copied
 * context posts (docs/ingest.md "Source row state"). Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable
 * instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("moving posts with their context", () => {
    const ownerId = crypto.randomUUID();
    const libraryIds: string[] = [];
    const fileIds: string[] = [];

    type Ref = { kind: PostRefKind; to: string };
    type Sent = { author?: string; refs?: Ref[]; is_context?: boolean; media?: string[] };

    const newLibrary = async () => {
        const [library] = await db.insert(Library).values({ name: "move-context", description: "", owner_id: ownerId }).returning();
        libraryIds.push(library!.id);
        return library!.id;
    };

    /** Imports a post into a library as a client would. */
    const send = async (libraryId: string, eid: string, sent: Sent = {}) => {
        const postData = v.parse(PostItemSchema, {
            title: `post ${eid}`,
            external_id: eid,
            author: { external_id: sent.author ?? "alice", name: sent.author ?? "alice" },
            platform: PostSource.X,
            is_context: sent.is_context,
            refs: sent.refs?.map((ref) => ({
                kind: ref.kind,
                platform: PostSource.X,
                external_id: ref.to,
                url: `https://x.example/${ref.to}`,
            })),
            media: (sent.media ?? []).map((mediaEid) => ({
                external_id: mediaEid,
                type: MediaType.IMAGE,
                originals: [{ source_key: "image", kind: "IMAGE", url: `https://cdn.example/${mediaEid}.jpg` }],
            })),
        });
        return (await IngestPipeline.processPostIngest({ postData, targetLibraryId: libraryId })).postId;
    };
    const context = (libraryId: string, eid: string, sent: Sent = {}) => send(libraryId, eid, { ...sent, is_context: true });

    const quote = (to: string) => ({ kind: PostRefKind.QUOTE, to });
    const reply = (to: string) => ({ kind: PostRefKind.REPLY, to });
    const root = (to: string) => ({ kind: PostRefKind.REPLY_ROOT, to });

    const move = (target: string, postIds: string[]) =>
        moveLibraryItems({ target_library_id: target, post_ids: postIds, media_ids: [] }, { ownerId });

    const post = async (id: string) => (await db.select().from(Post).where(eq(Post.id, id)))[0]!;
    /** The live post a library holds for an item, if any. */
    const liveIn = async (libraryId: string, eid: string) =>
        (
            await db
                .select()
                .from(Post)
                .where(and(eq(Post.library_id, libraryId), eq(Post.eid, eid), eq(Post.delete_status, DeleteStatus.ACTIVE)))
        )[0];
    const mediaOf = (postId: string) =>
        db
            .select()
            .from(Media)
            .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)));

    const newFile = async () => {
        const [file] = await db
            .insert(File)
            .values({
                mime_type: "image/jpeg",
                extension: "jpg",
                size: 3,
                path: `move-context-test/${crypto.randomUUID()}.jpg`,
                bucket: "stationary-test",
                status: FileStatus.ACTIVE,
            })
            .returning();
        fileIds.push(file!.id);
        return file!;
    };

    /** Completes the originals of a post's media as if they were downloaded, each with a file of its own. */
    const completeOriginals = async (postId: string) => {
        const files = [];
        for (const media of await mediaOf(postId)) {
            const file = await newFile();
            files.push(file);
            await db
                .update(MediaOriginal)
                .set({ file_id: file.id, status: SyncStatus.COMPLETED })
                .where(eq(MediaOriginal.media_id, media.id));
        }
        return files;
    };

    /** A video media of the post with only a completed cover, so a download run has only the cover to fetch. */
    const coverOnlyMedia = async (postId: string, libraryId: string) => {
        const file = await newFile();
        const [media] = await db
            .insert(Media)
            .values({
                eid: crypto.randomUUID(),
                post_id: postId,
                library_id: libraryId,
                sort_order: 0,
                title: "",
                description: "",
                type: MediaType.VIDEO,
                sync_status: SyncStatus.COMPLETED,
            })
            .returning();
        await db.insert(MediaCover).values({ media_id: media!.id, file_id: file.id, status: SyncStatus.COMPLETED });
        return { media: media!, file };
    };

    /** Runs the download of a media's cover, the one file these tests copy. */
    const reconcile = async (mediaId: string, libraryId: string) => {
        const [cover] = await db.select({ id: MediaCover.id }).from(MediaCover).where(eq(MediaCover.media_id, mediaId));
        const ctx: ReconcileContext = {
            subjectKind: "media_cover",
            subjectId: cover!.id,
            libraryId,
            space: null,
            priority: Priority.CHANGE,
            signal: new AbortController().signal,
            fence: async () => {},
        };
        return downloadPipeline.reconcile(ctx);
    };

    afterEach(() => {
        spyOn(s3, "copy").mockRestore();
    });

    afterAll(async () => {
        const media = await db.select({ id: Media.id }).from(Media).where(inArray(Media.library_id, libraryIds));
        const mediaIds = media.map((row) => row.id);
        if (mediaIds.length > 0) {
            for (const table of [MediaOriginal, MediaCover, MediaCaption]) {
                const rows = await db.select().from(table).where(inArray(table.media_id, mediaIds));
                for (const row of rows) if ("file_id" in row && row.file_id) fileIds.push(row.file_id);
                await db.delete(table).where(inArray(table.media_id, mediaIds));
            }
        }
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(PostRef).where(inArray(PostRef.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await db.delete(Author).where(inArray(Author.library_id, libraryIds));
        if (fileIds.length > 0) await db.delete(File).where(inArray(File.id, fileIds));
        await db.delete(Library).where(inArray(Library.id, libraryIds));
    });

    test("a reply takes its quote, parent chain, root and the author's thread along", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const r = await context(a, "r", { author: "bob" });
        const p = await context(a, "p", { author: "bob", refs: [reply("r"), root("r")] });
        const q = await context(a, "q", { author: "carol" });
        const m = await send(a, "m", { refs: [reply("p"), root("r"), quote("q")], media: ["m-img"] });
        const t = await context(a, "t", { refs: [reply("m"), root("r")] });

        expect(await move(b, [m])).toEqual({ posts: 1, media: 0, post_media: 1 });

        for (const id of [r, p, q, t]) expect((await post(id)).library_id).toBe(b);
        const refs = await loadPostContextRefs(m);
        expect(refs.root?.post_id).toBe(r);
        expect(refs.parents.map((node) => node.post_id)).toEqual([p, r]);
        expect(refs.quotes.map((node) => node.post_id)).toEqual([q]);
        expect(refs.thread).toEqual([t]);
        for (const eid of ["r", "p", "q", "m", "t"]) expect(await liveIn(a, eid)).toBeUndefined();
        const movedRefs = await db
            .select({ library_id: PostRef.library_id })
            .from(PostRef)
            .where(inArray(PostRef.post_id, [p, m, t]));
        expect(new Set(movedRefs.map((ref) => ref.library_id))).toEqual(new Set([b]));
    });

    test("a root another reply still needs is copied, with its files left to the download pipeline", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const r = await context(a, "r", { author: "bob", media: ["r-img"] });
        const [file] = await completeOriginals(r);
        const m1 = await send(a, "m1", { refs: [reply("r"), root("r")] });
        const m2 = await send(a, "m2", { refs: [reply("r"), root("r")] });
        const copy = spyOn(s3, "copy");

        await move(b, [m1]);

        expect(copy).not.toHaveBeenCalled();
        expect(await post(r)).toMatchObject({ library_id: a, delete_status: DeleteStatus.ACTIVE });
        expect((await liveIn(a, "m2"))?.id).toBe(m2);
        const [sourceMedia] = await mediaOf(r);
        const [sourceOriginal] = await db.select().from(MediaOriginal).where(eq(MediaOriginal.media_id, sourceMedia!.id));
        expect(sourceOriginal).toMatchObject({ status: SyncStatus.COMPLETED, file_id: file!.id });

        const copied = (await liveIn(b, "r"))!;
        expect(copied.id).not.toBe(r);
        expect(copied.is_context).toBe(true);
        const [copiedMedia] = await mediaOf(copied.id);
        expect(copiedMedia).toMatchObject({ library_id: b, sync_status: SyncStatus.PENDING });
        const [copiedOriginal] = await db.select().from(MediaOriginal).where(eq(MediaOriginal.media_id, copiedMedia!.id));
        expect(copiedOriginal).toMatchObject({
            status: SyncStatus.PENDING,
            file_id: null,
            copy_file_id: file!.id,
            source_key: "image",
            source_urls: ["https://cdn.example/r-img.jpg"],
        });
        const queued = await db
            .select({ library_id: JobQueue.library_id })
            .from(JobQueue)
            .where(and(eq(JobQueue.subject_id, copiedOriginal!.id), eq(JobQueue.pipeline, "download:media_original")));
        expect(queued).toEqual([{ library_id: b }]);

        const refs = await loadPostContextRefs(m1);
        expect(refs.root?.post_id).toBe(copied.id);
        expect(refs.parents.map((node) => node.post_id)).toEqual([copied.id]);
    });

    test("every shared part is copied and the rest moves", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const r = await context(a, "r", { author: "bob" });
        const p = await context(a, "p", { author: "bob", refs: [reply("r"), root("r")] });
        const q = await context(a, "q", { author: "carol" });
        const m1 = await send(a, "m1", { refs: [reply("p"), root("r"), quote("q")] });
        await send(a, "m2", { refs: [reply("p"), root("r")] });

        await move(b, [m1]);

        expect((await post(q)).library_id).toBe(b);
        expect((await post(p)).library_id).toBe(a);
        expect((await post(r)).library_id).toBe(a);
        const copiedP = (await liveIn(b, "p"))!;
        const copiedR = (await liveIn(b, "r"))!;
        expect([copiedP.id, copiedR.id]).not.toContain(p);
        expect([copiedP.id, copiedR.id]).not.toContain(r);
        const refs = await loadPostContextRefs(m1);
        expect(refs.parents.map((node) => node.post_id)).toEqual([copiedP.id, copiedR.id]);
        expect(refs.root?.post_id).toBe(copiedR.id);
        expect(refs.quotes.map((node) => node.post_id)).toEqual([q]);
        // The source keeps the whole chain of the reply that stayed.
        const staying = await loadPostContextRefs((await liveIn(a, "m2"))!.id);
        expect(staying.parents.map((node) => node.post_id)).toEqual([p, r]);
    });

    test("a saved post replaces the target's context copy of it, which goes with what only it kept", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const z = await context(b, "z");
        const d = await context(b, "m", { refs: [quote("z")] });
        const x = await send(b, "x", { refs: [reply("m")] });
        const q = await context(a, "q");
        const m = await send(a, "m", { refs: [quote("q")] });

        await move(b, [m]);

        expect((await post(d)).delete_status).toBe(DeleteStatus.DELETED);
        expect((await post(z)).delete_status).toBe(DeleteStatus.DELETED);
        expect(await post(m)).toMatchObject({ library_id: b, is_context: false, delete_status: DeleteStatus.ACTIVE });
        expect((await post(q)).library_id).toBe(b);
        const refs = await loadPostContextRefs(x);
        expect(refs.parents.map((node) => node.post_id)).toEqual([m]);
    });

    test("a post the target has saved, even in the trash, refuses the move and changes nothing", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const q = await context(a, "q");
        const m = await send(a, "m", { refs: [quote("q")] });
        const saved = await send(b, "m");

        await expect(move(b, [m])).rejects.toBeInstanceOf(LibraryMoveError);
        await trashPost(saved);
        await expect(move(b, [m])).rejects.toBeInstanceOf(LibraryMoveError);

        expect((await post(m)).library_id).toBe(a);
        expect((await post(q)).library_id).toBe(a);
        expect(await liveIn(b, "q")).toBeUndefined();
    });

    test("context the target already has stays behind, and goes once nothing in the source needs it", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const c1 = await context(a, "c1");
        const c2 = await context(a, "c2");
        const m = await send(a, "m", { refs: [quote("c1"), reply("c2")] });
        await send(a, "n", { refs: [quote("c2")] });
        const targetC1 = await context(b, "c1");
        const targetC2 = await context(b, "c2");
        await send(b, "y", { refs: [quote("c1"), quote("c2")] });

        await move(b, [m]);

        expect((await post(c1)).delete_status).toBe(DeleteStatus.DELETED);
        expect(await post(c2)).toMatchObject({ library_id: a, delete_status: DeleteStatus.ACTIVE });
        const refs = await loadPostContextRefs(m);
        expect(refs.quotes.map((node) => node.post_id)).toEqual([targetC1]);
        expect(refs.parents.map((node) => node.post_id)).toEqual([targetC2]);
        const inTarget = await db
            .select({ id: Post.id })
            .from(Post)
            .where(and(eq(Post.library_id, b), inArray(Post.eid, ["c1", "c2"]), eq(Post.delete_status, DeleteStatus.ACTIVE)));
        expect(inTarget.map((row) => row.id).sort()).toEqual([targetC1, targetC2].sort());
    });

    test("context in the trash moves along, stays in the trash, and completes the chain once restored", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const q = await context(a, "q", { media: ["q-img"] });
        const m = await send(a, "m", { refs: [quote("q")] });
        await trashPost(q);

        await move(b, [m]);

        const moved = await post(q);
        expect(moved.library_id).toBe(b);
        expect(moved.recycle_time).not.toBeNull();
        const [media] = await db.select().from(Media).where(eq(Media.post_id, q));
        expect(media).toMatchObject({ library_id: b });
        expect(media!.recycle_time).not.toBeNull();
        expect((await loadPostContextRefs(m)).quotes[0]!.post_id).toBeNull();

        await batchRestorePost([q]);
        expect((await loadPostContextRefs(m)).quotes[0]!.post_id).toBe(q);
    });

    test("context shared with a saved post in the trash is copied, not moved", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const q = await context(a, "q");
        const m1 = await send(a, "m1", { refs: [quote("q")] });
        const m2 = await send(a, "m2", { refs: [quote("q")] });
        await trashPost(m2);

        await move(b, [m1]);

        expect(await post(q)).toMatchObject({ library_id: a, delete_status: DeleteStatus.ACTIVE });
        const copied = (await liveIn(b, "q"))!;
        expect(copied.id).not.toBe(q);
        expect((await loadPostContextRefs(m1)).quotes[0]!.post_id).toBe(copied.id);
    });

    test("a context post cannot be moved on its own", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const q = await context(a, "q");
        await send(a, "m", { refs: [quote("q")] });

        await expect(move(b, [q])).rejects.toBeInstanceOf(LibraryMoveError);
        expect((await post(q)).library_id).toBe(a);
    });

    test("the walk stops at a saved parent, which stays with its own context", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const r = await context(a, "r", { author: "bob" });
        const s = await send(a, "s", { author: "bob", refs: [reply("r")] });
        const m = await send(a, "m", { refs: [reply("s")] });

        await move(b, [m]);

        expect((await post(s)).library_id).toBe(a);
        expect(await post(r)).toMatchObject({ library_id: a, delete_status: DeleteStatus.ACTIVE });
        expect(await liveIn(b, "r")).toBeUndefined();
        const refs = await loadPostContextRefs(m);
        expect(refs.parents).toEqual([{ source: PostSource.X, eid: "s", url: "https://x.example/s", post_id: null }]);
    });

    test("references in a cycle end the walk", async () => {
        const a = await newLibrary();
        const b = await newLibrary();
        const c1 = await context(a, "c1", { refs: [quote("c2")] });
        const c2 = await context(a, "c2", { refs: [quote("c1")] });
        const m = await send(a, "m", { refs: [quote("c1")] });

        await move(b, [m]);

        expect((await post(c1)).library_id).toBe(b);
        expect((await post(c2)).library_id).toBe(b);
    });

    describe("copying the files of a copied context post", () => {
        /** Moves one of two replies to a root with a cover, and returns the copied media and the source cover file. */
        const copiedCover = async () => {
            const a = await newLibrary();
            const b = await newLibrary();
            const r = await context(a, "r", { author: "bob" });
            const { file } = await coverOnlyMedia(r, a);
            const m1 = await send(a, "m1", { refs: [reply("r")] });
            await send(a, "m2", { refs: [reply("r")] });
            await move(b, [m1]);
            const [media] = await mediaOf((await liveIn(b, "r"))!.id);
            return { media: media!, file, target: b };
        };
        const coverOf = async (mediaId: string) => (await db.select().from(MediaCover).where(eq(MediaCover.media_id, mediaId)))[0]!;

        test("copies each file once into a file of its own, however often it runs", async () => {
            const { media, file, target } = await copiedCover();
            expect(await coverOf(media.id)).toMatchObject({ status: SyncStatus.PENDING, copy_file_id: file.id, file_id: null });
            const copy = spyOn(s3, "copy").mockResolvedValue();

            expect(await reconcile(media.id, target)).toEqual({ kind: "done" });
            expect(await reconcile(media.id, target)).toEqual({ kind: "done" });

            expect(copy).toHaveBeenCalledTimes(1);
            const cover = await coverOf(media.id);
            expect(cover).toMatchObject({ status: SyncStatus.COMPLETED, copy_file_id: null, last_error: null });
            expect(cover.file_id).not.toBe(file.id);
            const [copiedFile] = await db.select().from(File).where(eq(File.id, cover.file_id!));
            expect(copiedFile!.status).toBe(FileStatus.ACTIVE);
            expect(copy.mock.calls[0]![0]).toBe(file.path);
            expect(copy.mock.calls[0]![1]).toBe(copiedFile!.path);
            expect((await db.select().from(Media).where(eq(Media.id, media.id)))[0]!.sync_status).toBe(SyncStatus.COMPLETED);
        });

        test("fails for good when the file to copy is gone and there is no URL to download", async () => {
            const { media, file, target } = await copiedCover();
            await db.update(File).set({ status: FileStatus.DELETED }).where(eq(File.id, file.id));
            const copy = spyOn(s3, "copy").mockResolvedValue();

            await reconcile(media.id, target);

            expect(copy).not.toHaveBeenCalled();
            expect(await coverOf(media.id)).toMatchObject({
                status: SyncStatus.FAILED,
                error_kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                copy_file_id: file.id,
            });
        });
    });
});
