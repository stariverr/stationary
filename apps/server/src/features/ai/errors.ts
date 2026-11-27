import { BlockedUrlError, UrlResolutionError } from "@/infra/url-fetch-guard";

export type QueueAiErrorKind = "NOT_FOUND" | "INVALID_PARAMETER";

export class QueueAiError extends Error {
    constructor(
        public readonly kind: QueueAiErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "QueueAiError";
    }
}

export type AiProviderErrorKind =
    | "AUTHENTICATION"
    | "INVALID_REQUEST"
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "TRANSIENT"
    | "TIMEOUT"
    | "UNSUPPORTED"
    | "UNKNOWN";

export class AiProviderError extends Error {
    constructor(
        public readonly kind: AiProviderErrorKind,
        message: string,
        public readonly status?: number,
        public readonly retryAfterMs?: number,
    ) {
        super(message);
        this.name = "AiProviderError";
    }
}

/**
 * Raised before calling a provider when its rate limit has no capacity. No request was sent,
 * so callers may retry after `retryAfterMs` without counting it as a failed attempt.
 */
export class AiThrottledError extends Error {
    constructor(
        public readonly providerId: string,
        public readonly retryAfterMs: number,
    ) {
        super(`Provider ${providerId} is at its rate limit; retry in ${Math.ceil(retryAfterMs / 1000)}s`);
        this.name = "AiThrottledError";
    }
}

export class AiConfigurationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AiConfigurationError";
    }
}

export interface AiErrorClassification {
    kind: AiProviderErrorKind | "CONFIGURATION" | "CANCELLED" | "THROTTLED";
    /** Provider-requested (Retry-After) or limiter-computed delay before the next attempt. */
    retryAfterMs?: number;
}

/** Stored kind of a failed AI request; NO_SOURCE: the media has no image to process. */
export type AiErrorKind = AiErrorClassification["kind"] | "NO_SOURCE";

/**
 * What a stored failure means for the user. "input" failures belong to the item itself (unreadable
 * or unsupported image, no image at all) and do not go away on retry; the others are about the
 * provider or its configuration and do once that is fixed. A provider's 400 or 422 is "unknown":
 * it answers a bad configuration with them as well as a bad input.
 */
export type AiFailureCategory = "input" | "auth" | "quota" | "unavailable" | "model" | "unknown";

const FAILURE_CATEGORY: Record<AiErrorKind, AiFailureCategory> = {
    UNSUPPORTED: "input",
    NO_SOURCE: "input",
    AUTHENTICATION: "auth",
    RATE_LIMITED: "quota",
    THROTTLED: "quota",
    TRANSIENT: "unavailable",
    TIMEOUT: "unavailable",
    NOT_FOUND: "model",
    CONFIGURATION: "model",
    INVALID_REQUEST: "unknown",
    CANCELLED: "unknown",
    UNKNOWN: "unknown",
};

export const INPUT_ERROR_KINDS = (Object.keys(FAILURE_CATEGORY) as AiErrorKind[]).filter((kind) => FAILURE_CATEGORY[kind] === "input");

export function getFailureCategory(kind: string | null): AiFailureCategory {
    return FAILURE_CATEGORY[kind as AiErrorKind] ?? "unknown";
}

/**
 * Whether a retry may get an AI failure of `kind` past. An "input" failure comes back on the same input, so a bulk retry
 * leaves it; a retry the user aims at chosen media runs them all.
 */
export function isRetryableAiFailure(kind: string | null, targeted: boolean): boolean {
    return targeted || getFailureCategory(kind) !== "input";
}

/** Parses a Retry-After header value (seconds or HTTP date) into milliseconds. */
export function parseRetryAfterHeader(value: string | null | undefined, now = Date.now()): number | undefined {
    if (!value) return undefined;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const timestamp = Date.parse(value);
    return Number.isNaN(timestamp) ? undefined : Math.max(0, timestamp - now);
}

/** Reads Retry-After from AI SDK call errors, which expose the raw response headers. */
function getSdkRetryAfterMs(error: unknown): number | undefined {
    if (!error || typeof error !== "object") return undefined;
    const headers = (error as { responseHeaders?: unknown }).responseHeaders;
    if (!headers || typeof headers !== "object") return undefined;
    const entry = Object.entries(headers as Record<string, unknown>).find(([name]) => name.toLowerCase() === "retry-after");
    return typeof entry?.[1] === "string" ? parseRetryAfterHeader(entry[1]) : undefined;
}

function getNumericStatus(error: unknown): number | undefined {
    if (!error || typeof error !== "object") return undefined;
    const candidate = error as { status?: unknown; statusCode?: unknown };
    const status = candidate.statusCode ?? candidate.status;
    return typeof status === "number" ? status : undefined;
}

/**
 * The error and what it wraps: `cause`, and `lastError` of the AI SDK's RetryError, which
 * rethrows the final attempt's error (an abort included) inside itself.
 */
function getErrorChain(error: unknown): unknown[] {
    const chain: unknown[] = [];
    for (let current = error; current !== undefined && current !== null && chain.length < 5;) {
        chain.push(current);
        if (!(current instanceof Error)) break;
        current = current.cause ?? (current as { lastError?: unknown }).lastError;
    }
    return chain;
}

/** Name, message and system error code (e.g. ECONNREFUSED) of the error and its causes. */
function getErrorText(error: unknown): string {
    return getErrorChain(error)
        .map((current) => {
            if (!(current instanceof Error)) return String(current);
            const code = (current as { code?: unknown }).code;
            return `${current.name} ${current.message} ${typeof code === "string" ? code : ""}`;
        })
        .join(" ")
        .toLowerCase();
}

/** Name of the first error in the chain that is a cancellation or timeout signal. */
function getAbortName(error: unknown): "AbortError" | "TimeoutError" | null {
    for (const current of getErrorChain(error)) {
        const name = current instanceof Error || current instanceof DOMException ? current.name : null;
        if (name === "AbortError" || name === "TimeoutError") return name;
    }
    return null;
}

export function getSafeAiErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message
        .replace(/([?&](?:api[_-]?key|key|token|access_token)=)[^&\s]+/gi, "$1[REDACTED]")
        .replace(/(["']?(?:api[_-]?key|authorization|token|secret)["']?\s*[:=]\s*["']?)[^"',\s}]+/gi, "$1[REDACTED]")
        .slice(0, 1000);
}

/**
 * Provider SDKs do not expose one shared error type. Keep the retry policy in one
 * place and use status/message signals from the SDKs that do not go through http.ts.
 */
export function classifyAiError(error: unknown): AiErrorClassification {
    if (error instanceof AiConfigurationError || error instanceof BlockedUrlError) {
        return { kind: "CONFIGURATION" };
    }

    if (error instanceof UrlResolutionError) {
        return { kind: "TRANSIENT" };
    }

    if (error instanceof AiThrottledError) {
        return { kind: "THROTTLED", retryAfterMs: error.retryAfterMs };
    }

    if (error instanceof AiProviderError) {
        return { kind: error.kind, retryAfterMs: error.retryAfterMs };
    }

    // Cancellation is decided by the error type, never by message text: a provider message that
    // merely mentions "cancel" is not a cancelled job.
    const abortName = getAbortName(error);
    if (abortName === "AbortError") return { kind: "CANCELLED" };
    if (abortName === "TimeoutError") return { kind: "TIMEOUT" };

    const text = getErrorText(error);

    const status = getNumericStatus(error);
    if (status === 401 || status === 403) return { kind: "AUTHENTICATION" };
    if (status === 404) return { kind: "NOT_FOUND" };
    if (status === 400 || status === 422) return { kind: "INVALID_REQUEST" };
    if (status === 408 || status === 429 || (status !== undefined && status >= 500)) {
        return { kind: status === 429 ? "RATE_LIMITED" : "TRANSIENT", retryAfterMs: getSdkRetryAfterMs(error) };
    }

    if (error && typeof error === "object" && (error as { isRetryable?: unknown }).isRetryable === true) {
        return { kind: "TRANSIENT" };
    }

    if (
        text.includes("timeout") ||
        text.includes("timed out") ||
        text.includes("econnreset") ||
        text.includes("econnrefused") ||
        text.includes("ehostunreach") ||
        text.includes("enetunreach") ||
        text.includes("eai_again") ||
        text.includes("etimedout") ||
        text.includes("fetch failed") ||
        text.includes("network") ||
        text.includes("temporarily unavailable") ||
        text.includes("service unavailable") ||
        text.includes("rate limit") ||
        text.includes("too many requests") ||
        text.includes("overloaded")
    ) {
        return { kind: text.includes("timeout") || text.includes("timed out") ? "TIMEOUT" : "TRANSIENT" };
    }

    return { kind: "UNKNOWN" };
}
