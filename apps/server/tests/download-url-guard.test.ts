import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as dns from "node:dns/promises";
import * as v from "valibot";
import { MediaType } from "@/db/schema";
import { avatarPipeline } from "@/features/author/avatar-pipeline";
import { PostItemSchema } from "@/features/ingest/schema";
import { db } from "@/global/db";
import { env } from "@/global/env";
import { BlockedUrlError } from "@/infra/url-fetch-guard";
import { Priority } from "@/infra/queue/policy";
import { downloadStream } from "@/lib/utils/media";

const PUBLIC_IP = [{ address: "93.184.216.34", family: 4 }];

describe("downloadStream outbound URL protection", () => {
    const originalAllowed = env.ALLOWED_PRIVATE_CIDRS;
    const originalFetch = globalThis.fetch;
    let lookupSpy: ReturnType<typeof spyOn> | undefined;
    let errorSpy: ReturnType<typeof spyOn> | undefined;

    beforeEach(() => {
        env.ALLOWED_PRIVATE_CIDRS = [];
        errorSpy = spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        env.ALLOWED_PRIVATE_CIDRS = originalAllowed;
        globalThis.fetch = originalFetch;
        lookupSpy?.mockRestore();
        lookupSpy = undefined;
        errorSpy?.mockRestore();
        errorSpy = undefined;
    });

    test.each([
        "http://127.0.0.1/secret.bin",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/internal.mp4",
        "file:///etc/passwd",
    ])("rejects %s before issuing fetch", async (url) => {
        let called = false;
        globalThis.fetch = (async () => {
            called = true;
            return new Response("ok");
        }) as unknown as typeof fetch;

        await expect(downloadStream(url)).rejects.toBeInstanceOf(BlockedUrlError);
        expect(called).toBe(false);
    });

    test("rejects a domain resolving to a private IP", async () => {
        lookupSpy = spyOn(dns, "lookup").mockResolvedValue([{ address: "10.0.0.1", family: 4 }] as never);
        let called = false;
        globalThis.fetch = (async () => {
            called = true;
            return new Response("ok");
        }) as unknown as typeof fetch;

        await expect(downloadStream("https://internal.example.test/media.mp4")).rejects.toBeInstanceOf(BlockedUrlError);
        expect(called).toBe(false);
    });

    test("rejects a public URL that redirects to an internal address without fetching the target", async () => {
        lookupSpy = spyOn(dns, "lookup").mockResolvedValue(PUBLIC_IP as never);
        const fetchedUrls: string[] = [];
        globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            fetchedUrls.push(url);
            expect(init?.redirect).toBe("manual");
            return new Response(null, {
                status: 302,
                headers: { Location: "http://169.254.169.254/latest/meta-data/" },
            });
        }) as unknown as typeof fetch;

        await expect(downloadStream("https://cdn.example.test/redirect")).rejects.toBeInstanceOf(BlockedUrlError);
        expect(fetchedUrls).toEqual(["https://cdn.example.test/redirect"]);
    });

    test("follows up to 5 allowed public redirects and rejects on the 6th", async () => {
        lookupSpy = spyOn(dns, "lookup").mockResolvedValue(PUBLIC_IP as never);
        let hop = 0;
        globalThis.fetch = (async () => {
            hop++;
            if (hop <= 5) {
                return new Response(null, {
                    status: 302,
                    headers: { Location: `https://cdn.example.test/hop-${hop}` },
                });
            }
            return new Response("ok", { status: 200 });
        }) as unknown as typeof fetch;

        const okResponse = await downloadStream("https://cdn.example.test/start");
        expect(await okResponse?.text()).toBe("ok");

        hop = 0;
        globalThis.fetch = (async () => {
            hop++;
            return new Response(null, {
                status: 302,
                headers: { Location: `https://cdn.example.test/hop-${hop}` },
            });
        }) as unknown as typeof fetch;

        await expect(downloadStream("https://cdn.example.test/too-many")).rejects.toBeInstanceOf(BlockedUrlError);
        expect(hop).toBe(6);
    });

    test("checks outbound policy again on stream resume requests", async () => {
        const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
        try {
            let resolvePrivate = false;
            lookupSpy = spyOn(dns, "lookup").mockImplementation(
                async () => (resolvePrivate ? [{ address: "127.0.0.1", family: 4 }] : PUBLIC_IP) as never,
            );

            let requestCount = 0;
            globalThis.fetch = (async () => {
                requestCount++;
                let sent = false;
                const body = new ReadableStream<Uint8Array>({
                    pull(controller) {
                        if (!sent) {
                            sent = true;
                            controller.enqueue(new TextEncoder().encode("part1-"));
                            return;
                        }
                        controller.error(new Error("connection dropped"));
                    },
                });
                return new Response(body, { status: 200 });
            }) as unknown as typeof fetch;

            const res = await downloadStream("https://cdn.example.test/video.mp4");
            expect(res).not.toBeNull();
            const reader = res!.body!.getReader();
            const first = await reader.read();
            expect(new TextDecoder().decode(first.value)).toBe("part1-");

            resolvePrivate = true;
            await expect(reader.read()).rejects.toBeInstanceOf(BlockedUrlError);
            expect(requestCount).toBe(1);
        } finally {
            warnSpy.mockRestore();
        }
    });

    test("downloads public URLs and resumes Range requests normally when allowed", async () => {
        const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
        try {
            lookupSpy = spyOn(dns, "lookup").mockResolvedValue(PUBLIC_IP as never);
            let requestCount = 0;
            globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
                requestCount++;
                expect(init?.redirect).toBe("manual");
                if (requestCount === 1) {
                    let sent = false;
                    const body = new ReadableStream<Uint8Array>({
                        pull(controller) {
                            if (!sent) {
                                sent = true;
                                controller.enqueue(new TextEncoder().encode("hello "));
                                return;
                            }
                            controller.error(new Error("dropped"));
                        },
                    });
                    return new Response(body, { status: 200 });
                }
                return new Response("world", { status: 206 });
            }) as unknown as typeof fetch;

            const res = await downloadStream("https://cdn.example.test/public.mp4");
            expect(await res?.text()).toBe("hello world");
            expect(requestCount).toBe(2);
        } finally {
            warnSpy.mockRestore();
        }
    });
});

describe("ingest schema URL protocol validation", () => {
    const basePost = (overrides: { originalUrl?: string; avatarUrl?: string | null; coverUrl?: string; captionUrl?: string } = {}) => ({
        title: "Post",
        external_id: "post-1",
        author: {
            name: "Author",
            external_id: "author-1",
            ...(overrides.avatarUrl !== undefined ? { avatar_file_url: overrides.avatarUrl } : {}),
        },
        platform: "XHS",
        media: [
            {
                external_id: "media-1",
                type: MediaType.IMAGE,
                originals: [
                    {
                        url: overrides.originalUrl ?? "https://cdn.example.test/image.jpg",
                        source_key: "image",
                        kind: "IMAGE",
                    },
                ],
                ...(overrides.coverUrl ? { cover: { url: overrides.coverUrl, source_key: "cover" } } : {}),
                ...(overrides.captionUrl ? { captions: [{ url: overrides.captionUrl, source_key: "caption" }] } : {}),
            },
        ],
    });

    test("accepts http and https URLs and empty/null avatar_file_url", () => {
        expect(v.safeParse(PostItemSchema, basePost({ originalUrl: "http://cdn.example.test/a.jpg", avatarUrl: null })).success).toBe(true);
        expect(v.safeParse(PostItemSchema, basePost({ originalUrl: "https://cdn.example.test/a.jpg", avatarUrl: "" })).success).toBe(true);
        expect(v.safeParse(PostItemSchema, basePost({ avatarUrl: "https://cdn.example.test/avatar.jpg" })).success).toBe(true);
    });

    test.each([
        { originalUrl: "file:///etc/passwd" },
        { originalUrl: "ftp://cdn.example.test/a.jpg" },
        { originalUrl: "javascript:alert(1)" },
        { coverUrl: "file:///etc/passwd" },
        { captionUrl: "file:///etc/passwd" },
        { avatarUrl: "file:///etc/passwd" },
    ])("rejects non-http(s) URLs: %p", (bad) => {
        expect(v.safeParse(PostItemSchema, basePost(bad)).success).toBe(false);
    });
});

describe("avatarPipeline URL guard rejection", () => {
    let selectSpy: ReturnType<typeof spyOn> | undefined;

    afterEach(() => {
        selectSpy?.mockRestore();
        selectSpy = undefined;
    });

    test("marks blocked avatar URLs as rejected rather than retrying", async () => {
        selectSpy = spyOn(db, "select").mockImplementation((() => ({
            from: () => ({
                where: () => ({
                    limit: async () => [
                        {
                            id: "author-1",
                            avatar_file_id: null,
                            avatar_origin: null,
                            avatar_source_file_id: null,
                            avatar_source_url: "http://127.0.0.1/avatar.jpg",
                        },
                    ],
                }),
            }),
        })) as never);

        const result = await avatarPipeline.reconcile({
            subjectKind: "author",
            subjectId: "author-1",
            libraryId: "lib-1",
            space: null,
            priority: Priority.CHANGE,
            signal: new AbortController().signal,
            fence: async () => {},
        });

        expect(result.kind).toBe("rejected");
    });
});
