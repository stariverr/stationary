import { describe, expect, spyOn, test } from "bun:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

import { purgeExpiredFiles } from "@/features/trash/purge-expired-files";
import { db } from "@/global/db";
import { s3 } from "@/global/s3";

const dialect = new PgDialect();
const file = { id: "018f0000-0000-7000-8000-000000000001", path: "expired.png", bucket: "test-bucket" };

// Serves the file until the query carries its id as the cursor, like a real page walk.
function mockExpiredFile() {
    return spyOn(db, "select").mockImplementation((() => ({
        from: () => ({
            where: (condition: SQL) => ({
                orderBy: () => ({
                    limit: async () => (dialect.sqlToQuery(condition).params.includes(file.id) ? [] : [file]),
                }),
            }),
        }),
    })) as never);
}

describe("purgeExpiredFiles", () => {
    test("finishes when a file keeps failing and leaves it for the next run", async () => {
        const selectSpy = mockExpiredFile();
        const deleteSpy = spyOn(s3, "delete").mockRejectedValue(new Error("S3 is down"));

        expect(await purgeExpiredFiles()).toEqual({
            purgedCount: 0,
            failedCount: 1,
            errors: [{ fileId: file.id, error: "S3 is down" }],
        });

        selectSpy.mockRestore();
        deleteSpy.mockRestore();
    });
});
