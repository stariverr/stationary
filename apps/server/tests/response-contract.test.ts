import { describe, expect, test } from "bun:test";
import { Code } from "../src/lib/code";
import { error, success } from "../src/lib/response";

describe("response contract", () => {
    test("success can carry paginated list data inside data", () => {
        expect(success(Code.SUCCESS, { list: ["post-1"], total: 1 })).toEqual({
            success: true,
            code: Code.SUCCESS,
            message: "Success",
            data: {
                list: ["post-1"],
                total: 1,
            },
        });
    });

    test("error carries the code and message with no data", () => {
        expect(error(Code.NOT_FOUND, "Post not found")).toEqual({
            success: false,
            code: Code.NOT_FOUND,
            message: "Post not found",
            data: null,
        });
    });
});
