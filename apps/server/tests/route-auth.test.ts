import { describe, expect, test } from "bun:test";
import { app } from "@/app";
import { Code } from "@/lib/code";

const anyId = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b4";

/** Routes that must turn away a request without credentials, as mounted on the app. */
const protectedRoutes: [method: string, path: string][] = [
    ["GET", "/api/internal/post/list"],
    ["GET", `/api/internal/post/detail/${anyId}`],
    ["POST", `/api/internal/post/trash/${anyId}`],
    ["POST", `/api/internal/post/restore/${anyId}`],
    ["POST", `/api/internal/post/delete/${anyId}`],
    ["GET", "/api/internal/media/list"],
    ["POST", `/api/internal/media/trash/${anyId}`],
    ["POST", `/api/internal/media/restore/${anyId}`],
    ["POST", `/api/internal/media/delete/${anyId}`],
    ["GET", "/api/internal/library/list"],
    ["POST", "/api/internal/library/create"],
    ["POST", "/api/internal/library/update"],
    ["POST", `/api/internal/library/delete/${anyId}`],
    ["POST", "/api/internal/library/move-items"],
    ["POST", `/api/internal/library/${anyId}/preview-jobs`],
    ["GET", "/api/internal/user"],
    ["GET", "/api/internal/user/tokens"],
    ["GET", "/api/internal/trash/list"],
    ["POST", "/api/internal/trash/restore"],
    ["POST", "/api/internal/trash/delete"],
    ["POST", "/api/internal/trash/empty"],
];

describe("route authentication", () => {
    test.each(protectedRoutes)("%s %s answers 401 without credentials", async (method, path) => {
        const response = await app.request(path, { method });

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({
            success: false,
            code: Code.UNAUTHORIZED,
            data: null,
        });
    });

    test("the public API answers 401 without an API token", async () => {
        for (const headers of [new Headers(), new Headers({ Authorization: "Bearer not-an-api-token" })]) {
            const response = await app.request("/api/v1/library/list", { headers });

            expect(response.status).toBe(401);
            expect(await response.json()).toMatchObject({
                success: false,
                code: Code.UNAUTHORIZED,
                data: null,
            });
        }
    });

    test("a non-Bearer authorization header is refused", async () => {
        const response = await app.request("/api/internal/post/list", {
            headers: { Authorization: "Basic abc" },
        });

        expect(response.status).toBe(401);
    });
});
