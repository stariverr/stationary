import type { HeicDecodeRequest, HeicDecodeResponse } from "../workers/heic-decode.worker";

export const HEIC_CACHE_MAX_ENTRIES = 50;
export const HEIC_WORKER_IDLE_MS = 60_000;

/**
 * Check whether a given URL or MIME type indicates a HEIC/HEIF image
 */
export const isHeic = (url?: string | null, mime?: string | null): boolean => {
    if (mime && (mime.includes("heic") || mime.includes("heif"))) return true;
    if (!url) return false;
    const firstPart = url.split("?")[0] ?? "";
    const cleanUrl = firstPart.split("#")[0] ?? "";
    return /\.(heic|heif)$/i.test(cleanUrl);
};

/**
 * Check if the current browser natively supports HEIC rendering (Safari on macOS/iOS)
 */
export const supportsHeicNatively = (): boolean => {
    if (typeof window === "undefined") return false;
    const ua = navigator.userAgent;
    // Safari on macOS / iOS (excluding Chrome on Android/Desktop)
    return /^((?!chrome|android).)*safari/i.test(ua) || /iPad|iPhone|iPod/.test(ua);
};

export interface HeicWorkerLike {
    postMessage: (message: HeicDecodeRequest) => void;
    addEventListener: {
        (type: "message", listener: (event: MessageEvent<HeicDecodeResponse>) => void): void;
        (type: "error", listener: (event: ErrorEvent) => void): void;
    };
    terminate: () => void;
}

export interface HeicDecoderOptions {
    maxEntries?: number;
    idleTimeoutMs?: number;
    createWorker?: () => HeicWorkerLike;
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
}

interface CacheEntry {
    blobUrl: string;
    refs: number;
}

interface Waiter {
    resolve: (blobUrl: string) => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
}

interface InFlightDecode {
    url: string;
    waiters: Set<Waiter>;
    status: "queued" | "running";
    workerRequestId?: number;
}

const toAbortError = (signal?: AbortSignal) =>
    signal?.reason !== undefined ? signal.reason : new DOMException("HEIC decode aborted", "AbortError");

const defaultCreateWorker = (): HeicWorkerLike =>
    new Worker(new URL("../workers/heic-decode.worker.ts", import.meta.url), { type: "module" });

/**
 * Creates a HEIC decoder with a bounded, reference-counted LRU ObjectURL cache,
 * abortable queuing, and idle worker termination.
 */
export const createHeicDecoder = (options: HeicDecoderOptions = {}) => {
    const maxEntries = options.maxEntries ?? HEIC_CACHE_MAX_ENTRIES;
    const idleTimeoutMs = options.idleTimeoutMs ?? HEIC_WORKER_IDLE_MS;
    const createWorker = options.createWorker ?? defaultCreateWorker;
    const createObjectURL = options.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
    const revokeObjectURL = options.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));

    // Insertion order tracks recency: oldest (LRU) first, newest (MRU) last.
    const decodedCache = new Map<string, CacheEntry>();
    const inFlightByUrl = new Map<string, InFlightDecode>();
    const queue: InFlightDecode[] = [];
    // Null value marks a running worker request whose waiters all aborted before the worker replied.
    const pendingWorkerRequests = new Map<number, InFlightDecode | null>();

    let worker: HeicWorkerLike | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let nextRequestId = 0;

    const clearIdleTimer = () => {
        if (idleTimer !== null) {
            clearTimeout(idleTimer);
            idleTimer = null;
        }
    };

    const terminateWorker = () => {
        clearIdleTimer();
        if (!worker) return;
        worker.terminate();
        worker = null;
    };

    const scheduleIdleTermination = () => {
        clearIdleTimer();
        if (!worker || queue.length > 0 || pendingWorkerRequests.size > 0) return;
        idleTimer = setTimeout(() => {
            idleTimer = null;
            if (queue.length === 0 && pendingWorkerRequests.size === 0) {
                terminateWorker();
            }
        }, idleTimeoutMs);
    };

    const evictUnused = () => {
        if (decodedCache.size <= maxEntries) return;
        for (const [key, entry] of decodedCache) {
            if (decodedCache.size <= maxEntries) break;
            if (entry.refs > 0) continue;
            decodedCache.delete(key);
            revokeObjectURL(entry.blobUrl);
        }
    };

    const acquireFromCache = (url: string): string | null => {
        const entry = decodedCache.get(url);
        if (!entry) return null;
        decodedCache.delete(url);
        decodedCache.set(url, entry);
        entry.refs += 1;
        return entry.blobUrl;
    };

    const release = (url: string) => {
        const entry = decodedCache.get(url);
        if (!entry) return;
        entry.refs = Math.max(0, entry.refs - 1);
        evictUnused();
    };

    const getWorker = (): HeicWorkerLike => {
        clearIdleTimer();
        if (worker) return worker;
        const w = createWorker();
        w.addEventListener("message", (event: MessageEvent<HeicDecodeResponse>) => {
            const response = event.data;
            const entry = pendingWorkerRequests.get(response.id);
            pendingWorkerRequests.delete(response.id);

            if (entry) {
                inFlightByUrl.delete(entry.url);
                if ("blob" in response) {
                    if (entry.waiters.size > 0) {
                        const blobUrl = createObjectURL(response.blob);
                        decodedCache.set(entry.url, { blobUrl, refs: entry.waiters.size });
                        evictUnused();
                        for (const waiter of entry.waiters) {
                            waiter.cleanup();
                            waiter.resolve(blobUrl);
                        }
                        entry.waiters.clear();
                    }
                } else {
                    const error = new Error(response.error);
                    for (const waiter of entry.waiters) {
                        waiter.cleanup();
                        waiter.reject(error);
                    }
                    entry.waiters.clear();
                }
            }

            pumpQueue();
        });
        // The worker failed to load or crashed: fail what it held and start a fresh one on the next decode.
        w.addEventListener("error", (event: ErrorEvent) => {
            const error = new Error(event.message || "HEIC decode worker failed");
            const affected = new Set<InFlightDecode>();
            for (const entry of pendingWorkerRequests.values()) {
                if (entry) affected.add(entry);
            }
            for (const entry of queue) affected.add(entry);
            pendingWorkerRequests.clear();
            queue.length = 0;
            for (const entry of affected) {
                inFlightByUrl.delete(entry.url);
                for (const waiter of entry.waiters) {
                    waiter.cleanup();
                    waiter.reject(error);
                }
                entry.waiters.clear();
            }
            terminateWorker();
        });
        worker = w;
        return w;
    };

    const pumpQueue = () => {
        if (pendingWorkerRequests.size > 0) return;
        const next = queue.shift();
        if (!next) {
            scheduleIdleTermination();
            return;
        }
        next.status = "running";
        const id = nextRequestId++;
        next.workerRequestId = id;
        pendingWorkerRequests.set(id, next);
        getWorker().postMessage({ type: "decode", id, url: next.url } satisfies HeicDecodeRequest);
    };

    const decode = (url: string, signal?: AbortSignal): Promise<string> => {
        if (!url) return Promise.reject(new Error("Empty URL passed to decodeHeicToBlobUrl"));
        if (signal?.aborted) return Promise.reject(toAbortError(signal));

        const cached = acquireFromCache(url);
        if (cached) return Promise.resolve(cached);

        let entry = inFlightByUrl.get(url);
        if (!entry) {
            entry = { url, waiters: new Set(), status: "queued" };
            inFlightByUrl.set(url, entry);
            queue.push(entry);
        }

        return new Promise<string>((resolve, reject) => {
            const onAbort = () => {
                if (!entry.waiters.has(waiter)) return;
                entry.waiters.delete(waiter);
                waiter.cleanup();
                reject(toAbortError(signal));

                if (entry.waiters.size === 0) {
                    inFlightByUrl.delete(url);
                    if (entry.status === "queued") {
                        const index = queue.indexOf(entry);
                        if (index !== -1) queue.splice(index, 1);
                        scheduleIdleTermination();
                    } else if (entry.workerRequestId !== undefined && pendingWorkerRequests.has(entry.workerRequestId)) {
                        pendingWorkerRequests.set(entry.workerRequestId, null);
                        worker?.postMessage({ type: "cancel", id: entry.workerRequestId } satisfies HeicDecodeRequest);
                    }
                }
            };

            const waiter: Waiter = {
                resolve,
                reject,
                cleanup: () => signal?.removeEventListener("abort", onAbort),
            };

            entry.waiters.add(waiter);
            signal?.addEventListener("abort", onAbort, { once: true });
            pumpQueue();
        });
    };

    return {
        decode,
        release,
        dispose: terminateWorker,
        get cacheSize() {
            return decodedCache.size;
        },
        get queueSize() {
            return queue.length;
        },
        get hasWorker() {
            return worker !== null;
        },
    };
};

const defaultDecoder = createHeicDecoder();

/**
 * Decode a HEIC image URL to a local JPEG Blob URL, off the main thread.
 * Retains a reference in the bounded LRU cache until `releaseHeicBlobUrl(url)` is called.
 */
export const decodeHeicToBlobUrl = (url: string, signal?: AbortSignal): Promise<string> => defaultDecoder.decode(url, signal);

/**
 * Release a caller's reference to a cached HEIC Blob URL so it becomes eligible for LRU eviction.
 */
export const releaseHeicBlobUrl = (url: string): void => defaultDecoder.release(url);
