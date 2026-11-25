import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { LibraryMoveItemsBodySchema } from "../src/features/library/schema";
import { getAttachedMediaIds, uniqueIds } from "../src/features/library/move-items";

describe("library creation", () => {
    test("rejects user_id from the request body", async () => {
        const libraryApi = await import("../src/api/library");

        const parsed = v.safeParse(libraryApi.LibraryCreateBodySchema, {
            name: "Design References",
            description: "",
            user_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3",
        });

        expect(parsed.success).toBe(false);
    });

    test("updates libraries by id and rejects legacy identifier payloads", async () => {
        const libraryApi = await import("../src/api/library");
        const id = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3";
        const legacyIdentifierKey = ["u", "id"].join("");

        const currentPayload = v.safeParse(libraryApi.LibraryUpdateBodySchema, {
            id,
            name: "Updated",
        });
        expect(currentPayload.success).toBe(true);

        const legacyPayload = v.safeParse(libraryApi.LibraryUpdateBodySchema, {
            [legacyIdentifierKey]: id,
            name: "Updated",
        });
        expect(legacyPayload.success).toBe(false);
    });
});

describe("library item movement", () => {
    test("accepts post and independent media ids without a source library id", async () => {
        const libraryApi = await import("../src/api/library");
        const targetLibraryId = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3";
        const postId = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b4";
        const mediaId = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b5";

        const parsed = v.safeParse(LibraryMoveItemsBodySchema, {
            post_ids: [postId],
            media_ids: [mediaId],
            target_library_id: targetLibraryId,
        });

        expect(parsed.success).toBe(true);
    });

    test("rejects empty movement requests", async () => {
        const libraryApi = await import("../src/api/library");
        const targetLibraryId = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b3";

        const parsed = v.safeParse(LibraryMoveItemsBodySchema, {
            post_ids: [],
            media_ids: [],
            target_library_id: targetLibraryId,
        });

        expect(parsed.success).toBe(false);
    });

    test("requires selected media to be independent", async () => {
        const libraryApi = await import("../src/api/library");

        expect(
            getAttachedMediaIds([
                { id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b4", post_id: null },
                {
                    id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b5",
                    post_id: "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b6",
                },
            ]),
        ).toEqual(["018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b5"]);
    });

    test("deduplicates selected ids before updating rows", async () => {
        const libraryApi = await import("../src/api/library");
        const id = "018f3b06-70ce-7b2a-9f60-3ed8f0f7b7b4";

        expect(uniqueIds([id, id])).toEqual([id]);
    });
});

describe("preview jobs api", () => {
    test("validates force option in preview jobs body schema", async () => {
        const libraryApi = await import("../src/api/library");

        const defaultParsed = v.parse(libraryApi.LibraryPreviewJobsBodySchema, {});
        expect(defaultParsed.force).toBe(false);

        const forceParsed = v.parse(libraryApi.LibraryPreviewJobsBodySchema, {
            force: true,
        });
        expect(forceParsed.force).toBe(true);
    });
});
