import { describe, expect, test } from "bun:test";
import { isS3NotFoundError, s3 } from "@/global/s3";

describe("isS3NotFoundError", () => {
    test("matches Bun S3Error and HTTP 404 shapes", () => {
        expect(isS3NotFoundError(Object.assign(new Error("missing"), { name: "S3Error", code: "NoSuchKey" }))).toBe(true);
        expect(isS3NotFoundError(Object.assign(new Error("missing"), { name: "S3Error", code: "NotFound" }))).toBe(true);
        expect(isS3NotFoundError({ name: "NotFound" })).toBe(true);
        expect(isS3NotFoundError({ Code: "NoSuchKey" })).toBe(true);
        expect(isS3NotFoundError({ status: 404 })).toBe(true);
        expect(isS3NotFoundError(Object.assign(new Error("denied"), { name: "S3Error", code: "AccessDenied", status: 403 }))).toBe(false);
        expect(isS3NotFoundError(new Error("network"))).toBe(false);
        expect(isS3NotFoundError(null)).toBe(false);
    });
});

describe("s3 presign", () => {
    test("generates path-style GET presigned URL with optional downloadName", async () => {
        const plain = new URL(await s3.getPresignedUrl("/v3/f/ab/file.mp4", { bucket: "my-bucket", expiresInSeconds: 600 }));
        expect(plain.pathname).toBe("/my-bucket/v3/f/ab/file.mp4");
        expect(plain.searchParams.get("X-Amz-Expires")).toBe("600");
        expect(plain.searchParams.get("response-content-disposition")).toBeNull();

        const download = new URL(await s3.getPresignedUrl("v3/f/ab/file.mp4", { bucket: "my-bucket", downloadName: "hello world.mp4" }));
        expect(download.searchParams.get("response-content-disposition")).toBe("attachment; filename*=UTF-8''hello%20world.mp4");
    });

    test("generates PUT presigned URL without response-content-type query override", async () => {
        const url = new URL(
            await s3.getUploadPresignedUrl("/v3/f/ab/file.png", { bucket: "my-bucket", contentType: "image/png", expiresInSeconds: 1200 }),
        );
        expect(url.pathname).toBe("/my-bucket/v3/f/ab/file.png");
        expect(url.searchParams.get("X-Amz-Expires")).toBe("1200");
        expect(url.searchParams.get("response-content-type")).toBeNull();
    });
});

describe("s3 HTTP operations", () => {
    test("supports read, range, maxBytes, stat, write, stream abort, delete, and SigV4 copy", async () => {
        const requests: Array<{
            method: string;
            pathname: string;
            search: string;
            range: string | null;
            contentType: string | null;
            copySource: string | null;
            authorization: string | null;
            amzDate: string | null;
            amzContentSha256: string | null;
            bodyLength: number;
        }> = [];
        const objects = new Map<string, { body: Uint8Array; type: string }>();
        objects.set("/test-bucket/v3/f/01/hello world.txt", { body: new TextEncoder().encode("0123456789"), type: "text/plain" });

        const server = Bun.serve({
            port: 0,
            async fetch(req) {
                const url = new URL(req.url);
                const body = new Uint8Array(await req.arrayBuffer());
                requests.push({
                    method: req.method,
                    pathname: url.pathname,
                    search: url.search,
                    range: req.headers.get("range"),
                    contentType: req.headers.get("content-type"),
                    copySource: req.headers.get("x-amz-copy-source"),
                    authorization: req.headers.get("authorization"),
                    amzDate: req.headers.get("x-amz-date"),
                    amzContentSha256: req.headers.get("x-amz-content-sha256"),
                    bodyLength: body.byteLength,
                });

                if (req.method === "POST" && url.searchParams.has("uploads")) {
                    return new Response("<InitiateMultipartUploadResult><UploadId>u1</UploadId></InitiateMultipartUploadResult>", {
                        status: 200,
                        headers: { "content-type": "application/xml" },
                    });
                }
                if (req.method === "DELETE" && url.searchParams.has("uploadId")) {
                    return new Response(null, { status: 204 });
                }
                if (req.method === "PUT" && req.headers.get("x-amz-copy-source")) {
                    const source = decodeURIComponent(req.headers.get("x-amz-copy-source")!);
                    if (source.includes("xml-error")) {
                        return new Response("<Error><Code>InternalError</Code><Message>copy failed</Message></Error>", { status: 200 });
                    }
                    const found = objects.get(source);
                    if (!found) {
                        return new Response("<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>", { status: 404 });
                    }
                    objects.set(decodeURIComponent(url.pathname), found);
                    return new Response('<CopyObjectResult><ETag>"copied"</ETag></CopyObjectResult>', { status: 200 });
                }
                if (req.method === "PUT") {
                    objects.set(decodeURIComponent(url.pathname), {
                        body,
                        type: req.headers.get("content-type") ?? "application/octet-stream",
                    });
                    return new Response(null, { status: 200, headers: { etag: '"put"' } });
                }
                if (req.method === "DELETE") {
                    const key = decodeURIComponent(url.pathname);
                    if (!objects.delete(key)) {
                        return new Response("<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>", { status: 404 });
                    }
                    return new Response(null, { status: 204 });
                }
                const entry = objects.get(decodeURIComponent(url.pathname));
                if (!entry) {
                    return new Response("<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>", { status: 404 });
                }
                if (req.method === "HEAD") {
                    return new Response(null, {
                        status: 200,
                        headers: { "content-length": String(entry.body.byteLength), "content-type": entry.type, etag: '"head"' },
                    });
                }
                if (req.method === "GET") {
                    const range = req.headers.get("range");
                    if (range) {
                        const match = /bytes=(\d+)-(\d+)/.exec(range);
                        const start = Number(match![1]);
                        const end = Number(match![2]);
                        const slice = entry.body.slice(start, end + 1);
                        return new Response(slice, { status: 206, headers: { "content-length": String(slice.byteLength) } });
                    }
                    return new Response(entry.body, { status: 200, headers: { "content-length": String(entry.body.byteLength) } });
                }
                return new Response("unexpected", { status: 400 });
            },
        });

        try {
            const endpoint = server.url.toString().replace(/\/$/, "");
            // Run in a subprocess so s3Client initializes against this test's ephemeral endpoint without mutating module state.
            const script = `
                import { s3, S3ObjectTooLargeError, isS3NotFoundError } from "./src/global/s3.ts";
                const bucket = "test-bucket";
                const decoder = new TextDecoder();

                const full = decoder.decode(await s3.read("/v3/f/01/hello world.txt", { bucket, maxBytes: 100 }));
                const range = decoder.decode(await s3.read("v3/f/01/hello world.txt", { bucket, maxBytes: 10, range: { start: 2, end: 5 } }));
                let tooLarge = false;
                try {
                    await s3.read("v3/f/01/hello world.txt", { bucket, maxBytes: 5 });
                } catch (e) {
                    tooLarge = e instanceof S3ObjectTooLargeError && e.size === 10 && e.maxBytes === 5;
                }
                let readMissing = false;
                try {
                    await s3.read("missing.txt", { bucket, maxBytes: 10 });
                } catch (e) {
                    readMissing = isS3NotFoundError(e);
                }

                const statOk = await s3.stat("v3/f/01/hello world.txt", { bucket });
                const statMissing = await s3.stat("missing.txt", { bucket });

                await s3.write("v3/f/02/data.bin", new Uint8Array([1, 2, 3]), { bucket, type: "application/octet-stream" });
                const streamData = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([4, 5, 6, 7])); c.close(); } });
                await s3.write("v3/f/03/stream.png", streamData, { bucket, type: "image/png" });

                await s3.copy("/v3/f/01/hello world.txt", "/v3/f/04/copied name.txt", { bucket });
                const copied = decoder.decode(await s3.read("v3/f/04/copied name.txt", { bucket, maxBytes: 100 }));

                let copyXmlErr = false;
                try {
                    await s3.copy("xml-error.txt", "dst.txt", { bucket });
                } catch (e) {
                    copyXmlErr = e instanceof Error && e.code === "InternalError";
                }

                await s3.delete("v3/f/02/data.bin", { bucket });
                let deleteMissing = false;
                try {
                    await s3.delete("missing.txt", { bucket });
                } catch (e) {
                    deleteMissing = isS3NotFoundError(e);
                }

                const ac = new AbortController();
                let abortRejected = false;
                const abortedStream = new ReadableStream({
                    start(c) { c.enqueue(new Uint8Array(6 * 1024 * 1024)); },
                    async pull() {
                        await Bun.sleep(25);
                        ac.abort(new Error("cancelled"));
                    },
                });
                try {
                    await s3.write("v3/f/05/aborted.bin", abortedStream, { bucket, type: "application/octet-stream", signal: ac.signal });
                } catch {
                    abortRejected = true;
                }
                await Bun.sleep(25);

                console.log(JSON.stringify({ full, range, tooLarge, readMissing, statOk, statMissing, copied, copyXmlErr, deleteMissing, abortRejected }));
            `;
            const proc = Bun.spawn([process.execPath, "-e", script], {
                cwd: import.meta.dir + "/..",
                env: {
                    ...process.env,
                    S3_ENDPOINT: endpoint,
                    S3_ACCESS_KEY_ID: "ak",
                    S3_SECRET_ACCESS_KEY: "sk",
                    S3_REGION: "us-east-1",
                    S3_BUCKET: "test-bucket",
                },
                stdout: "pipe",
                stderr: "pipe",
            });
            const [stdout, stderr, exitCode] = await Promise.all([
                new Response(proc.stdout).text(),
                new Response(proc.stderr).text(),
                proc.exited,
            ]);
            expect(stderr).toBe("");
            expect(exitCode).toBe(0);
            expect(JSON.parse(stdout.trim())).toEqual({
                full: "0123456789",
                range: "2345",
                tooLarge: true,
                readMissing: true,
                statOk: { size: 10 },
                statMissing: null,
                copied: "0123456789",
                copyXmlErr: true,
                deleteMissing: true,
                abortRejected: true,
            });

            const copyReq = requests.find((r) => r.method === "PUT" && r.copySource === "/test-bucket/v3/f/01/hello%20world.txt");
            expect(copyReq).toBeDefined();
            expect(copyReq?.pathname).toBe("/test-bucket/v3/f/04/copied%20name.txt");
            expect(copyReq?.authorization).toContain("AWS4-HMAC-SHA256 Credential=ak/");
            expect(copyReq?.authorization).toContain("SignedHeaders=host;x-amz-content-sha256;x-amz-copy-source;x-amz-date");
            expect(copyReq?.amzContentSha256).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
            expect(copyReq?.amzDate).toMatch(/^\d{8}T\d{6}Z$/);

            const streamUpload = requests.find((r) => r.method === "PUT" && r.pathname === "/test-bucket/v3/f/03/stream.png");
            expect(streamUpload?.contentType).toBe("image/png");
            expect(streamUpload?.bodyLength).toBe(4);

            const multipartAbort = requests.find((r) => r.method === "DELETE" && r.pathname === "/test-bucket/v3/f/05/aborted.bin");
            expect(multipartAbort?.search).toContain("uploadId=u1");
        } finally {
            server.stop(true);
        }
    });
});
