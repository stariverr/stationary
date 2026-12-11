import { describe, expect, test } from "bun:test";
import { PostSource } from "@/db/schema";
import { conversationBranches, type ConversationMember } from "@/features/post/refs";

/** The arrangement of a conversation into branches (docs/content_model.zh-Hans.md "4.1"). */
describe("conversationBranches", () => {
    const member = (
        id: string,
        time: number,
        parent: string | null,
        replyTo: string | null,
        url: string | null = null,
    ): ConversationMember => ({
        id,
        time,
        parent_id: parent,
        reply_to: replyTo ? { source: PostSource.X, eid: replyTo, url } : null,
    });

    test("orders siblings and branches by time, each post followed by its replies", () => {
        const branches = conversationBranches("X:root", [
            member("c", 3, "a", "a"),
            member("b", 2, "a", "a"),
            member("a", 1, null, "root"),
            member("z", 0, null, "root"),
        ]);
        expect(branches).toEqual([
            { gap: null, posts: [{ id: "z", parent_id: null }] },
            {
                gap: null,
                posts: [
                    { id: "a", parent_id: null },
                    { id: "b", parent_id: "a" },
                    { id: "c", parent_id: "a" },
                ],
            },
        ]);
    });

    test("puts replies to the same missing post behind one gap, linked by whichever names its url", () => {
        const branches = conversationBranches("X:root", [
            member("h", 1, null, "gone"),
            member("j", 2, null, "gone", "https://x.example/gone"),
        ]);
        expect(branches).toEqual([
            {
                gap: { url: "https://x.example/gone" },
                posts: [
                    { id: "h", parent_id: null },
                    { id: "j", parent_id: null },
                ],
            },
        ]);
    });

    test("gives each post that names no parent a gap of its own, without a link", () => {
        expect(conversationBranches("X:root", [member("k", 1, null, null), member("l", 2, null, null)]).map((b) => b.gap)).toEqual([
            { url: null },
            { url: null },
        ]);
    });

    test("leaves out posts that only reach each other in a cycle", () => {
        expect(conversationBranches("X:root", [member("p", 1, "q", "q"), member("q", 2, "p", "p"), member("a", 3, null, "root")])).toEqual([
            { gap: null, posts: [{ id: "a", parent_id: null }] },
        ]);
    });
});
