import { describe, expect, test } from "bun:test";
import { containsPattern } from "@/lib/utils/like";

describe("containsPattern", () => {
    test("wraps a plain keyword", () => {
        expect(containsPattern("cat")).toBe("%cat%");
    });

    test("escapes LIKE wildcards and the escape character", () => {
        expect(containsPattern("100%")).toBe("%100\\%%");
        expect(containsPattern("a_b")).toBe("%a\\_b%");
        expect(containsPattern("C:\\path")).toBe("%C:\\\\path%");
        expect(containsPattern("%_\\")).toBe("%\\%\\_\\\\%");
    });
});
