import { NotFound } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { File as DbFile, FileStatus } from "@/db/schema";
import { activateFile, FileActivationError } from "@/features/media/storage";
import { purgeExpiredFiles } from "@/features/trash/purge-expired-files";
import { db } from "@/global/db";
import { s3 } from "@/global/s3";

const databaseTest = process.env.RUN_DB_TESTS === "1" ? test : test.skip;
const file = { id: "018f0000-0000-7000-8000-000000000001", path: "expired.png", bucket: "test-bucket" };

function mockClaimSequence(batches: Array<Array<typeof file>>) {
    return spyOn(db, "update").mockImplementation((() => ({
        set: () => ({
            where: () => ({
                returning: async () => batches.shift() ?? [],
            }),
        }),
    })) as never);
}

describe("purgeExpiredFiles (unit)", () => {
    test("finishes when a file keeps failing and leaves it for the next run", async () => {
        const updateSpy = mockClaimSequence([[file]]);
        const deleteSpy = spyOn(s3, "delete").mockRejectedValue(new Error("S3 is down"));

        try {
            expect(await purgeExpiredFiles()).toEqual({
                purgedCount: 0,
                failedCount: 1,
                errors: [{ fileId: file.id, error: "S3 is down" }],
            });
        } finally {
            updateSpy.mockRestore();
            deleteSpy.mockRestore();
        }
    });

    test("treats S3 404 NotFound / NoSuchKey as already deleted and deletes the File row", async () => {
        const updateSpy = mockClaimSequence([[file]]);
        const s3Spy = spyOn(s3, "delete").mockRejectedValue(new NotFound({ message: "NotFound", $metadata: { httpStatusCode: 404 } }));
        const dbDeleteSpy = spyOn(db, "delete").mockImplementation((() => ({
            where: () => ({
                returning: async () => [{ id: file.id }],
            }),
        })) as never);

        try {
            expect(await purgeExpiredFiles()).toEqual({
                purgedCount: 1,
                failedCount: 0,
                errors: [],
            });
            expect(dbDeleteSpy).toHaveBeenCalledTimes(1);
        } finally {
            updateSpy.mockRestore();
            s3Spy.mockRestore();
            dbDeleteSpy.mockRestore();
        }
    });

    test("deletes S3 objects concurrently up to the concurrency cap of 8", async () => {
        const files = Array.from({ length: 16 }, (_, index) => ({
            id: `018f0000-0000-7000-8000-${String(index).padStart(12, "0")}`,
            path: `v3/f/00/${index}.png`,
            bucket: "test-bucket",
        }));
        const updateSpy = mockClaimSequence([files]);
        let active = 0;
        let maxActive = 0;
        const s3Spy = spyOn(s3, "delete").mockImplementation(async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            await Bun.sleep(10);
            active--;
        });
        const dbDeleteSpy = spyOn(db, "delete").mockImplementation((() => ({
            where: () => ({
                returning: async () => [{ id: "x" }],
            }),
        })) as never);

        try {
            const result = await purgeExpiredFiles();
            expect(result).toEqual({ purgedCount: 16, failedCount: 0, errors: [] });
            expect(maxActive).toBeGreaterThan(1);
            expect(maxActive).toBeLessThanOrEqual(8);
        } finally {
            updateSpy.mockRestore();
            s3Spy.mockRestore();
            dbDeleteSpy.mockRestore();
        }
    });
});

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("purgeExpiredFiles (DB)", () => {
    const createdIds: string[] = [];

    afterEach(async () => {
        if (createdIds.length > 0) {
            await db.delete(DbFile).where(inArray(DbFile.id, createdIds));
            createdIds.length = 0;
        }
    });

    async function insertFile(values: { status: FileStatus; createTime?: Temporal.Instant; deleteTime?: Temporal.Instant | null }) {
        const id = crypto.randomUUID();
        createdIds.push(id);
        const [row] = await db
            .insert(DbFile)
            .values({
                id,
                path: `v3/f/${id.slice(-2)}/${id}.png`,
                bucket: "test-bucket",
                mime_type: "image/png",
                extension: "png",
                size: 10,
                status: values.status,
                create_time: values.createTime ?? Temporal.Now.instant(),
                delete_time: values.deleteTime ?? null,
            })
            .returning();
        return row!;
    }

    databaseTest("does not delete a row restored to ACTIVE after being claimed as PURGING", async () => {
        const old = Temporal.Now.instant().subtract({ hours: 31 * 24 });
        const row = await insertFile({ status: FileStatus.DELETED, createTime: old, deleteTime: old });

        const s3Spy = spyOn(s3, "delete").mockImplementation(async (key) => {
            if (key === row.path) {
                await db.update(DbFile).set({ status: FileStatus.ACTIVE, delete_time: null }).where(eq(DbFile.id, row.id));
            }
        });
        try {
            await purgeExpiredFiles();
            const [remaining] = await db.select().from(DbFile).where(eq(DbFile.id, row.id));
            expect(remaining?.status).toBe(FileStatus.ACTIVE);
        } finally {
            s3Spy.mockRestore();
        }
    });

    databaseTest("two concurrent purge runs never claim the same file twice", async () => {
        const old = Temporal.Now.instant().subtract({ hours: 31 * 24 });
        const rows = await Promise.all([
            insertFile({ status: FileStatus.DELETED, createTime: old, deleteTime: old }),
            insertFile({ status: FileStatus.DELETED, createTime: old, deleteTime: old }),
            insertFile({ status: FileStatus.DELETED, createTime: old, deleteTime: old }),
        ]);
        const targetPaths = new Set(rows.map((r) => r.path));
        const deletedPaths: string[] = [];

        const s3Spy = spyOn(s3, "delete").mockImplementation(async (key) => {
            if (targetPaths.has(key)) deletedPaths.push(key);
            await Bun.sleep(15);
        });
        try {
            await Promise.all([purgeExpiredFiles(), purgeExpiredFiles()]);
            expect(deletedPaths.sort()).toEqual([...targetPaths].sort());
        } finally {
            s3Spy.mockRestore();
        }
    });

    databaseTest("deletes row on S3 404 and re-claims failed PURGING row after 1 hour", async () => {
        const old = Temporal.Now.instant().subtract({ hours: 31 * 24 });
        const notFoundRow = await insertFile({ status: FileStatus.DELETED, createTime: old, deleteTime: old });
        const failingRow = await insertFile({ status: FileStatus.DELETED, createTime: old, deleteTime: old });

        let failTarget = true;
        const s3Spy = spyOn(s3, "delete").mockImplementation(async (key) => {
            if (key === notFoundRow.path) {
                throw new NotFound({ message: "NotFound", $metadata: { httpStatusCode: 404 } });
            }
            if (key === failingRow.path && failTarget) {
                throw new Error("temporary S3 outage");
            }
        });
        try {
            await purgeExpiredFiles();

            // 404 row was purged; failed row remains PURGING.
            expect(await db.select().from(DbFile).where(eq(DbFile.id, notFoundRow.id))).toHaveLength(0);
            const [stuck] = await db.select().from(DbFile).where(eq(DbFile.id, failingRow.id));
            expect(stuck?.status).toBe(FileStatus.PURGING);

            // Immediate second run does not re-claim a recently claimed PURGING row.
            failTarget = false;
            await purgeExpiredFiles();
            const [stillStuck] = await db.select().from(DbFile).where(eq(DbFile.id, failingRow.id));
            expect(stillStuck?.status).toBe(FileStatus.PURGING);

            // Once delete_time is > 1 hour ago, the next run re-claims and deletes it.
            await db
                .update(DbFile)
                .set({ delete_time: Temporal.Now.instant().subtract({ hours: 2 }) })
                .where(eq(DbFile.id, failingRow.id));
            await purgeExpiredFiles();
            expect(await db.select().from(DbFile).where(eq(DbFile.id, failingRow.id))).toHaveLength(0);
        } finally {
            s3Spy.mockRestore();
        }
    });

    databaseTest("reaps PENDING and UPLOADED orphans > 24h old while keeping fresh ones and old ACTIVE files", async () => {
        const now = Temporal.Now.instant();
        const over24h = now.subtract({ hours: 25 });
        const under24h = now.subtract({ hours: 12 });
        const over30d = now.subtract({ hours: 35 * 24 });

        const oldPending = await insertFile({ status: FileStatus.PENDING, createTime: over24h });
        const oldUploaded = await insertFile({ status: FileStatus.UPLOADED, createTime: over24h });
        const freshPending = await insertFile({ status: FileStatus.PENDING, createTime: under24h });
        const freshUploaded = await insertFile({ status: FileStatus.UPLOADED, createTime: under24h });
        const oldActive = await insertFile({ status: FileStatus.ACTIVE, createTime: over30d });

        const s3Spy = spyOn(s3, "delete").mockImplementation(async (key) => {
            if (key === oldPending.path) {
                throw new NotFound({ message: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
            }
        });
        try {
            await purgeExpiredFiles();

            expect(await db.select().from(DbFile).where(eq(DbFile.id, oldPending.id))).toHaveLength(0);
            expect(await db.select().from(DbFile).where(eq(DbFile.id, oldUploaded.id))).toHaveLength(0);
            expect((await db.select().from(DbFile).where(eq(DbFile.id, freshPending.id)))[0]?.status).toBe(FileStatus.PENDING);
            expect((await db.select().from(DbFile).where(eq(DbFile.id, freshUploaded.id)))[0]?.status).toBe(FileStatus.UPLOADED);
            expect((await db.select().from(DbFile).where(eq(DbFile.id, oldActive.id)))[0]?.status).toBe(FileStatus.ACTIVE);
        } finally {
            s3Spy.mockRestore();
        }
    });

    databaseTest("activation fails when an UPLOADED file has already been claimed as PURGING", async () => {
        const over24h = Temporal.Now.instant().subtract({ hours: 25 });
        const row = await insertFile({ status: FileStatus.UPLOADED, createTime: over24h });

        const s3Spy = spyOn(s3, "delete").mockImplementation(async (key) => {
            if (key === row.path) {
                await expect(activateFile(db, row.id)).rejects.toBeInstanceOf(FileActivationError);
            }
        });
        try {
            await purgeExpiredFiles();
            expect(await db.select().from(DbFile).where(eq(DbFile.id, row.id))).toHaveLength(0);
        } finally {
            s3Spy.mockRestore();
        }
    });
});
