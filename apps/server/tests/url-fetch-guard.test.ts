import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as dns from "node:dns/promises";
import { env } from "@/global/env";
import { classifyAiError } from "@/features/ai/errors";
import { assertAllowedEndpoint, BlockedUrlError, guardedFetch, UrlResolutionError } from "@/infra/url-fetch-guard";

describe("outbound URL fetch guard", () => {
    const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;
    let lookupSpy: ReturnType<typeof spyOn> | undefined;

    beforeEach(() => {
        env.ALLOWED_PRIVATE_CIDRS = [];
    });

    afterEach(() => {
        env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
        lookupSpy?.mockRestore();
        lookupSpy = undefined;
    });

    it("rejects invalid URLs and non-http schemes", async () => {
        await expect(assertAllowedEndpoint("not a url")).rejects.toBeInstanceOf(BlockedUrlError);
        await expect(assertAllowedEndpoint("ftp://8.8.8.8/")).rejects.toBeInstanceOf(BlockedUrlError);
        await expect(assertAllowedEndpoint("file:///etc/passwd")).rejects.toBeInstanceOf(BlockedUrlError);
    });

    it("blocks loopback, private, link-local, CGNAT, metadata, and ULA destinations by default", async () => {
        for (const url of [
            "http://127.0.0.1:6379",
            "http://0.0.0.0/status",
            "http://10.0.0.1/v1",
            "http://172.16.0.1/v1",
            "http://192.168.1.1/v1",
            "http://100.64.0.1/v1",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/v1",
            "http://[::127.0.0.1]/v1",
            "http://[64:ff9b::127.0.0.1]/v1",
            "http://[fe80::1]/v1",
            "http://[fd00::1]/v1",
            "http://[::ffff:127.0.0.1]/v1",
            "http://[0:0:0:0:0:ffff:127.0.0.1]/v1",
            "http://[::ffff:7f00:1]/v1",
            "http://[::ffff:10.0.0.1]/v1",
            "http://[::ffff:169.254.169.254]/latest/meta-data",
        ]) {
            await expect(assertAllowedEndpoint(url)).rejects.toBeInstanceOf(BlockedUrlError);
        }
    });

    it("rejects hostnames whose DNS resolves to a private, loopback, or ::ffff: mapped IP", async () => {
        lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "10.0.0.1", family: 4 }] as never);
        await expect(assertAllowedEndpoint("https://internal.example.test/v1")).rejects.toBeInstanceOf(BlockedUrlError);

        lookupSpy.mockResolvedValue([{ address: "::ffff:127.0.0.1", family: 6 }] as never);
        await expect(assertAllowedEndpoint("https://mapped.example.test/v1")).rejects.toBeInstanceOf(BlockedUrlError);

        lookupSpy.mockResolvedValue([
            { address: "93.184.216.34", family: 4 },
            { address: "127.0.0.1", family: 4 },
        ] as never);
        await expect(assertAllowedEndpoint("https://dual.example.test/v1")).rejects.toBeInstanceOf(BlockedUrlError);
    });

    it("throws UrlResolutionError when DNS resolution fails", async () => {
        lookupSpy = spyOn(dns, "lookup").mockRejectedValue(new Error("ENOTFOUND"));
        await expect(assertAllowedEndpoint("https://missing.example.test/v1")).rejects.toBeInstanceOf(UrlResolutionError);
    });

    it("allows public destinations including ::ffff: mapped public IPv4", async () => {
        lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
        for (const url of [
            "https://8.8.8.8/v1",
            "https://[2606:4700:4700::1111]/v1",
            "https://[::ffff:8.8.8.8]/v1",
            "https://api.example.test/v1",
        ]) {
            await expect(assertAllowedEndpoint(url)).resolves.toBeUndefined();
        }
    });

    it("allows only explicitly allowlisted private or loopback CIDRs (including ::ffff: mapped)", async () => {
        env.ALLOWED_PRIVATE_CIDRS = ["192.168.0.0/16", "127.0.0.0/8"];
        await expect(assertAllowedEndpoint("http://192.168.1.50:11434/v1")).resolves.toBeUndefined();
        await expect(assertAllowedEndpoint("http://127.0.0.1:11434/v1")).resolves.toBeUndefined();
        await expect(assertAllowedEndpoint("http://[::ffff:127.0.0.1]:11434/v1")).resolves.toBeUndefined();
        await expect(assertAllowedEndpoint("http://10.0.0.1/v1")).rejects.toBeInstanceOf(BlockedUrlError);
        await expect(assertAllowedEndpoint("http://169.254.169.254/latest")).rejects.toBeInstanceOf(BlockedUrlError);
    });

    it("never sends a request to a blocked destination and refuses redirects in guardedFetch", async () => {
        const originalFetch = globalThis.fetch;
        const calls: Array<{ url: string; redirect: RequestInit["redirect"] }> = [];
        globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
            calls.push({ url: input instanceof Request ? input.url : String(input), redirect: init?.redirect });
            return new Response("{}");
        }) as unknown as typeof fetch;
        try {
            await expect(guardedFetch("http://10.0.0.1/v1/models")).rejects.toBeInstanceOf(BlockedUrlError);
            expect(calls).toHaveLength(0);

            await guardedFetch("https://8.8.8.8/v1");
            expect(calls).toEqual([{ url: "https://8.8.8.8/v1", redirect: "error" }]);
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it("classifies blocked URL errors appropriately for AI calls", () => {
        expect(classifyAiError(new BlockedUrlError("blocked"))).toEqual({ kind: "CONFIGURATION" });
        expect(classifyAiError(new UrlResolutionError("dns"))).toEqual({ kind: "TRANSIENT" });
    });
});
