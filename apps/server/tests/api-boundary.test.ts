import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { app } from "@/app";
import * as businessUser from "@/features/auth/business-user";
import * as deleteLibraryModule from "@/features/library/delete-library";
import * as libraryAccess from "@/features/library/access";
import * as moveItemsModule from "@/features/library/move-items";
import { HybridSearchService } from "@/features/ai/search";
import * as postAccess from "@/features/post/access";
import { PostService } from "@/features/post/post-service";
import * as retrySyncModule from "@/features/sync/retry-sync";
import * as tagService from "@/features/tag/tag-service";
import { parseEnv } from "@/global/env";
import { auth } from "@/lib/auth/index";
import { Code } from "@/lib/code";

const VALID_UUID = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b4";

const VALID_TEST_ENV: Record<string, string> = {
    SERVER_ENV: "test",
    DB_URL: "postgresql://postgres:postgres@127.0.0.1:5432/stationary_test",
    REDIS_URL: "redis://127.0.0.1:6379",
    RESEND_API_KEY: "re_test",
    RESEND_EMAIL_SENDER: "test@example.com",
    AUTH_SECRET: "test-auth-secret-min-32-characters-long",
    SECRETS_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    S3_ENDPOINT: "https://s3.example.com",
    S3_ACCESS_KEY_ID: "test",
    S3_SECRET_ACCESS_KEY: "test",
    S3_REGION: "auto",
    S3_BUCKET: "stationary-test",
    CDN_BASE_URL: "https://cdn.example.com",
};

describe("API boundary validation", () => {
    const spies: Array<{ mockRestore(): void }> = [];

    afterEach(() => {
        while (spies.length > 0) {
            spies.pop()!.mockRestore();
        }
    });

    function mockAuthenticatedUser() {
        const now = Temporal.Now.instant();
        const jsNow = new Date(now.epochMilliseconds);
        spies.push(
            spyOn(auth.api, "getSession").mockResolvedValue({
                user: {
                    id: "auth-user-1",
                    email: "user@example.com",
                    emailVerified: true,
                    name: "Test User",
                    createdAt: jsNow,
                    updatedAt: jsNow,
                    image: null,
                },
                session: {
                    id: "session-1",
                    userId: "auth-user-1",
                    token: "session-token",
                    expiresAt: new Date(now.epochMilliseconds + 3_600_000),
                    createdAt: jsNow,
                    updatedAt: jsNow,
                },
            } as Awaited<ReturnType<typeof auth.api.getSession>>),
            spyOn(businessUser, "ensureBusinessUser").mockResolvedValue({
                id: VALID_UUID,
                auth_id: "auth-user-1",
                name: "Test User",
                image: null,
                create_time: now,
                update_time: now,
            }),
        );
    }

    test("every :id route in the app route table rejects not-a-uuid with 400", async () => {
        mockAuthenticatedUser();

        const seen = new Set<string>();
        const idRoutes = app.routes.filter((route) => {
            if (!route.path.split("/").includes(":id")) return false;
            const key = `${route.method} ${route.path}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });

        expect(idRoutes.length).toBeGreaterThan(20);

        for (const route of idRoutes) {
            const path = route.path
                .replaceAll(":id", "not-a-uuid")
                .replaceAll(":name", "init.mp4")
                .replace(/:[A-Za-z0-9_]+/g, VALID_UUID);

            const response = await app.request(path, { method: route.method });
            expect([route.method, route.path, response.status]).toEqual([route.method, route.path, 400]);
            const body = (await response.json()) as { success: boolean; code: number };
            expect(body.success).toBe(false);
            expect(body.code).toBe(Code.INVALID_PARAMETER);
        }
    });

    test("secondary UUID path params reject not-a-uuid with 400", async () => {
        mockAuthenticatedUser();

        const response = await app.request(`/api/internal/post/${VALID_UUID}/media/not-a-uuid/remove`, { method: "POST" });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ success: false, code: Code.INVALID_PARAMETER });
    });

    test("unexpected errors in route handlers bubble to app.onError without leaking internal messages", async () => {
        mockAuthenticatedUser();
        const now = Temporal.Now.instant();
        const logSpy = spyOn(console, "error").mockImplementation(() => {});
        spies.push(
            logSpy,
            spyOn(libraryAccess, "findOwnedLibrary").mockResolvedValue({
                id: VALID_UUID,
                name: "lib",
                description: "",
                cover_file_id: null,
                owner_id: VALID_UUID,
                is_public: false,
                ai_language: "en-US",
                ai_bindings: null,
                jobs_paused: false,
                create_time: now,
                update_time: now,
                delete_time: null,
                delete_status: "ACTIVE",
            } as Awaited<ReturnType<typeof libraryAccess.findOwnedLibrary>>),
            spyOn(postAccess, "assertPostAccess").mockResolvedValue({
                id: VALID_UUID,
                library_id: VALID_UUID,
            } as Awaited<ReturnType<typeof postAccess.assertPostAccess>>),
            spyOn(retrySyncModule, "retrySync").mockRejectedValue(new Error("sensitive-sync-failure")),
            spyOn(deleteLibraryModule, "deleteLibrary").mockRejectedValue(new Error("sensitive-delete-failure")),
            spyOn(moveItemsModule, "moveLibraryItems").mockRejectedValue(new Error("sensitive-move-failure")),
            spyOn(tagService, "deleteTag").mockRejectedValue(new Error("sensitive-tag-failure")),
            spyOn(HybridSearchService, "search").mockRejectedValue(new Error("sensitive-search-failure")),
            spyOn(PostService, "updateInfo").mockRejectedValue(new Error("sensitive-post-failure")),
        );

        const cases: Array<[string, string, unknown?]> = [
            ["POST", "/api/internal/task/retry-sync", { post_ids: [VALID_UUID] }],
            ["POST", `/api/internal/library/delete/${VALID_UUID}`],
            ["POST", "/api/internal/library/move-items", { post_ids: [VALID_UUID], media_ids: [], target_library_id: VALID_UUID }],
            ["POST", `/api/internal/tag/delete/${VALID_UUID}`],
            ["GET", `/api/internal/search?library_id=${VALID_UUID}&keyword=hello`],
            ["POST", `/api/internal/post/update-info/${VALID_UUID}`, { title: "updated" }],
        ];

        for (const [method, path, body] of cases) {
            const response = await app.request(path, {
                method,
                headers: body ? { "Content-Type": "application/json" } : undefined,
                body: body ? JSON.stringify(body) : undefined,
            });
            expect(response.status).toBe(500);
            expect(await response.json()).toEqual({
                success: false,
                code: Code.INTERNAL_SERVER_ERROR,
                message: "Internal server error",
                data: null,
            });
        }
    });
});

describe("env validation", () => {
    test("parseEnv rejects PORT=abc with an explicit error", () => {
        expect(() => parseEnv({ ...VALID_TEST_ENV, PORT: "abc" })).toThrow(/PORT/);
        expect(() => parseEnv({ ...VALID_TEST_ENV, DB_POOL_MAX: "0" })).toThrow(/DB_POOL_MAX/);
        expect(() => parseEnv({ ...VALID_TEST_ENV, DB_STATEMENT_TIMEOUT_MS: "" })).toThrow(/DB_STATEMENT_TIMEOUT_MS/);
    });

    test("startup fails with a clear error message when PORT=abc", () => {
        const serverRoot = join(import.meta.dir, "..");
        const proc = Bun.spawnSync(["bun", "--env-file=/dev/null", "run", "src/global/env.ts"], {
            cwd: serverRoot,
            env: {
                PATH: process.env.PATH ?? "",
                ...VALID_TEST_ENV,
                PORT: "abc",
            },
            stderr: "pipe",
            stdout: "pipe",
        });

        expect(proc.exitCode).not.toBe(0);
        const stderr = proc.stderr.toString();
        expect(stderr).toContain("PORT");
        expect(stderr).toContain("integer");
    });
});
