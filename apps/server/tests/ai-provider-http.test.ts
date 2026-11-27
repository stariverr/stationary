import { describe, expect, it, spyOn } from "bun:test";
import * as dns from "node:dns/promises";
import { env } from "@/global/env";
import { postJson } from "@/features/ai/providers/http";
import { AiProviderError, classifyAiError } from "@/features/ai/errors";
import { withTimeout } from "@/features/ai/utils";

describe("AI provider HTTP client", () => {
    it("normalizes status errors and removes credentials from the message", async () => {
        const originalFetch = globalThis.fetch;
        const lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
        globalThis.fetch = (async () =>
            new Response(JSON.stringify({ error: "invalid key secret-token" }), {
                status: 401,
                statusText: "Unauthorized",
                headers: { "content-type": "application/json" },
            })) as unknown as typeof fetch;

        try {
            let error: unknown;
            try {
                await postJson("https://provider.example/v1/embed?key=secret-token", {
                    headers: { Authorization: "Bearer secret-token" },
                    json: { input: "test" },
                });
            } catch (value) {
                error = value;
            }

            expect(error).toBeInstanceOf(AiProviderError);
            const providerError = error as AiProviderError;
            expect(providerError).toMatchObject({ kind: "AUTHENTICATION", status: 401 });
            expect(providerError.message).not.toContain("secret-token");
            expect(providerError.message).toContain("[REDACTED]");
        } finally {
            globalThis.fetch = originalFetch;
            lookupSpy.mockRestore();
        }
    });

    it("tells a call timeout apart from cancellation", async () => {
        const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;
        env.ALLOWED_PRIVATE_CIDRS = ["127.0.0.0/8", "::1/128"];
        const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
        const url = `http://localhost:${server.port}/v1/embed`;
        const failure = (signal: AbortSignal) =>
            postJson(url, { json: {}, signal }).then(
                () => null,
                (error: unknown) => error,
            );
        try {
            expect(classifyAiError(await failure(withTimeout(undefined, 50)))).toMatchObject({ kind: "TIMEOUT" });
            const controller = new AbortController();
            setTimeout(() => controller.abort(), 50);
            expect(classifyAiError(await failure(withTimeout(controller.signal, 5_000)))).toMatchObject({ kind: "CANCELLED" });
        } finally {
            env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
            server.stop(true);
        }
    });
});
