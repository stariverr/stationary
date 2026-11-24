import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { kv } from "@/global/kv";
import { enforceOtpRateLimits } from "@/lib/auth/otp-rate-limit";

function mockWindows(blocked: (key: string) => boolean = () => false) {
    return spyOn(kv, "consumeFixedWindow").mockImplementation(async (key) =>
        blocked(key) ? { allowed: false, retryAfter: 42 } : { allowed: true, retryAfter: 0 },
    );
}

const consumedKeys = (spy: ReturnType<typeof mockWindows>) => spy.mock.calls.map(([key]) => key.replace(/:[0-9a-f]{64}$/, ""));

describe("enforceOtpRateLimits", () => {
    afterEach(() => {
        (kv.consumeFixedWindow as unknown as { mockRestore?: () => void }).mockRestore?.();
    });

    test("limits the email and the client IP", async () => {
        const spy = mockWindows();

        await enforceOtpRateLimits("Carol@Example.com", "198.51.100.1");

        expect(consumedKeys(spy)).toEqual(["rate-limit:email:cooldown", "rate-limit:email:daily", "rate-limit:ip:hourly:198.51.100.1"]);
    });

    test("skips the per-IP limit when the client IP is unknown", async () => {
        const spy = mockWindows();

        await enforceOtpRateLimits("carol@example.com", null);

        expect(consumedKeys(spy)).toEqual(["rate-limit:email:cooldown", "rate-limit:email:daily"]);
    });

    test("keys the email limits by the normalized address", async () => {
        const spy = mockWindows();

        await enforceOtpRateLimits(" Carol@Example.com ", null);
        await enforceOtpRateLimits("carol@example.com", null);

        expect(spy.mock.calls[0]![0]).toBe(spy.mock.calls[2]![0]);
    });

    test("refuses with Retry-After once a window is used up", async () => {
        mockWindows((key) => key.startsWith("rate-limit:ip:"));

        const error = await enforceOtpRateLimits("carol@example.com", "198.51.100.1").catch((e: unknown) => e);

        expect(error).toMatchObject({ statusCode: 429, body: { code: "IP_HOURLY_LIMIT" }, headers: { "Retry-After": "42" } });
    });
});
