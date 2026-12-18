import { describe, expect, test } from "bun:test";
import type { ConversationPost, PostContext, PostContextNode, PostContextPost, PostConversationPage, PostReplyTo } from "@/types/post";
import { conversationOf, conversationTree, conversationTreeRows, postLayout, replyLine, type ConversationNode } from "./post-context";

const saved = (eid: string): PostContextNode => ({ source: "X", eid, url: null, post: { id: eid } as PostContextPost });
const missing = (eid: string): PostContextNode => ({ source: "X", eid, url: `https://x.com/i/status/${eid}`, post: null });
const context = (input: Partial<PostContext>): PostContext => ({
    quotes: [],
    question: null,
    root: null,
    parents: [],
    thread: [],
    ...input,
});
const rows = (value: PostContext) =>
    conversationOf(value).map((row) => (row.kind === "gap" ? `gap:${row.url ?? "no link"}` : `post:${row.node.eid}`));

describe("conversationOf", () => {
    test("a complete chain lists the root, then the parents top down", () => {
        expect(rows(context({ root: saved("r"), parents: [saved("p2"), saved("p1"), saved("r")] }))).toEqual([
            "post:r",
            "post:p1",
            "post:p2",
        ]);
    });

    test("a chain that stops at an unsaved post short of the root has a gap linking to that post", () => {
        expect(rows(context({ root: saved("r"), parents: [saved("p1"), missing("m")] }))).toEqual([
            "post:r",
            "gap:https://x.com/i/status/m",
            "post:p1",
        ]);
    });

    test("a chain that stops at a saved post naming no parent has a gap without a link", () => {
        expect(rows(context({ root: saved("r"), parents: [saved("p1"), saved("q")] }))).toEqual([
            "post:r",
            "gap:no link",
            "post:q",
            "post:p1",
        ]);
        expect(rows(context({ root: missing("r"), parents: [saved("q")] }))).toEqual(["post:r", "gap:no link", "post:q"]);
    });

    test("a reply that names its root but no parent has a gap without a link", () => {
        expect(rows(context({ root: saved("r") }))).toEqual(["post:r", "gap:no link"]);
    });

    test("without a root, only an unsaved parent leaves a gap", () => {
        expect(rows(context({ parents: [saved("p1"), missing("m")] }))).toEqual(["gap:https://x.com/i/status/m", "post:p1"]);
        expect(rows(context({ parents: [saved("p1"), saved("p2")] }))).toEqual(["post:p2", "post:p1"]);
    });

    test("a chain that reaches an unsaved root has no gap", () => {
        expect(rows(context({ root: missing("r"), parents: [saved("p1"), missing("r")] }))).toEqual(["post:r", "post:p1"]);
    });

    test("a post with no conversation has no rows", () => {
        expect(rows(context({}))).toEqual([]);
        expect(conversationOf(undefined)).toEqual([]);
    });
});

const post = (id: string, parent: string | null) => ({ id, parent_id: parent }) as ConversationPost;
const page = (list: PostConversationPage["list"], pageNumber = 1): PostConversationPage => ({
    list,
    total: 3,
    page: pageNumber,
    page_size: 10,
});
/** The tree as nested ids, `gap` for a gap. */
const shape = (node: ConversationNode): unknown => [node.kind === "post" ? node.post.id : "gap", ...node.children.map(shape)];

describe("conversationTree", () => {
    test("hangs each post below the one it replies to, and a branch behind a gap below its gap", () => {
        const tree = conversationTree([
            page([
                { gap: null, posts: [post("d", null), post("e", "d"), post("f", "d")] },
                { gap: { url: "https://x.example/gone" }, posts: [post("h", null), post("i", "h"), post("j", null)] },
            ]),
            page([{ gap: null, posts: [post("k", null)] }], 2),
        ]);
        expect(tree?.map(shape)).toEqual([["d", ["e"], ["f"]], ["gap", ["h", ["i"]], ["j"]], ["k"]]);
        expect(tree?.[1]).toMatchObject({ kind: "gap", url: "https://x.example/gone" });
    });

    test("is empty for a post that is not a root, and null until it loads", () => {
        expect(conversationTree([page([])])).toEqual([]);
        expect(conversationTree(undefined)).toBeNull();
    });
});

describe("conversationTreeRows", () => {
    test("indents only where a post has several replies, up to the deepest indent", () => {
        // Splits six deep: from p0 down, each post has two replies, so the indent stops at the deepest.
        const deep = ["p0", "p1", "p2", "p3", "p4", "p5"].flatMap((id, index, ids) => [
            post(id, index ? ids[index - 1]! : null),
            ...(index ? [post(`${id}-x`, ids[index - 1]!)] : []),
        ]);
        const rows = conversationTreeRows(
            conversationTree([
                page([
                    { gap: null, posts: [post("d", null), post("e", "d"), post("f", "d"), post("g", "f")] },
                    { gap: { url: null }, posts: [post("h", null)] },
                    { gap: null, posts: deep },
                ]),
            ]),
        );
        const indent = Object.fromEntries(rows.map((row) => [row.kind === "post" ? row.post.id : row.key, row.indent]));
        expect(indent).toEqual({
            d: 0,
            e: 1,
            f: 1,
            g: 1,
            "branch.1": 0,
            h: 0,
            p0: 0,
            p1: 1,
            "p1-x": 1,
            p2: 2,
            "p2-x": 2,
            p3: 3,
            "p3-x": 3,
            p4: 4,
            "p4-x": 4,
            p5: 4,
            "p5-x": 4,
        });
        expect(rows.map((row) => (row.kind === "post" ? row.post.id : row.key)).slice(0, 6)).toEqual(["d", "e", "f", "g", "branch.1", "h"]);
    });
});

describe("postLayout", () => {
    test("a post without media reads as text, whatever its context", () => {
        expect(postLayout({ mediaCount: 0, threadLength: null })).toBe("reading");
        expect(postLayout({ mediaCount: 0, threadLength: 0 })).toBe("reading");
    });

    test("a post with media waits for its thread, then reads as text only when its author continues it", () => {
        expect(postLayout({ mediaCount: 2, threadLength: null })).toBeNull();
        expect(postLayout({ mediaCount: 2, threadLength: 3 })).toBe("reading");
        expect(postLayout({ mediaCount: 2, threadLength: 0 })).toBe("stage");
    });

    test("questions, answers and articles use the reading layout regardless of media or context", () => {
        for (const kind of ["QUESTION", "ANSWER", "ARTICLE"] as const) {
            expect(postLayout({ kind, mediaCount: undefined, threadLength: null })).toBe("reading");
            expect(postLayout({ kind, mediaCount: 3, threadLength: null })).toBe("reading");
            expect(postLayout({ kind, mediaCount: 3, threadLength: 0 })).toBe("reading");
        }
        expect(postLayout({ kind: "POST", mediaCount: 2, threadLength: 0 })).toBe("stage");
    });
});

describe("replyLine", () => {
    const strings: Record<string, (params: Record<string, unknown>) => string> = {
        "post_detail.context.reply_to": (params) => `Replying to ${String(params.author)}`,
        "post_detail.context.reply": () => "Reply",
    };
    const t = (key: string, params?: Record<string, unknown>) => strings[key]?.(params ?? {}) ?? key;
    const reply = (input: Partial<PostReplyTo>): PostReplyTo => ({ author_name: null, root_title: null, ...input });

    test("names the parent's author by display name, then the root's title", () => {
        expect(replyLine(reply({ author_name: "道寿散人", root_title: "On Japan" }), t)).toBe("Replying to 道寿散人 · On Japan");
    });

    test("leaves out the part that is not saved", () => {
        expect(replyLine(reply({ author_name: "Ruier" }), t)).toBe("Replying to Ruier");
        expect(replyLine(reply({ root_title: "On Japan" }), t)).toBe("Reply · On Japan");
    });

    test("still says it is a reply when neither is saved", () => {
        expect(replyLine(reply({}), t)).toBe("Reply");
    });

    test("is null for a post that replies to nothing", () => {
        expect(replyLine(null, t)).toBeNull();
        expect(replyLine(undefined, t)).toBeNull();
    });
});
