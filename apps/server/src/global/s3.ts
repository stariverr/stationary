import { S3Client } from "bun";
import { env } from "@/global/env";

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MULTIPART_PART_SIZE = 1024 * 1024 * 5;
const MULTIPART_QUEUE_SIZE = 4;

/** Thrown by `S3.read` when the object is larger than the caller accepts. */
export class S3ObjectTooLargeError extends Error {
    constructor(
        public readonly size: number,
        public readonly maxBytes: number,
    ) {
        super(`Object is ${size} bytes, over the ${maxBytes} byte limit`);
        this.name = "S3ObjectTooLargeError";
    }
}

/** Returns true when an S3 error indicates the object or key does not exist (404 / NoSuchKey / NotFound). */
export function isS3NotFoundError(err: unknown): boolean {
    if (typeof err !== "object" || err === null) return false;
    const record = err as { name?: unknown; code?: unknown; Code?: unknown; status?: unknown };
    return (
        record.code === "NoSuchKey" ||
        record.code === "NotFound" ||
        record.name === "NotFound" ||
        record.name === "NoSuchKey" ||
        record.Code === "NoSuchKey" ||
        record.Code === "NotFound" ||
        record.status === 404
    );
}

const s3Client = new S3Client({
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    // virtualHostedStyle defaults to false (path-style), matching the previous forcePathStyle: true.
});

function normalizeKey(key: string): string {
    return key.startsWith("/") ? key.slice(1) : key;
}

/** RFC 3986 percent-encoding for AWS SigV4 canonical URIs and x-amz-copy-source, preserving `/`. */
function encodeS3Path(path: string): string {
    return path
        .split("/")
        .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`))
        .join("/");
}

function hmacSha256(key: string | Uint8Array, data: string): Uint8Array {
    return new Bun.CryptoHasher("sha256", key).update(data).digest();
}

function sha256Hex(data: string): string {
    return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

function createS3Error(message: string, options: { code?: string; status?: number }): Error {
    const err = new Error(message) as Error & { code?: string; status?: number };
    err.name = "S3Error";
    if (options.code !== undefined) err.code = options.code;
    if (options.status !== undefined) err.status = options.status;
    return err;
}

function parseXmlTag(xml: string, tag: string): string | undefined {
    return new RegExp(`<${tag}>([^<]+)</${tag}>`).exec(xml)?.[1];
}

function toAmzDate(instant: Temporal.Instant): string {
    return instant
        .toString()
        .replace(/[-:]/g, "")
        .replace(/\.\d+Z$/, "Z");
}

/** Wraps a ReadableStream so aborting `signal` cancels the source reader and errors the stream (aborting multipart uploads). */
function withAbortSignal(
    stream: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
): { stream: ReadableStream<Uint8Array>; cleanup: () => void } {
    if (!signal) return { stream, cleanup: () => {} };

    const reader = stream.getReader();
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
    const onAbort = () => {
        const reason = signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
        void reader.cancel(reason).catch(() => {});
        try {
            controllerRef?.error(reason);
        } catch {
            // Stream may already be closed or errored.
        }
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const wrapped = new ReadableStream<Uint8Array>({
        start(controller) {
            controllerRef = controller;
            if (signal.aborted) onAbort();
        },
        async pull(controller) {
            try {
                const { done, value } = await reader.read();
                if (signal.aborted) {
                    onAbort();
                    return;
                }
                if (done) {
                    controller.close();
                    return;
                }
                controller.enqueue(value);
            } catch (error) {
                controller.error(error);
            }
        },
        cancel(reason) {
            return reader.cancel(reason);
        },
    });

    return {
        stream: wrapped,
        cleanup: () => signal.removeEventListener("abort", onAbort),
    };
}

class S3 {
    /** Access from Private Network (internal usage only) */
    /** With `downloadName`, the URL serves the object as an attachment under that file name. */
    public async getPresignedUrl(
        key: string,
        options: { bucket: string; expiresInSeconds?: number; downloadName?: string },
    ): Promise<string> {
        return s3Client.presign(normalizeKey(key), {
            bucket: options.bucket,
            expiresIn: options.expiresInSeconds ?? 900,
            ...(options.downloadName
                ? { contentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(options.downloadName)}` }
                : {}),
        });
    }

    /**
     * Reads an object, or with `range` only the inclusive byte range `start-end`, through the S3 endpoint,
     * rejecting responses over `maxBytes` before downloading them.
     */
    public async read(
        key: string,
        options: { bucket: string; maxBytes: number; range?: { start: number; end: number }; signal?: AbortSignal },
    ): Promise<Uint8Array> {
        options.signal?.throwIfAborted();
        const path = normalizeKey(key);
        const url = s3Client.presign(path, { bucket: options.bucket, expiresIn: 300 });
        const headers: Record<string, string> | undefined = options.range
            ? { Range: `bytes=${options.range.start}-${options.range.end}` }
            : undefined;
        // Presign + fetch gives Range, Content-Length pre-check, and AbortSignal across headers and body download.
        const response = await fetch(url, { headers, signal: options.signal });
        if (!response.ok) {
            const body = await response.text().catch(() => "");
            const code = parseXmlTag(body, "Code") ?? (response.status === 404 ? "NoSuchKey" : undefined);
            const message = parseXmlTag(body, "Message");
            throw createS3Error(
                `S3 GET ${path} failed with ${response.status}${code ? ` (${code})` : ""}${message ? `: ${message}` : ""}`,
                {
                    code,
                    status: response.status,
                },
            );
        }
        const size = Number(response.headers.get("content-length") ?? 0);
        if (size > options.maxBytes) {
            await response.body?.cancel();
            throw new S3ObjectTooLargeError(size, options.maxBytes);
        }
        return new Uint8Array(await response.arrayBuffer());
    }

    public async getUploadPresignedUrl(
        key: string,
        options: { bucket: string; contentType?: string; expiresInSeconds?: number },
    ): Promise<string> {
        // Bun's presign maps `type` to the `response-content-type` GET override instead of signing the PUT Content-Type header.
        return s3Client.presign(normalizeKey(key), {
            bucket: options.bucket,
            method: "PUT",
            expiresIn: options.expiresInSeconds ?? 900,
        });
    }

    public async delete(key: string, options: { bucket: string }): Promise<void> {
        await s3Client.delete(normalizeKey(key), { bucket: options.bucket });
    }

    public async write(
        key: string,
        data: Uint8Array | ReadableStream | Blob,
        options: {
            type: string;
            bucket: string;
            contentLength?: number;
            signal?: AbortSignal;
        },
    ): Promise<void> {
        options.signal?.throwIfAborted();
        const path = normalizeKey(key);
        const uploadOptions = {
            bucket: options.bucket,
            type: options.type,
            partSize: MULTIPART_PART_SIZE,
            queueSize: MULTIPART_QUEUE_SIZE,
        };
        if (data instanceof ReadableStream) {
            const { stream, cleanup } = withAbortSignal(data, options.signal);
            try {
                await s3Client.write(path, new Response(stream), uploadOptions);
            } finally {
                cleanup();
            }
            return;
        }
        await s3Client.write(path, data, uploadOptions);
        options.signal?.throwIfAborted();
    }

    /** Server-side S3 CopyObject signed with SigV4 (Bun.S3Client does not expose CopyObject). */
    public async copy(sourceKey: string, destinationKey: string, options: { bucket: string; signal?: AbortSignal }): Promise<void> {
        options.signal?.throwIfAborted();
        const endpoint = new URL(env.S3_ENDPOINT);
        const basePath = endpoint.pathname.replace(/\/+$/, "");
        const encodedBucket = encodeS3Path(options.bucket);
        const canonicalUri = `${basePath}/${encodedBucket}/${encodeS3Path(normalizeKey(destinationKey))}`;
        const copySource = `/${encodedBucket}/${encodeS3Path(normalizeKey(sourceKey))}`;

        const amzDate = toAmzDate(Temporal.Now.instant());
        const dateStamp = amzDate.slice(0, 8);
        const scope = `${dateStamp}/${env.S3_REGION}/s3/aws4_request`;
        const signedHeaders = "host;x-amz-content-sha256;x-amz-copy-source;x-amz-date";
        const canonicalHeaders = [
            `host:${endpoint.host}`,
            `x-amz-content-sha256:${EMPTY_SHA256}`,
            `x-amz-copy-source:${copySource}`,
            `x-amz-date:${amzDate}`,
        ].join("\n");
        const canonicalRequest = ["PUT", canonicalUri, "", `${canonicalHeaders}\n`, signedHeaders, EMPTY_SHA256].join("\n");
        const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");

        const kDate = hmacSha256(`AWS4${env.S3_SECRET_ACCESS_KEY}`, dateStamp);
        const kRegion = hmacSha256(kDate, env.S3_REGION);
        const kService = hmacSha256(kRegion, "s3");
        const kSigning = hmacSha256(kService, "aws4_request");
        const signature = new Bun.CryptoHasher("sha256", kSigning).update(stringToSign).digest("hex");
        const authorization = `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

        const response = await fetch(`${endpoint.origin}${canonicalUri}`, {
            method: "PUT",
            headers: {
                "x-amz-content-sha256": EMPTY_SHA256,
                "x-amz-copy-source": copySource,
                "x-amz-date": amzDate,
                Authorization: authorization,
            },
            signal: options.signal,
        });
        const body = await response.text().catch(() => "");
        // S3 CopyObject can report failures as HTTP 200 with an <Error> XML body.
        if (!response.ok || body.includes("<Error>")) {
            const code = parseXmlTag(body, "Code") ?? (response.status === 404 ? "NoSuchKey" : undefined);
            const message = parseXmlTag(body, "Message");
            throw createS3Error(
                `S3 COPY ${sourceKey} -> ${destinationKey} failed with ${response.status}${code ? ` (${code})` : ""}${message ? `: ${message}` : ""}`,
                { code, status: response.status },
            );
        }
    }

    public async stat(key: string, options: { bucket: string; signal?: AbortSignal }): Promise<{ size: number } | null> {
        options.signal?.throwIfAborted();
        try {
            const stat = await s3Client.stat(normalizeKey(key), { bucket: options.bucket });
            return { size: stat.size };
        } catch (error) {
            if (isS3NotFoundError(error)) {
                return null;
            }
            throw error;
        }
    }

    public async exists(key: string, options: { bucket: string; signal?: AbortSignal }): Promise<boolean> {
        return (await this.stat(key, options)) !== null;
    }
}

export const s3 = new S3();
