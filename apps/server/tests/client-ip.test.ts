import { describe, expect, test } from "bun:test";
import { getIP } from "better-auth/api";
import { clientIpOptions } from "@/lib/auth/client-ip";

const spoofed = new Headers({
    "x-forwarded-for": "203.0.113.7",
    "cf-connecting-ip": "203.0.113.8",
    "x-real-ip": "198.51.100.1",
});

const ipFor = (header: string | undefined) => getIP(spoofed, { advanced: { ipAddress: clientIpOptions(header) } });

describe("clientIpOptions", () => {
    test("reads the client IP from the configured header only", () => {
        expect(ipFor("x-real-ip")).toBe("198.51.100.1");
        expect(ipFor("cf-connecting-ip")).toBe("203.0.113.8");
    });

    test("trusts no header when none is configured", () => {
        expect(ipFor(undefined)).toBeNull();
    });
});
