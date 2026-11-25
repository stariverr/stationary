import { describe, expect, test } from "bun:test";
import { app } from "@/app";
import { Code } from "@/lib/code";

const anyId = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b4";

/** Routes that must turn away a request without credentials, as mounted on the app. */
const protectedRoutes: [method: string, path: string][] = [
    ["GET", "/api/post/list"],
    ["GET", `/api/post/detail/${anyId}`],
    ["POST", `/api/post/trash/${anyId}`],
    ["POST", `/api/post/restore/${anyId}`],
    ["POST", `/api/post/delete/${anyId}`],
    ["GET", "/api/media/list"],
    ["POST", `/api/media/trash/${anyId}`],
    ["POST", `/api/media/restore/${anyId}`],
    ["POST", `/api/media/delete/${anyId}`],
    ["GET", "/api/library/list"],
    ["POST", "/api/library/create"],
    ["POST", "/api/library/update"],
    ["POST", `/api/library/delete/${anyId}`],
    ["POST", "/api/library/move-items"],
    ["POST", `/api/library/${anyId}/preview-jobs`],
    ["GET", "/api/user"],
    ["GET", "/api/user/tokens"],
    ["GET", "/api/trash/list"],
    ["POST", "/api/trash/restore"],
    ["POST", "/api/trash/delete"],
    ["POST", "/api/trash/empty"],
];

describe("route authentication", () => {
    test.each(protectedRoutes)("%s %s answers 401 without credentials", async (method, path) => {
        const response = await app.request(path, { method });

        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ success: false, code: Code.UNAUTHORIZED, data: null });
    });

    test("a non-Bearer authorization header is refused", async () => {
        const response = await app.request("/api/post/list", { headers: { Authorization: "Basic abc" } });

        expect(response.status).toBe(401);
    });
});
