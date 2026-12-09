import { fileTypeStream } from "file-type";
import ky from "ky";
import { s3 } from "@/global/s3";
import { guardedRedirectFetch } from "@/infra/url-fetch-guard";
import { getExtensionByMimeType, getMimeTypeByExt, isGenericMimeType, normalizeMimeType } from "@/lib/utils/file";
import { v7 as createUuidV7 } from "uuid";

const uuidv7 = { generate: createUuidV7 };

function createRequestSignal(
    parentSignal: AbortSignal | undefined,
    timeoutMs: number | false,
): { signal: AbortSignal | undefined; cleanup: () => void } {
    if (timeoutMs === false) {
        return { signal: parentSignal, cleanup: () => {} };
    }

    const controller = new AbortController();
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    parentSignal?.addEventListener("abort", abortFromParent, { once: true });
    if (parentSignal?.aborted) abortFromParent();

    const timeoutId = setTimeout(() => {
        controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, "TimeoutError"));
    }, timeoutMs);

    return {
        signal: controller.signal,
        cleanup: () => {
            clearTimeout(timeoutId);
            parentSignal?.removeEventListener("abort", abortFromParent);
        },
    };
}

/**
 * Resolves appropriate Referer and User-Agent headers to bypass anti-hotlinking.
 */
function getRefererHeaders(url: string): Record<string, string> {
    const headers: Record<string, string> = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    };
    if (url.includes("zjcdn.com") || url.includes("douyin.com")) {
        headers["Referer"] = "https://www.douyin.com/";
    } else if (url.includes("tiktok.com")) {
        headers["Referer"] = "https://www.tiktok.com/";
    } else if (url.includes("xhslink.com") || url.includes("xiaohongshu.com")) {
        headers["Referer"] = "https://www.xiaohongshu.com/";
    }
    return headers;
}

/**
 * Creates a resumable standard Web ReadableStream that automatically resumes
 * using Range requests if the stream connection drops mid-consumption.
 */
function createResumableStream(
    url: string,
    initialRes: Response,
    requestHeaders: Record<string, string>,
    timeout: number | false,
    signal?: AbortSignal,
): ReadableStream<Uint8Array> {
    let offset = 0;
    let reader: any = initialRes.body!.getReader();
    let attempt = 0;
    const maxRetries = 3;
    const readTimeoutMs = 30_000; // 30 seconds idle read timeout
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;

    const abortStream = () => {
        const activeReader = reader;
        reader = null;
        if (activeReader) void activeReader.cancel(signal?.reason).catch(() => {});
        if (streamController) {
            try {
                streamController.error(signal?.reason ?? new DOMException("The operation was aborted", "AbortError"));
            } catch {}
        }
    };

    const removeAbortListener = () => signal?.removeEventListener("abort", abortStream);

    return new ReadableStream<Uint8Array>({
        start(controller) {
            streamController = controller;
            signal?.addEventListener("abort", abortStream, { once: true });
            if (signal?.aborted) abortStream();
        },
        async pull(controller) {
            if (signal?.aborted) return;

            while (true) {
                if (!reader) {
                    try {
                        attempt++;
                        if (attempt > maxRetries) {
                            throw new Error(`Max retries reached during stream download resume`);
                        }

                        console.warn(
                            `[ResumableStream] Connection lost at offset ${offset}. Retrying attempt ${attempt}/${maxRetries} for ${url}...`,
                        );

                        const retryHeaders = {
                            ...requestHeaders,
                            Range: `bytes=${offset}-`,
                        };

                        const requestControl = createRequestSignal(signal, timeout);
                        let res: Response;
                        try {
                            res = await ky(url, {
                                headers: retryHeaders,
                                timeout: false,
                                signal: requestControl.signal,
                                throwHttpErrors: false,
                                fetch: guardedRedirectFetch as typeof fetch,
                            });
                        } finally {
                            requestControl.cleanup();
                        }

                        if (res.status !== 206) {
                            throw new Error(`Server did not return 206 Partial Content (Status: ${res.status})`);
                        }

                        if (!res.body) {
                            throw new Error(`Retry response body is empty`);
                        }

                        reader = res.body.getReader();
                    } catch (err: any) {
                        if (signal?.aborted) return;
                        console.error(`[ResumableStream] Failed to resume stream at attempt ${attempt}:`, err);
                        controller.error(err);
                        removeAbortListener();
                        return;
                    }
                }

                try {
                    const activeReader = reader;
                    if (!activeReader) {
                        throw new Error("Reader is null unexpectedly");
                    }

                    // Race activeReader.read() against a 30s idle timeout
                    let timeoutId: any;
                    const timeoutPromise = new Promise<never>((_, reject) => {
                        timeoutId = setTimeout(() => {
                            reject(new Error(`Read timeout: No data received for ${readTimeoutMs / 1000}s`));
                        }, readTimeoutMs);
                    });

                    const readPromise = activeReader.read();
                    let readResult;
                    try {
                        readResult = await Promise.race([readPromise, timeoutPromise]);
                    } finally {
                        clearTimeout(timeoutId);
                    }

                    if (signal?.aborted) return;
                    const { done, value } = readResult;

                    if (done) {
                        removeAbortListener();
                        controller.close();
                        return;
                    }
                    offset += value.length;
                    attempt = 0; // Reset retry counter on successful read
                    controller.enqueue(value);
                    return;
                } catch (err: any) {
                    if (signal?.aborted) return;
                    console.warn(`[ResumableStream] Stream read interrupted/timeout at offset ${offset}:`, err.message || err);

                    if (reader) {
                        try {
                            reader.cancel().catch(() => {});
                        } catch {}
                    }
                    reader = null;
                    // Exponential backoff
                    await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
                }
            }
        },
        cancel(reason) {
            removeAbortListener();
            const activeReader = reader;
            reader = null;
            if (activeReader) {
                activeReader.cancel(reason).catch(() => {});
            }
        },
    });
}

/** A source server answered a download with an error status. */
export class DownloadStatusError extends Error {
    constructor(
        readonly status: number,
        url: string,
    ) {
        super(`Failed to download media from ${url}: ${status}`);
        this.name = "DownloadStatusError";
    }

    /** The URL itself is at fault: malformed or gone. Other refusals, such as a CDN's 403, may pass on a later attempt. */
    get rejected(): boolean {
        return [400, 404, 410].includes(this.status);
    }
}

/**
 * Byte length of the body `fetch` hands back, or undefined when it is unknown.
 * `fetch` decodes any Content-Encoding (gzip, br, ...) while Content-Length keeps the encoded size,
 * so the header only describes the body when the response is not encoded.
 */
export function getBodyLength(response: Response): number | undefined {
    const encoding = response.headers.get("Content-Encoding");
    if (encoding && encoding.toLowerCase() !== "identity") return undefined;
    const header = response.headers.get("Content-Length");
    return header ? parseInt(header) : undefined;
}

/**
 * Downloads media and returns the Response for streaming.
 */
export async function downloadStream(
    url: string,
    options: {
        timeout?: number | false;
        headers?: Record<string, string>;
        signal?: AbortSignal;
    } = {},
): Promise<Response | null> {
    try {
        options.signal?.throwIfAborted();
        const targetUrl = url.startsWith("//") ? `https:${url}` : url;
        const refererHeaders = getRefererHeaders(targetUrl);
        const requestHeaders = {
            ...refererHeaders,
            ...options.headers,
        };

        // Default to 30s handshake timeout if not specified
        const handshakeTimeout = options.timeout !== undefined ? options.timeout : 30_000;

        const requestControl = createRequestSignal(options.signal, handshakeTimeout);
        let initialRes: Response;
        try {
            initialRes = await ky(targetUrl, {
                headers: requestHeaders,
                timeout: false,
                signal: requestControl.signal,
                throwHttpErrors: false,
                fetch: guardedRedirectFetch as typeof fetch,
                retry: {
                    limit: 3,
                    methods: ["get"],
                    statusCodes: [408, 413, 429, 500, 502, 503, 504],
                },
            });
        } finally {
            requestControl.cleanup();
        }

        if (!initialRes.ok) {
            throw new DownloadStatusError(initialRes.status, url);
        }

        if (!initialRes.body) {
            throw new Error(`Response body is empty`);
        }

        // 2. Wrap body in custom resumable stream
        const resumableStream = createResumableStream(targetUrl, initialRes, requestHeaders, handshakeTimeout, options.signal);

        // 3. Return a standard Web Response containing our custom stream
        return new Response(resumableStream, {
            status: initialRes.status,
            statusText: initialRes.statusText,
            headers: initialRes.headers,
        });
    } catch (error) {
        console.error(`Error downloading media stream from ${url}:`, error);
        throw error;
    }
}

/**
 * Downloads media from a URL with retry logic.
 */
export async function downloadMedia(
    url: string,
    options: {
        timeout?: number;
        retry?: number;
        headers?: Record<string, string>;
    } = {},
): Promise<{ buffer: Buffer; contentType: string } | null> {
    const { timeout = 240_000, retry = 3, headers = {} } = options;

    try {
        const targetUrl = url.startsWith("//") ? `https:${url}` : url;
        const refererHeaders = getRefererHeaders(targetUrl);
        const response = await ky(targetUrl, {
            method: "GET",
            retry: {
                limit: retry,
                retryOnTimeout: true,
            },
            timeout: timeout,
            throwHttpErrors: false,
            fetch: guardedRedirectFetch as typeof fetch,
            headers: {
                ...refererHeaders,
                ...headers,
            },
        });

        if (!response.ok) {
            console.error(`Failed to download media from ${url}: ${response.status}`);
            return null;
        }

        const contentType = response.headers.get("content-type") || "application/octet-stream";
        const arrayBuffer = await response.arrayBuffer();

        return {
            buffer: Buffer.from(arrayBuffer),
            contentType,
        };
    } catch (error) {
        console.error(`Error downloading media from ${url}:`, error);
        return null;
    }
}

/**
 * Obfuscates an ID using a simple random string for Cloudflare Workers.
 */
export function obfuscateId(id: number | string): string {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

/**
 * Gets a file extension from a mime type.
 */
export function getExtensionFromContentType(contentType: string | null, url?: string): string {
    return getExtensionByMimeType(contentType) || getExtensionFromUrl(url) || "bin";
}

function getExtensionFromUrl(url?: string): string | null {
    if (!url) return null;
    try {
        const urlObj = new URL(url.startsWith("//") ? `https:${url}` : url);
        const pathname = urlObj.pathname;
        const lastDot = pathname.lastIndexOf(".");
        if (lastDot !== -1) {
            const ext = pathname.slice(lastDot + 1).toLowerCase();
            if (/^[a-z0-9]{2,5}$/.test(ext)) {
                return ext;
            }
        }
    } catch {}
    return null;
}

/**
 * Resolves the MIME type and extension for a downloaded HTTP response. When the response header
 * omits Content-Type or uses a generic binary type (e.g. `application/octet-stream`), uses
 * `fileTypeStream` to sniff the stream's leading bytes before falling back to the URL extension.
 */
export async function resolveResponseFileType(
    response: Response,
    sourceUrl?: string,
    streamOverride?: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
): Promise<{ mimeType: string; extension: string; body: ReadableStream<Uint8Array> }> {
    const stream = streamOverride ?? response.body!;
    const headerMime = normalizeMimeType(response.headers.get("Content-Type"));
    if (!isGenericMimeType(headerMime)) {
        return {
            mimeType: headerMime,
            extension: getExtensionFromContentType(headerMime, sourceUrl),
            body: stream,
        };
    }

    const detectedStream = await fileTypeStream(stream, { signal });
    const body = detectedStream as ReadableStream<Uint8Array>;
    if (detectedStream.fileType) {
        const mimeType = normalizeMimeType(detectedStream.fileType.mime);
        return {
            mimeType,
            extension: getExtensionByMimeType(mimeType) ?? detectedStream.fileType.ext,
            body,
        };
    }

    const urlExt = getExtensionFromUrl(sourceUrl);
    if (urlExt) {
        return {
            mimeType: getMimeTypeByExt(urlExt),
            extension: urlExt,
            body,
        };
    }

    return {
        mimeType: "application/octet-stream",
        extension: "bin",
        body,
    };
}

/**
 * Uploads media to S3 using Web API streams.
 */
export async function uploadToS3(
    path: string,
    data: ReadableStream | Uint8Array | Blob,
    contentType: string,
    bucket: string,
    contentLength?: number,
    signal?: AbortSignal,
): Promise<boolean> {
    try {
        signal?.throwIfAborted();
        await s3.write(path, data, {
            bucket,
            type: contentType,
            contentLength,
            signal,
        });
        return true;
    } catch (error) {
        console.error(`Failed to upload to S3 at ${path}:`, error);
        throw error;
    }
}

/**
 * Moves an object in S3 to a trash path.
 */
export async function moveToTrash(sourcePath: string, platform: string, postId: string, bucket: string): Promise<string | null> {
    try {
        const ext = sourcePath.split(".").pop() || "bin";
        const filename = `${uuidv7.generate()}.${ext}`;
        const trashPath = `trash/${platform.toLowerCase()}/${postId}/${filename}`;

        console.log(`Moving ${sourcePath} to ${trashPath}...`);

        await s3.copy(sourcePath, trashPath, {
            bucket,
        });

        await s3.delete(sourcePath, {
            bucket,
        });

        return trashPath;
    } catch (error) {
        console.error(`Failed to move ${sourcePath} to trash:`, error);
        return null;
    }
}
