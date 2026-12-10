import { describe, expect, test } from "bun:test";
import { SourceErrorKind, SyncStatus } from "@/db/schema";
import { classifySourceError, KindMismatchError, SourceTransferError } from "@/features/ingest/source-errors";
import { ProbeRejectedError } from "@/features/media/probe";
import { isRetryable, NO_SOURCE_ERROR, refreshSource } from "@/features/media/source-rows";
import { BlockedUrlError, UrlResolutionError } from "@/infra/url-fetch-guard";
import { DownloadStatusError } from "@/lib/utils/media";

describe("classifySourceError", () => {
    test("a URL the platform refuses is final", () => {
        for (const status of [400, 403, 404, 410]) {
            expect(classifySourceError(new DownloadStatusError(status, "https://a"))).toMatchObject({
                kind: SourceErrorKind.SOURCE_UNAVAILABLE,
                retryable: false,
            });
        }
    });

    test("other statuses and broken transfers are network errors, retried", () => {
        for (const status of [401, 408, 429, 500, 503]) {
            expect(classifySourceError(new DownloadStatusError(status, "https://a"))).toMatchObject({
                kind: SourceErrorKind.NETWORK,
                retryable: true,
            });
        }
        expect(classifySourceError(new SourceTransferError(new Error("socket hang up")))).toEqual({
            kind: SourceErrorKind.NETWORK,
            retryable: true,
            message: "socket hang up",
        });
    });

    test("a file the tools cannot read is final", () => {
        expect(classifySourceError(new ProbeRejectedError("not a media file"))).toMatchObject({
            kind: SourceErrorKind.UNREADABLE,
            retryable: false,
        });
    });

    test("a file that does not hold its declared kind is final", () => {
        expect(classifySourceError(new KindMismatchError("VIDEO", "AUDIO"))).toEqual({
            kind: SourceErrorKind.KIND_MISMATCH,
            retryable: false,
            message: "Declared as VIDEO, but the file holds AUDIO",
        });
    });

    test("a URL blocked by outbound policy is final, while DNS failure is retryable", () => {
        expect(classifySourceError(new BlockedUrlError("Host 10.0.0.1 is blocked"))).toEqual({
            kind: SourceErrorKind.SOURCE_UNAVAILABLE,
            retryable: false,
            message: "Host 10.0.0.1 is blocked",
        });
        expect(classifySourceError(new SourceTransferError(new UrlResolutionError("Host could not be resolved")))).toEqual({
            kind: SourceErrorKind.NETWORK,
            retryable: true,
            message: "Host could not be resolved",
        });
    });

    test("anything else is internal, retried", () => {
        expect(classifySourceError(new Error("deadlock detected"))).toEqual({
            kind: SourceErrorKind.INTERNAL,
            retryable: true,
            message: "deadlock detected",
        });
    });
});

describe("refreshSource", () => {
    const url = "https://cdn.test/a.jpg";
    const resigned = "https://cdn.test/a.jpg?sig=2";

    test("a new URL starts a source not yet downloaded over, voiding the old URL's error", () => {
        for (const status of [SyncStatus.PENDING, SyncStatus.IN_PROGRESS, SyncStatus.FAILED]) {
            expect(refreshSource({ status, source_urls: [url] }, [resigned])).toEqual({
                values: { source_urls: [resigned], status: SyncStatus.PENDING, ...NO_SOURCE_ERROR },
                pending: true,
            });
        }
    });

    test("new URLs only replace the URLs of a downloaded source", () => {
        expect(refreshSource({ status: SyncStatus.COMPLETED, source_urls: [url] }, [resigned])).toEqual({
            values: { source_urls: [resigned] },
            pending: false,
        });
    });

    test("a URL added as a fallback is new URLs too", () => {
        expect(refreshSource({ status: SyncStatus.FAILED, source_urls: [url] }, [url, resigned])).toMatchObject({ pending: true });
    });

    test("the same URL leaves a failed source failed and a waiting one waiting", () => {
        expect(refreshSource({ status: SyncStatus.FAILED, source_urls: [url] }, [url])).toEqual({ values: {}, pending: false });
        expect(refreshSource({ status: SyncStatus.COMPLETED, source_urls: [url] }, [url])).toEqual({ values: {}, pending: false });
        expect(refreshSource({ status: SyncStatus.PENDING, source_urls: [url] }, [url])).toEqual({ values: {}, pending: true });
        expect(refreshSource({ status: SyncStatus.IN_PROGRESS, source_urls: [url] }, [url])).toEqual({ values: {}, pending: true });
    });
});

describe("isRetryable", () => {
    const url = "https://cdn.test/a.jpg";
    const failed = (error_kind: SourceErrorKind) => ({ source_urls: [url], copy_file_id: null, status: SyncStatus.FAILED, error_kind });

    test("a bulk retry takes only network and internal failures", () => {
        expect(isRetryable(failed(SourceErrorKind.NETWORK), false)).toBe(true);
        expect(isRetryable(failed(SourceErrorKind.INTERNAL), false)).toBe(true);
        expect(isRetryable(failed(SourceErrorKind.SOURCE_UNAVAILABLE), false)).toBe(false);
    });

    test("a targeted retry also takes a source that was unavailable", () => {
        expect(isRetryable(failed(SourceErrorKind.SOURCE_UNAVAILABLE), true)).toBe(true);
        expect(isRetryable(failed(SourceErrorKind.UNREADABLE), true)).toBe(false);
        expect(isRetryable(failed(SourceErrorKind.KIND_MISMATCH), true)).toBe(false);
    });

    test("only a failed source with a URL or a file to copy is retried", () => {
        const pending = { source_urls: [url], copy_file_id: null, status: SyncStatus.PENDING, error_kind: SourceErrorKind.NETWORK };
        expect(isRetryable(pending, true)).toBe(false);
        const upload = { source_urls: null, copy_file_id: null, status: SyncStatus.FAILED, error_kind: SourceErrorKind.NETWORK };
        expect(isRetryable(upload, true)).toBe(false);
        expect(isRetryable({ ...upload, copy_file_id: crypto.randomUUID() }, true)).toBe(true);
    });
});
