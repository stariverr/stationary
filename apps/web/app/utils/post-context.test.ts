import { describe, expect, test } from "bun:test";
import type { PostContext, PostContextNode, ApiPostListItem } from "@/types/post";
import { conversationOf, postLayout } from "./post-context";

const saved = (eid: string): PostContextNode => ({ source: "X", eid, url: null, post: { id: eid } as ApiPostListItem });
const missing = (eid: string): PostContextNode => ({ source: "X", eid, url: `https://x.com/i/status/${eid}`, post: null });
const context = (input: Partial<PostContext>): PostContext => ({
    quotes: [],
    question: null,
    root: null,
    parents: [],
    thread: [],
    ...input,
});
const rows = (value: PostContext) => conversationOf(value).map((row) => `${row.kind}:${row.node.eid}`);

describe("conversationOf", () => {
    test("a complete chain lists the root, then the parents top down", () => {
        expect(rows(context({ root: saved("r"), parents: [saved("p2"), saved("p1"), saved("r")] }))).toEqual([
            "post:r",
            "post:p1",
            "post:p2",
        ]);
    });

    test("a chain that stops short of the root has a gap below the root", () => {
        expect(rows(context({ root: saved("r"), parents: [saved("p1"), missing("m")] }))).toEqual(["post:r", "gap:m", "post:p1"]);
    });

    test("a chain that reaches an unsaved root has no gap", () => {
        expect(rows(context({ root: missing("r"), parents: [saved("p1"), missing("r")] }))).toEqual(["post:r", "post:p1"]);
    });

    test("a post with no conversation has no rows", () => {
        expect(rows(context({}))).toEqual([]);
        expect(conversationOf(undefined)).toEqual([]);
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
});
