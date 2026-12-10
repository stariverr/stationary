import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { PostItemSchema } from "@/features/ingest/schema";

const post = (extra: Record<string, unknown> = {}) => ({
    title: "reply",
    external_id: "1002",
    author: { name: "a", external_id: "a" },
    platform: "X",
    media: [],
    ...extra,
});
const ref = (kind: string, externalId: string) => ({ kind, platform: "X", external_id: externalId });
const issues = (input: unknown) => v.safeParse(PostItemSchema, input).issues?.map((issue) => issue.message) ?? [];

describe("post sync references", () => {
    test("default to a full import of a saved post that keeps its references", () => {
        const parsed = v.parse(PostItemSchema, post());
        expect(parsed.is_context).toBe(false);
        expect(parsed.partial).toBe(false);
        // Left out is not the same as empty: only `[]` removes the post's references.
        expect(parsed.refs).toBeUndefined();
    });

    test("accept a reply with its parent and its conversation root", () => {
        const parsed = v.parse(PostItemSchema, post({ refs: [ref("REPLY", "1001"), ref("REPLY_ROOT", "1000"), ref("QUOTE", "900")] }));
        expect(parsed.refs?.map((item) => `${item.kind}:${item.external_id}`)).toEqual(["REPLY:1001", "REPLY_ROOT:1000", "QUOTE:900"]);
    });

    test("reject a repeated reference, a second parent and a reference to the post itself", () => {
        expect(issues(post({ refs: [ref("QUOTE", "900"), ref("QUOTE", "900")] }))).toEqual(["Post 1002: duplicate ref QUOTE:X:900"]);
        expect(issues(post({ refs: [ref("REPLY", "1001"), ref("REPLY", "1000")] }))).toEqual(["Post 1002: more than one REPLY ref"]);
        expect(issues(post({ refs: [ref("QUOTE", "1002")] }))).toEqual(["Post 1002: a post cannot refer to itself"]);
    });

    test("allow several quotes", () => {
        expect(issues(post({ refs: [ref("QUOTE", "900"), ref("QUOTE", "901")] }))).toEqual([]);
    });
});
