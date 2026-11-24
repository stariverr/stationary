import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { db } from "@/global/db";
import { s3 } from "@/global/s3";
import { startDailyCleanup, stopDailyCleanup } from "@/features/cleanup/daily-cleanup";
import { purgeStaleDrafts } from "@/features/import/purge-stale-drafts";

const dialect = new PgDialect();
const draft = {
    draftId: "018f0000-0000-7000-8000-000000000002",
    fileId: "018f0000-0000-7000-8000-000000000003",
    filePath: "draft.png",
    fileBucket: "test-bucket",
};

describe("purgeStaleDrafts", () => {
    test("finishes when a draft keeps failing and leaves it for the next run", async () => {
        // Serves the draft until the query carries its id as the cursor, like a real page walk.
        const selectSpy = spyOn(db, "select").mockImplementation((() => ({
            from: () => ({
                innerJoin: () => ({
                    where: (condition: SQL) => ({
                        orderBy: () => ({
                            limit: async () => (dialect.sqlToQuery(condition).params.includes(draft.draftId) ? [] : [draft]),
                        }),
                    }),
                }),
            }),
        })) as never);
        const deleteSpy = spyOn(s3, "delete").mockRejectedValue(new Error("S3 is down"));

        expect(await purgeStaleDrafts()).toEqual({
            purgedCount: 0,
            failedCount: 1,
            errors: [{ draftId: draft.draftId, error: "S3 is down" }],
        });

        selectSpy.mockRestore();
        deleteSpy.mockRestore();
    });
});

describe("daily cleanup", () => {
    afterEach(() => {
        stopDailyCleanup();
    });

    test("runs every step immediately, and a failed step does not stop the next", async () => {
        const selectSpy = spyOn(db, "select").mockImplementation((() => {
            throw new Error("database is down");
        }) as never);
        const errorSpy = spyOn(console, "error").mockImplementation(() => {});

        startDailyCleanup();
        await Bun.sleep(0);

        expect(errorSpy.mock.calls.map(([message]) => message)).toEqual([
            "[Cleanup] Expired files failed: database is down",
            "[Cleanup] Stale drafts failed: database is down",
            "[Cleanup] Orphan tags failed: database is down",
        ]);

        selectSpy.mockRestore();
        errorSpy.mockRestore();
    });
});
