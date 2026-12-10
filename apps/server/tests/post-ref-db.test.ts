import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import * as v from "valibot";
import { app } from "@/app";
import { DeleteStatus, JobQueue, Library, Media, MediaType, Post, PostRef, PostRefKind, PostSource, User } from "@/db/schema";
import { IngestPipeline } from "@/features/ingest/pipeline";
import { saveIngestMetadata } from "@/features/ingest/persistence";
import { PostItemSchema } from "@/features/ingest/schema";
import { batchDeletePost, trashPost } from "@/features/post/lifecycle";
import { db } from "@/global/db";
import { deleteSessions, sessionToken } from "./session";

/**
 * Context posts and references (docs/content_model.zh-Hans.md "2.2"–"4.4"): partial imports, `is_context`, the board
 * and the anchor walk that deletes orphaned context. Run with RUN_DB_TESTS=1 and DB_URL pointing at a disposable
 * instance.
 */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("post references", () => {
    const libraryIds: string[] = [];
    let userId = "";
    let token = "";
    let libraryId = "";

    type Ref = { kind: PostRefKind; to: string };
    type Sent = {
        author?: string;
        title?: string;
        description?: string;
        media?: string[];
        tags?: string[];
        refs?: Ref[];
        is_context?: boolean;
        partial?: boolean;
    };

    /** Imports a post as a client would. Every post of a test gets its own prefix, so tests do not see each other. */
    const send = async (eid: string, sent: Sent = {}) => {
        const postData = v.parse(PostItemSchema, {
            title: sent.title ?? `post ${eid}`,
            description: sent.description,
            external_id: eid,
            author: { external_id: sent.author ?? "alice", name: sent.author ?? "alice" },
            platform: PostSource.X,
            tags: sent.tags,
            is_context: sent.is_context,
            partial: sent.partial,
            refs: sent.refs?.map((ref) => ({ kind: ref.kind, platform: PostSource.X, external_id: ref.to })),
            media: (sent.media ?? []).map((mediaEid) => ({
                external_id: mediaEid,
                type: MediaType.IMAGE,
                originals: [{ source_key: "image", kind: "IMAGE", url: `https://cdn.example/${mediaEid}.jpg` }],
            })),
        });
        const { postId } = await IngestPipeline.processPostIngest({ postData, targetLibraryId: libraryId });
        return postId;
    };

    const post = async (id: string) => (await db.select().from(Post).where(eq(Post.id, id)))[0]!;
    const isLive = async (id: string) => (await post(id)).delete_status === DeleteStatus.ACTIVE;
    const refsOf = async (id: string) =>
        (await db.select().from(PostRef).where(eq(PostRef.post_id, id))).map((ref) => `${ref.kind}:${ref.target_eid}`).sort();
    const liveMediaEids = async (postId: string) =>
        (
            await db
                .select({ eid: Media.eid })
                .from(Media)
                .where(and(eq(Media.post_id, postId), eq(Media.delete_status, DeleteStatus.ACTIVE)))
        )
            .map((media) => media.eid)
            .sort();

    const deleteForGood = async (id: string) => {
        await trashPost(id);
        await batchDeletePost([id]);
    };

    const listedIds = async (path: string) => {
        const response = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
        expect(response.status).toBe(200);
        const body = (await response.json()) as { data: { list: { id: string }[] } };
        return body.data.list.map((item) => item.id);
    };

    beforeAll(async () => {
        const [user] = await db.insert(User).values({ auth_id: crypto.randomUUID(), name: "post-ref" }).returning();
        userId = user.id;
        token = await sessionToken(userId);
        const [library] = await db.insert(Library).values({ name: "refs", description: "", owner_id: userId }).returning();
        libraryId = library.id;
        libraryIds.push(libraryId);
    });

    afterAll(async () => {
        await db.delete(JobQueue).where(inArray(JobQueue.library_id, libraryIds));
        await db.delete(PostRef).where(inArray(PostRef.library_id, libraryIds));
        await db.delete(Media).where(inArray(Media.library_id, libraryIds));
        await db.delete(Post).where(inArray(Post.library_id, libraryIds));
        await deleteSessions([userId]);
        await db.delete(Library).where(inArray(Library.id, libraryIds));
        await db.delete(User).where(eq(User.id, userId));
    });

    describe("partial imports", () => {
        test("fill empty fields only, keep tags and media, and add new media after them", async () => {
            const id = await send("p1", { title: "full title", description: "", media: ["p1-a", "p1-b"], tags: ["kept"] });

            await send("p1", { title: "short", description: "filled", media: ["p1-c"], tags: ["other"], partial: true });

            const saved = await post(id);
            expect(saved.title).toBe("full title");
            expect(saved.description).toBe("filled");
            expect(saved.tags).toEqual(["kept"]);
            expect(saved.media_count).toBe(3);
            expect(await liveMediaEids(id)).toEqual(["p1-a", "p1-b", "p1-c"]);
        });

        test("leave a post in the recycle bin, where a full import restores it", async () => {
            const id = await send("p2", { media: ["p2-a"] });
            await trashPost(id);

            await send("p2", { partial: true });
            expect((await post(id)).recycle_time).not.toBeNull();

            await send("p2", { media: ["p2-a"] });
            expect((await post(id)).recycle_time).toBeNull();
        });

        test("only add references, while a full import replaces them and leaving refs out keeps them", async () => {
            const id = await send("p3", { refs: [{ kind: PostRefKind.QUOTE, to: "p3-q1" }] });

            await send("p3", { refs: [{ kind: PostRefKind.QUOTE, to: "p3-q2" }], partial: true });
            expect(await refsOf(id)).toEqual(["QUOTE:p3-q1", "QUOTE:p3-q2"]);

            await send("p3");
            expect(await refsOf(id)).toEqual(["QUOTE:p3-q1", "QUOTE:p3-q2"]);

            await send("p3", { refs: [{ kind: PostRefKind.QUOTE, to: "p3-q2" }] });
            expect(await refsOf(id)).toEqual(["QUOTE:p3-q2"]);

            await send("p3", { refs: [] });
            expect(await refsOf(id)).toEqual([]);
        });
    });

    test("a sync that creates a post another sync is creating updates it instead", async () => {
        const root = (author: string) =>
            v.parse(PostItemSchema, {
                title: "root",
                external_id: "x-root",
                author: { external_id: author, name: author },
                platform: PostSource.X,
                media: [],
                is_context: true,
            });
        // The first sync inserts the post and holds its transaction open; the second starts meanwhile, cannot see the
        // row yet, and inserts too, which waits on the unique index and fails once the first commits.
        let inserted!: () => void;
        let release!: () => void;
        const insertedSignal = new Promise<void>((resolve) => (inserted = resolve));
        const held = new Promise<void>((resolve) => (release = resolve));
        const first = db.transaction(async (tx) => {
            await saveIngestMetadata(root("bob"), libraryId, tx);
            inserted();
            await held;
        });
        await insertedSignal;
        const second = IngestPipeline.processPostIngest({ postData: root("bob-renamed"), targetLibraryId: libraryId });
        await Bun.sleep(200);
        release();
        await first;
        const { postId } = await second;

        const saved = await db
            .select({ id: Post.id, author_name: Post.author_name })
            .from(Post)
            .where(and(eq(Post.library_id, libraryId), eq(Post.eid, "x-root"), eq(Post.delete_status, DeleteStatus.ACTIVE)));
        expect(saved).toEqual([{ id: postId, author_name: "bob-renamed" }]);
    });

    test("is_context turns false on a full import of the post and never back to true", async () => {
        const id = await send("c1", { is_context: true });
        expect((await post(id)).is_context).toBe(true);

        await send("c1", { partial: true, is_context: false });
        expect((await post(id)).is_context).toBe(true);

        await send("c1", { is_context: false });
        expect((await post(id)).is_context).toBe(false);

        await send("c1", { is_context: true });
        expect((await post(id)).is_context).toBe(false);
    });

    test("context posts and their media stay off the board and All Pins", async () => {
        const quoted = await send("b-quoted", { is_context: true, media: ["b-quoted-m"] });
        const saver = await send("b-saver", { refs: [{ kind: PostRefKind.QUOTE, to: "b-quoted" }], media: ["b-saver-m"] });

        const board = await listedIds(`/api/internal/post/list?library_id=${libraryId}`);
        expect(board).toContain(saver);
        expect(board).not.toContain(quoted);

        const [quotedMedia] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, quoted));
        const [saverMedia] = await db.select({ id: Media.id }).from(Media).where(eq(Media.post_id, saver));
        const pins = await listedIds(`/api/internal/media/list?library_id=${libraryId}`);
        expect(pins).toContain(saverMedia!.id);
        expect(pins).not.toContain(quotedMedia!.id);
    });

    describe("deleting a post for good", () => {
        test("takes the rest of its thread, and keeps context another post still anchors", async () => {
            const t1 = await send("t1");
            const t2 = await send("t2", {
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "t1" },
                    { kind: PostRefKind.REPLY_ROOT, to: "t1" },
                ],
            });
            const t3 = await send("t3", {
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "t2" },
                    { kind: PostRefKind.REPLY_ROOT, to: "t1" },
                ],
            });
            const quoted = await send("t-quoted", { author: "bob", is_context: true, media: ["t-quoted-m"] });
            await send("t2", { is_context: true, partial: true, refs: [{ kind: PostRefKind.QUOTE, to: "t-quoted" }] });
            await send("t-other", { refs: [{ kind: PostRefKind.QUOTE, to: "t-quoted" }] });

            await deleteForGood(t1);

            expect(await isLive(t2)).toBe(false);
            expect(await isLive(t3)).toBe(false);
            expect(await refsOf(t2)).toEqual([]);
            expect(await isLive(quoted)).toBe(true);
            expect(await liveMediaEids(quoted)).toEqual(["t-quoted-m"]);
        });

        test("orphans a branch whose context shares a root with a branch that stays", async () => {
            // e1 → c1 → a and e2 → c2 → a, where c1, c2 and a are context and a is the shared root.
            const a = await send("v-a", { author: "root", is_context: true });
            const c1 = await send("v-c1", { author: "carol", is_context: true, refs: [{ kind: PostRefKind.REPLY, to: "v-a" }] });
            const c2 = await send("v-c2", { author: "dave", is_context: true, refs: [{ kind: PostRefKind.REPLY, to: "v-a" }] });
            await send("v-e1", {
                author: "erin",
                refs: [
                    { kind: PostRefKind.REPLY, to: "v-c1" },
                    { kind: PostRefKind.REPLY_ROOT, to: "v-a" },
                ],
            });
            const e2 = await send("v-e2", {
                author: "frank",
                refs: [
                    { kind: PostRefKind.REPLY, to: "v-c2" },
                    { kind: PostRefKind.REPLY_ROOT, to: "v-a" },
                ],
            });

            await deleteForGood(e2);

            expect(await isLive(c2)).toBe(false);
            expect(await isLive(c1)).toBe(true);
            expect(await isLive(a)).toBe(true);
        });

        test("orphans the author's reply under someone else's comment, though it names the author's root", async () => {
            // root (saved) ← comment by bob ← reply by alice, the root's author: the reply hangs below bob's comment.
            await send("r-root");
            const comment = await send("r-comment", {
                author: "bob",
                refs: [
                    { kind: PostRefKind.REPLY, to: "r-root" },
                    { kind: PostRefKind.REPLY_ROOT, to: "r-root" },
                ],
            });
            const reply = await send("r-reply", {
                is_context: true,
                refs: [
                    { kind: PostRefKind.REPLY, to: "r-comment" },
                    { kind: PostRefKind.REPLY_ROOT, to: "r-root" },
                ],
            });
            // Saved so that the reply has an anchor: a later post replying to it.
            const later = await send("r-later", { author: "bob", refs: [{ kind: PostRefKind.REPLY, to: "r-reply" }] });
            await deleteForGood(comment);
            expect(await isLive(reply)).toBe(true);

            await deleteForGood(later);
            expect(await isLive(reply)).toBe(false);
        });

        test("keeps answers chosen under a saved question, and the question saved with an answer", async () => {
            const question = await send("q-question");
            const answer = await send("q-answer", {
                author: "bob",
                is_context: true,
                refs: [{ kind: PostRefKind.ANSWER_OF, to: "q-question" }],
            });
            const otherQuestion = await send("q-other", { is_context: true });
            const savedAnswer = await send("q-saved", { author: "bob", refs: [{ kind: PostRefKind.ANSWER_OF, to: "q-other" }] });

            expect(await isLive(answer)).toBe(true);

            await deleteForGood(savedAnswer);
            expect(await isLive(otherQuestion)).toBe(false);

            await deleteForGood(question);
            expect(await isLive(answer)).toBe(false);
        });
    });
});
