import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { db } from "@/global/db";
import { startDailyCleanup, stopDailyCleanup } from "@/features/cleanup/daily-cleanup";

describe("daily cleanup", () => {
    afterEach(() => {
        stopDailyCleanup();
    });

    test("runs every step immediately, and a failed step does not stop the next", async () => {
        const updateSpy = spyOn(db, "update").mockImplementation((() => {
            throw new Error("database is down");
        }) as never);
        const selectSpy = spyOn(db, "select").mockImplementation((() => {
            throw new Error("database is down");
        }) as never);
        const errorSpy = spyOn(console, "error").mockImplementation(() => {});

        startDailyCleanup();
        await Bun.sleep(0);

        expect(errorSpy.mock.calls.map(([message]) => message)).toEqual([
            "[Cleanup] Orphan post images failed: database is down",
            "[Cleanup] Expired files failed: database is down",
            "[Cleanup] Orphan tags failed: database is down",
        ]);

        updateSpy.mockRestore();
        selectSpy.mockRestore();
        errorSpy.mockRestore();
    });
});
