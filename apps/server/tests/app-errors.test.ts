import { describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { handleError } from "@/app";
import { Code } from "@/lib/code";

function appThrowing(err: Error) {
    const app = new Hono();
    app.onError(handleError);
    app.get("/", () => {
        throw err;
    });
    return app;
}

describe("handleError", () => {
    test("answers an unexpected error with a 500 standard error body and logs it", async () => {
        const log = spyOn(console, "error").mockImplementation(() => {});
        const res = await appThrowing(new Error("db exploded")).request("/");

        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({
            success: false,
            code: Code.INTERNAL_SERVER_ERROR,
            message: "Internal server error",
            data: null,
        });
        expect(log).toHaveBeenCalledTimes(1);
        log.mockRestore();
    });

    test("keeps an HTTPException's status and message", async () => {
        const res = await appThrowing(new HTTPException(413, { message: "Payload too large" })).request("/");

        expect(res.status).toBe(413);
        expect(await res.json()).toEqual({ success: false, code: Code.INVALID_PARAMETER, message: "Payload too large", data: null });
    });

    test("maps a 401 HTTPException to the unauthorized code", async () => {
        const res = await appThrowing(new HTTPException(401, { message: "Sign in" })).request("/");

        expect(res.status).toBe(401);
        expect(((await res.json()) as { code: number }).code).toBe(Code.UNAUTHORIZED);
    });
});
