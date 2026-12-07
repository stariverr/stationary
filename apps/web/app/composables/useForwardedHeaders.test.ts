import { beforeEach, describe, expect, test } from "bun:test";

let clientIpHeader = "";
let incoming: Record<string, string> = {};

Object.assign(globalThis, {
    useRuntimeConfig: () => ({ clientIpHeader }),
    // Like Nuxt's: the request's headers whose (lowercase) names are listed.
    useRequestHeaders: (include: string[]) => Object.fromEntries(Object.entries(incoming).filter(([name]) => include.includes(name))),
});

const { useForwardedHeaders } = await import("./useForwardedHeaders");

beforeEach(() => {
    clientIpHeader = "";
    incoming = { cookie: "session=abc", "cf-connecting-ip": "203.0.113.7", "x-real-ip": "198.51.100.1", accept: "text/html" };
});

describe("useForwardedHeaders", () => {
    test("passes on only the cookie when no client IP header is configured", () => {
        expect(useForwardedHeaders()).toEqual({ cookie: "session=abc" });
    });

    test("passes on the configured client IP header, matched case-insensitively", () => {
        clientIpHeader = "CF-Connecting-IP";
        expect(useForwardedHeaders()).toEqual({ cookie: "session=abc", "cf-connecting-ip": "203.0.113.7" });
    });

    test("leaves out headers the request does not carry", () => {
        clientIpHeader = "cf-connecting-ip";
        incoming = {};
        expect(useForwardedHeaders()).toEqual({});
    });
});
