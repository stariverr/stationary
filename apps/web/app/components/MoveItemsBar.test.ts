import { describe, expect, test } from "bun:test";

describe("library item movement UI", () => {
    test("submits the move-items action payload expected by the backend", async () => {
        const queries = await Bun.file("app/queries/libraries.ts").text();

        expect(queries).toContain("useMoveItems");
        expect(queries).toContain('"/library/move-items"');
        expect(queries).toContain("post_ids: payload.postIds");
        expect(queries).toContain("media_ids: payload.mediaIds");
        expect(queries).toContain("target_library_id: payload.targetLibraryId");
        expect(queries).toContain('ensureData(res, "Failed to move items")');
    });

    test("uses the bottom batch bar instead of a move dialog", async () => {
        const postGrid = await Bun.file("app/components/PostGrid.vue").text();
        const mediaGrid = await Bun.file("app/components/MediaGrid.vue").text();
        const dialogExists = await Bun.file("app/components/MoveItemsDialog.vue").exists();

        expect(dialogExists).toBe(false);
        expect(postGrid).toContain("<MoveItemsBar");
        expect(mediaGrid).toContain("<MoveItemsBar");
    });

    test("does not expose a persistent Select Page control in grid headers", async () => {
        const postGrid = await Bun.file("app/components/PostGrid.vue").text();
        const mediaGrid = await Bun.file("app/components/MediaGrid.vue").text();

        expect(postGrid).not.toContain("Select Page");
        expect(mediaGrid).not.toContain("Select Page");
    });

    test("keeps item checkboxes contextual until a selection exists", async () => {
        const postCard = await Bun.file("app/components/PostCard.vue").text();
        const mediaCard = await Bun.file("app/components/MediaCard.vue").text();

        for (const card of [postCard, mediaCard]) {
            expect(card).toContain("showCheckbox");
            expect(card).toContain("group-hover:opacity-100");
            expect(card).toContain("focus-within:opacity-100");
        }
    });
});
