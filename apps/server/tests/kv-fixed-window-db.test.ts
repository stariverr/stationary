import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { kv } from "@/global/kv";

const runDbTests = process.env.RUN_DB_TESTS === "1";
const key = `test:fixed-window:${crypto.randomUUID()}`;

const ttlOf = async (k: string) => Number(await kv.evalScript("return redis.call('ttl', KEYS[1])", [k], []));

beforeAll(async () => {
    if (runDbTests) await kv.connect();
});

afterAll(async () => {
    if (!runDbTests) return;
    await kv.evalScript("return redis.call('del', KEYS[1])", [key], []);
    await kv.close();
});

describe.skipIf(!runDbTests)("kv.consumeFixedWindow (Redis)", () => {
    test("allows `limit` hits per window, then reports when the window ends", async () => {
        const k = `${key}:limit`;
        expect(await kv.consumeFixedWindow(k, 2, 30)).toEqual({ allowed: true, retryAfter: 0 });
        expect(await kv.consumeFixedWindow(k, 2, 30)).toEqual({ allowed: true, retryAfter: 0 });
        const denied = await kv.consumeFixedWindow(k, 2, 30);
        expect(denied.allowed).toBe(false);
        expect(denied.retryAfter).toBeGreaterThan(0);
        expect(denied.retryAfter).toBeLessThanOrEqual(30);
        await kv.evalScript("return redis.call('del', KEYS[1])", [k], []);
    });

    test("gives a full counter that lost its expiry a window again, so it stops denying", async () => {
        await kv.put(key, "100");
        expect(await ttlOf(key)).toBe(-1);

        const denied = await kv.consumeFixedWindow(key, 100, 1);
        expect(denied.allowed).toBe(false);
        expect(await ttlOf(key)).toBeGreaterThan(0);

        await Bun.sleep(1100);
        expect(await kv.consumeFixedWindow(key, 100, 1)).toEqual({ allowed: true, retryAfter: 0 });
    });
});
