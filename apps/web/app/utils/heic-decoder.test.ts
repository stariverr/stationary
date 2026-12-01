import { describe, expect, test } from "bun:test";
import type { HeicDecodeRequest, HeicDecodeResponse } from "../workers/heic-decode.worker";
import { createHeicDecoder, HEIC_CACHE_MAX_ENTRIES, HEIC_WORKER_IDLE_MS, type HeicWorkerLike } from "./heic-decoder";

class FakeWorker implements HeicWorkerLike {
    messages: HeicDecodeRequest[] = [];
    terminated = false;
    private onMessage?: (event: MessageEvent<HeicDecodeResponse>) => void;
    private onError?: (event: ErrorEvent) => void;

    postMessage(message: HeicDecodeRequest) {
        this.messages.push(message);
    }

    addEventListener(type: "message" | "error", listener: any) {
        if (type === "message") this.onMessage = listener;
        else this.onError = listener;
    }

    terminate() {
        this.terminated = true;
    }

    resolve(id: number, blob = new Blob(["jpeg"])) {
        this.onMessage?.({ data: { id, blob } } as MessageEvent<HeicDecodeResponse>);
    }

    reject(id: number, error = "decode error") {
        this.onMessage?.({ data: { id, error } } as MessageEvent<HeicDecodeResponse>);
    }

    crash(message = "worker crashed") {
        this.onError?.({ message } as ErrorEvent);
    }
}

const createHarness = (opts: { maxEntries?: number; idleTimeoutMs?: number } = {}) => {
    const workers: FakeWorker[] = [];
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;

    const decoder = createHeicDecoder({
        maxEntries: opts.maxEntries,
        idleTimeoutMs: opts.idleTimeoutMs ?? 50,
        createWorker: () => {
            const w = new FakeWorker();
            workers.push(w);
            return w;
        },
        createObjectURL: () => {
            const url = `blob:heic-${++urlSeq}`;
            createdUrls.push(url);
            return url;
        },
        revokeObjectURL: (url) => {
            revokedUrls.push(url);
        },
    });

    const decodeAndResolve = async (url: string, signal?: AbortSignal) => {
        const promise = decoder.decode(url, signal);
        const activeWorker = workers.at(-1);
        const lastMsg = activeWorker?.messages.at(-1);
        if (lastMsg && lastMsg.type === "decode" && lastMsg.url === url) {
            activeWorker!.resolve(lastMsg.id);
        }
        return promise;
    };

    return { decoder, workers, createdUrls, revokedUrls, decodeAndResolve };
};

describe("heic-decoder LRU cache, refcounting, cancellation, and worker lifecycle", () => {
    test("uses default capacity 50 and idle timeout 60s", () => {
        expect(HEIC_CACHE_MAX_ENTRIES).toBe(50);
        expect(HEIC_WORKER_IDLE_MS).toBe(60_000);
    });

    test("evicts oldest unreferenced entries and calls revokeObjectURL when exceeding capacity", async () => {
        const { decoder, createdUrls, revokedUrls, decodeAndResolve } = createHarness({ maxEntries: 50 });

        for (let i = 1; i <= 100; i++) {
            const url = `https://cdn.test/${i}.heic`;
            await decodeAndResolve(url);
            decoder.release(url);
        }

        expect(decoder.cacheSize).toBe(50);
        expect(revokedUrls).toEqual(createdUrls.slice(0, 50));
        decoder.dispose();
    });

    test("updates LRU recency on cache hit so recently accessed entries survive eviction", async () => {
        const { decoder, revokedUrls, decodeAndResolve } = createHarness({ maxEntries: 2 });

        const blob1 = await decodeAndResolve("https://cdn.test/1.heic");
        decoder.release("https://cdn.test/1.heic");

        const blob2 = await decodeAndResolve("https://cdn.test/2.heic");
        decoder.release("https://cdn.test/2.heic");

        // Touch 1.heic so 2.heic becomes the least recently used.
        expect(await decoder.decode("https://cdn.test/1.heic")).toBe(blob1);
        decoder.release("https://cdn.test/1.heic");

        await decodeAndResolve("https://cdn.test/3.heic");
        decoder.release("https://cdn.test/3.heic");

        expect(decoder.cacheSize).toBe(2);
        expect(revokedUrls).toEqual([blob2]);
        decoder.dispose();
    });

    test("never evicts actively displayed entries and revokes once released", async () => {
        const { decoder, revokedUrls, decodeAndResolve } = createHarness({ maxEntries: 2 });

        const blob1 = await decodeAndResolve("https://cdn.test/1.heic");
        const blob2 = await decodeAndResolve("https://cdn.test/2.heic");
        const blob3 = await decodeAndResolve("https://cdn.test/3.heic");

        // All 3 are still held by mounted components, so none can be evicted yet.
        expect(decoder.cacheSize).toBe(3);
        expect(revokedUrls).toEqual([]);

        // Release #2 -> drops to 0 refs and is immediately evicted down to maxEntries (2).
        decoder.release("https://cdn.test/2.heic");
        expect(decoder.cacheSize).toBe(2);
        expect(revokedUrls).toEqual([blob2]);

        // Release #1 and #3 -> both remain within capacity 2, then #4 evicts #1.
        decoder.release("https://cdn.test/1.heic");
        decoder.release("https://cdn.test/3.heic");
        await decodeAndResolve("https://cdn.test/4.heic");
        expect(revokedUrls).toEqual([blob2, blob1]);
        expect(blob3).toBeTruthy();
        decoder.dispose();
    });

    test("cancels queued requests when AbortSignal fires before worker dispatch", async () => {
        const { decoder, workers } = createHarness();
        const c1 = new AbortController();
        const c2 = new AbortController();

        // First request enters the worker immediately; second stays queued.
        const p1 = decoder.decode("https://cdn.test/1.heic", c1.signal);
        const p2 = decoder.decode("https://cdn.test/2.heic", c2.signal);
        expect(decoder.queueSize).toBe(1);
        expect(workers[0]!.messages).toEqual([{ type: "decode", id: 0, url: "https://cdn.test/1.heic" }]);

        // Aborting #2 drops it from the queue without ever posting it to the worker.
        c2.abort();
        await expect(p2).rejects.toMatchObject({ name: "AbortError" });
        expect(decoder.queueSize).toBe(0);

        workers[0]!.resolve(0);
        await p1;
        expect(workers[0]!.messages).toEqual([{ type: "decode", id: 0, url: "https://cdn.test/1.heic" }]);
        decoder.dispose();
    });

    test("deduplicates concurrent requests and only cancels worker when all waiters abort", async () => {
        const { decoder, workers, createdUrls } = createHarness();
        const cA = new AbortController();
        const cB = new AbortController();

        const pA = decoder.decode("https://cdn.test/shared.heic", cA.signal);
        const pB = decoder.decode("https://cdn.test/shared.heic", cB.signal);
        expect(workers[0]!.messages).toHaveLength(1);

        // Caller A unmounts; caller B still needs the image so worker is not cancelled.
        cA.abort();
        await expect(pA).rejects.toMatchObject({ name: "AbortError" });
        expect(workers[0]!.messages).toHaveLength(1);

        workers[0]!.resolve(0);
        expect(await pB).toBe(createdUrls[0]!);

        // Now start a single request and abort its only waiter while running in worker.
        const cC = new AbortController();
        const pC = decoder.decode("https://cdn.test/cancel-running.heic", cC.signal);
        cC.abort();
        await expect(pC).rejects.toMatchObject({ name: "AbortError" });
        expect(workers[0]!.messages.at(-1)).toEqual({ type: "cancel", id: 1 });

        // Even if worker posts a late blob for cancelled id 1, no ObjectURL is created.
        workers[0]!.resolve(1);
        expect(createdUrls).toHaveLength(1);
        decoder.dispose();
    });

    test("terminates idle worker after timeout and recreates it on next decode", async () => {
        const { decoder, workers, decodeAndResolve } = createHarness({ idleTimeoutMs: 25 });

        await decodeAndResolve("https://cdn.test/1.heic");
        expect(decoder.hasWorker).toBe(true);
        expect(workers[0]!.terminated).toBe(false);

        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(decoder.hasWorker).toBe(false);
        expect(workers[0]!.terminated).toBe(true);

        await decodeAndResolve("https://cdn.test/2.heic");
        expect(workers).toHaveLength(2);
        expect(decoder.hasWorker).toBe(true);
        decoder.dispose();
    });
});
