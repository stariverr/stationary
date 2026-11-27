import { BlockList, isIP } from "node:net";
import * as dns from "node:dns/promises";
import { env } from "@/global/env";

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Non-public IPv4/IPv6 ranges blocked by default for user-controlled URLs (media imports and custom
 * AI provider endpoints). Internal service clients (S3, PostgreSQL, Redis) do not go through here.
 */
export const DEFAULT_BLOCKED_CIDRS: readonly string[] = [
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.168.0.0/16",
    "224.0.0.0/4",
    "240.0.0.0/4",
    "::/96",
    "64:ff9b::/96",
    "64:ff9b:1::/48",
    "100::/64",
    "fc00::/7",
    "fe80::/10",
    "ff00::/8",
];

/** Extracts the embedded IPv4 address from any IPv4-mapped IPv6 form (`::ffff:127.0.0.1`, `::ffff:7f00:1`, uncompressed). */
function extractMappedIpv4(address: string): string | null {
    if (isIP(address) !== 6) return null;
    const [head = "", tail] = address.toLowerCase().split("::");
    if (address.toLowerCase().split("::").length > 2) return null;

    const parseParts = (section: string): number[] | null => {
        if (!section) return [];
        const parts = section.split(":");
        const last = parts[parts.length - 1] ?? "";
        if (last.includes(".")) {
            if (isIP(last) !== 4) return null;
            const octets = last.split(".").map(Number);
            const prefix = parts.slice(0, -1).map((h) => Number.parseInt(h, 16));
            if (prefix.some(Number.isNaN)) return null;
            return [...prefix, (octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
        }
        const hextets = parts.map((h) => Number.parseInt(h, 16));
        return hextets.some(Number.isNaN) ? null : hextets;
    };

    const headGroups = parseParts(head);
    const tailGroups = tail !== undefined ? parseParts(tail) : [];
    if (!headGroups || !tailGroups) return null;

    const missing = tail !== undefined ? 8 - (headGroups.length + tailGroups.length) : 0;
    if (missing < 0 || (tail === undefined && headGroups.length !== 8)) return null;

    const groups = [...headGroups, ...Array<number>(missing).fill(0), ...tailGroups];
    if (groups.length !== 8) return null;
    if (groups[0] !== 0 || groups[1] !== 0 || groups[2] !== 0 || groups[3] !== 0 || groups[4] !== 0 || groups[5] !== 0xffff) {
        return null;
    }

    const hi = groups[6]!;
    const lo = groups[7]!;
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isAddressBlocked(address: string, allowedList: BlockList): boolean {
    const family = isIP(address) === 4 ? "ipv4" : "ipv6";
    if (allowedList.check(address, family)) return false;

    const mappedIpv4 = extractMappedIpv4(address);
    if (mappedIpv4) {
        if (allowedList.check(mappedIpv4, "ipv4")) return false;
        return DEFAULT_BLOCKED_LIST.check(mappedIpv4, "ipv4");
    }

    return DEFAULT_BLOCKED_LIST.check(address, family);
}

function createBlockList(cidrs: readonly string[]): BlockList {
    const blockList = new BlockList();
    for (const cidr of cidrs) {
        const [address = "", prefix = ""] = cidr.split("/");
        blockList.addSubnet(address, Number(prefix), isIP(address) === 4 ? "ipv4" : "ipv6");
    }
    return blockList;
}

const DEFAULT_BLOCKED_LIST = createBlockList(DEFAULT_BLOCKED_CIDRS);
let cachedAllowedCidrs: readonly string[] = env.ALLOWED_PRIVATE_CIDRS;
let cachedAllowedList = createBlockList(cachedAllowedCidrs);

function getAllowedList(allowedCidrs: readonly string[]): BlockList {
    // Production never replaces env.ALLOWED_PRIVATE_CIDRS, so this avoids rebuilding BlockList per request.
    if (allowedCidrs === cachedAllowedCidrs) return cachedAllowedList;
    const list = createBlockList(allowedCidrs);
    if (allowedCidrs === env.ALLOWED_PRIVATE_CIDRS) {
        cachedAllowedCidrs = allowedCidrs;
        cachedAllowedList = list;
    }
    return list;
}

/** Raised when a user-supplied URL, scheme, resolved address, or redirect violates outbound URL fetch policy. */
export class BlockedUrlError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BlockedUrlError";
    }
}

/** Raised when DNS resolution fails before an outbound URL request is attempted. */
export class UrlResolutionError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "UrlResolutionError";
    }
}

/**
 * Throws `BlockedUrlError` unless `url` is an http(s) URL whose host resolves to allowed
 * addresses. Throws `UrlResolutionError` if the host cannot be resolved.
 */
export async function assertAllowedEndpoint(url: string, allowedCidrs: readonly string[] = env.ALLOWED_PRIVATE_CIDRS): Promise<void> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new BlockedUrlError("URL is invalid.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new BlockedUrlError("URL must use http or https.");
    }

    const host = parsed.hostname.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
    let addresses: string[];
    if (isIP(host)) {
        addresses = [host];
    } else {
        try {
            addresses = (await dns.lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
        } catch (error) {
            throw new UrlResolutionError(`Host ${host} could not be resolved.`, { cause: error });
        }
        if (addresses.length === 0) {
            throw new UrlResolutionError(`Host ${host} could not be resolved.`);
        }
    }

    const allowedList = getAllowedList(allowedCidrs);
    const blocked = addresses.find((address) => isAddressBlocked(address, allowedList));
    if (blocked) {
        throw new BlockedUrlError(`Host ${host} resolves to ${blocked}, which is blocked by outbound URL policy.`);
    }
}

/** `fetch` for AI provider requests: checks the destination and refuses redirects. */
export async function guardedFetch(input: Request | string | URL, init?: RequestInit): Promise<Response> {
    const url = input instanceof Request ? input.url : String(input);
    await assertAllowedEndpoint(url);
    return globalThis.fetch(input, { ...init, redirect: "error" });
}

function buildHopInit(input: Request | string | URL, init: RequestInit | undefined, stripCredentials: boolean): RequestInit {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (stripCredentials) {
        headers.delete("authorization");
        headers.delete("cookie");
    }

    if (input instanceof Request) {
        return {
            method: init?.method ?? input.method,
            headers,
            signal: init?.signal ?? input.signal,
            redirect: "manual",
        };
    }

    return {
        ...init,
        headers,
        redirect: "manual",
    };
}

/**
 * `fetch` for media downloads: validates the initial URL and manually follows up to 5 redirects,
 * re-checking every redirect target before connecting.
 */
export async function guardedRedirectFetch(input: Request | string | URL, init?: RequestInit): Promise<Response> {
    let currentUrl = input instanceof Request ? input.url : String(input);
    const initialOrigin = (() => {
        try {
            return new URL(currentUrl).origin;
        } catch {
            return null;
        }
    })();

    for (let hop = 0; ; hop++) {
        await assertAllowedEndpoint(currentUrl);
        const crossOrigin = initialOrigin !== null && new URL(currentUrl).origin !== initialOrigin;
        const hopInit =
            hop === 0 && input instanceof Request ? { ...init, redirect: "manual" as const } : buildHopInit(input, init, crossOrigin);
        const response =
            hop === 0 && input instanceof Request ? await globalThis.fetch(input, hopInit) : await globalThis.fetch(currentUrl, hopInit);

        if (!REDIRECT_STATUSES.has(response.status)) {
            return response;
        }

        const location = response.headers.get("location");
        void response.body?.cancel().catch(() => {});
        if (!location) {
            throw new BlockedUrlError("Redirect response is missing a Location header.");
        }
        if (hop >= MAX_REDIRECTS) {
            throw new BlockedUrlError(`Too many redirects (max ${MAX_REDIRECTS}).`);
        }

        try {
            currentUrl = new URL(location, currentUrl).toString();
        } catch {
            throw new BlockedUrlError("Redirect location is invalid.");
        }
    }
}
