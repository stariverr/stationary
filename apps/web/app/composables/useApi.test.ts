import { describe, expect, test } from "bun:test";
import { partialMatchKey } from "@tanstack/vue-query";
import * as v from "valibot";
import { pipelineKeys, postKeys } from "@/queries/keys";
import { PostListItemSchema } from "@/types/post";
import { apiErrorMessage, apiResponseSchema, ApiResponseError, createApiClient, ensureData, ensureSuccess } from "./useApi";

describe("useApi runtime validation and error handling", () => {
    const PostListEnvelopeSchema = apiResponseSchema(
        v.object({
            list: v.array(PostListItemSchema),
            total: v.number(),
        }),
    );

    test("validates responses with Valibot and throws an explicit ValiError when a required field is missing", async () => {
        const fetcher = (async () => ({
            success: true,
            code: 0,
            message: "Success",
            data: {
                list: [
                    {
                        id: "p1",
                        library_id: "lib1",
                        kind: "POST",
                        excerpt: null,
                        // title intentionally omitted
                        source: "XHS",
                        author_name: "Alice",
                        media: [],
                        type: "TEXT",
                        error_kind: null,
                    },
                ],
                total: 1,
            },
        })) as unknown as Parameters<typeof createApiClient>[0];

        const api = createApiClient(fetcher);

        let caught: unknown;
        try {
            await api("/post/list", { schema: PostListEnvelopeSchema });
        } catch (err) {
            caught = err;
        }

        expect(v.isValiError(caught)).toBe(true);
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toContain("/post/list");
        expect((caught as Error).message).toContain("data.list.0.title");
        expect(apiErrorMessage(caught, "fallback")).toContain("data.list.0.title");
    });

    test("forwards backend error messages through ensureSuccess, ensureData, and apiErrorMessage", async () => {
        const fetcher = (async () => ({
            success: false,
            code: 400,
            message: "Post is currently syncing",
            data: null,
        })) as unknown as Parameters<typeof createApiClient>[0];

        const api = createApiClient(fetcher);
        const res = await api("/task/retry-sync", { method: "POST", schema: PostListEnvelopeSchema });

        expect(() => ensureSuccess(res, "Failed to retry sync")).toThrow(ApiResponseError);
        expect(() => ensureSuccess(res, "Failed to retry sync")).toThrow("Post is currently syncing");

        try {
            ensureData(res, "Failed to retry sync");
        } catch (err) {
            expect(apiErrorMessage(err, "Generic fallback")).toBe("Post is currently syncing");
        }
    });

    test("falls back cleanly when server returns empty message or 5xx error", () => {
        try {
            ensureSuccess({ success: false, message: "" }, "English fallback");
        } catch (err) {
            expect(err).toBeInstanceOf(ApiResponseError);
            expect((err as Error).message).toBe("English fallback");
            expect(apiErrorMessage(err, "Translated fallback")).toBe("Translated fallback");
        }

        expect(apiErrorMessage({ statusCode: 422, data: { message: "Invalid tag name" } }, "Fallback")).toBe("Invalid tag name");
        expect(apiErrorMessage({ statusCode: 500, data: { message: "Internal stack" } }, "Fallback")).toBe("Fallback");
    });

    test("matches pipeline and post media query keys via named key factories", () => {
        const downloadCount1 = pipelineKeys.pipelineFailuresForCount("lib-1", "download", 1);
        const downloadCount2 = pipelineKeys.pipelineFailuresForCount("lib-1", "download", 2);
        const previewCount1 = pipelineKeys.pipelineFailuresForCount("lib-1", "preview", 1);

        expect(partialMatchKey(downloadCount1, pipelineKeys.pipelineFailures("lib-1", "download"))).toBe(true);
        expect(partialMatchKey(downloadCount2, pipelineKeys.pipelineFailures("lib-1", "download"))).toBe(true);
        expect(partialMatchKey(previewCount1, pipelineKeys.pipelineFailures("lib-1", "download"))).toBe(false);

        const post1Media = postKeys.mediaPage("post-1", { page: 2 });
        expect(partialMatchKey(post1Media, postKeys.media("post-1"))).toBe(true);
        expect(partialMatchKey(post1Media, postKeys.media("post-2"))).toBe(false);
    });

    test("contains zero `as ` type assertions under apps/web/app/queries", async () => {
        const glob = new Bun.Glob("app/queries/**/*.ts");
        const violations: string[] = [];
        for await (const file of glob.scan(".")) {
            const text = await Bun.file(file).text();
            for (const [idx, line] of text.split("\n").entries()) {
                const trimmed = line.trimStart();
                if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("import ")) {
                    continue;
                }
                const withoutConst = line.replace(/\bas\s+const\b/g, "");
                if (/\bas\s+/.test(withoutConst)) {
                    violations.push(`${file}:${idx + 1}: ${line.trim()}`);
                }
            }
        }
        expect(violations).toEqual([]);
    });
});
