import { isIP } from "node:net";
import * as v from "valibot";

function isCidr(value: string): boolean {
    const [address = "", prefix = "", ...rest] = value.split("/");
    const family = isIP(address);
    return rest.length === 0 && family !== 0 && /^\d+$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/** An optional value where an empty string, which Docker Compose passes for an unset `${VAR:-}`, counts as unset. */
const optionalNonEmpty = v.pipe(
    v.optional(v.string()),
    v.transform((value) => value || undefined),
);

const envSchema = v.object({
    SERVER_ENV: v.optional(v.picklist(["development", "production", "test"]), "development"),
    /** Controls whether the HTTP server process also runs the background queue worker (`all`) or HTTP only (`api`). */
    SERVER_ROLE: v.optional(v.picklist(["all", "api"]), "all"),
    /** Port the HTTP server listens on */
    PORT: v.pipe(
        v.optional(v.string(), "9400"),
        v.transform((v) => parseInt(v, 10)),
    ),

    /** PostgreSQL URL */
    DB_URL: v.string(),

    /** DB Connection Pool Max Connections */
    DB_POOL_MAX: v.pipe(
        v.optional(v.string(), "10"),
        v.transform((v) => parseInt(v, 10)),
    ),

    /** DB Connection Pool Idle Timeout (ms) */
    DB_IDLE_TIMEOUT_MS: v.pipe(
        v.optional(v.string(), "15000"),
        v.transform((v) => parseInt(v, 10)),
    ),

    /** Longest a single statement may run (ms); 0 leaves it to the server, for a one-off script that needs longer. */
    DB_STATEMENT_TIMEOUT_MS: v.pipe(
        v.optional(v.string(), "120000"),
        v.transform((v) => parseInt(v, 10)),
    ),

    /** Redis URL */
    REDIS_URL: v.optional(v.string(), "redis://localhost:6379"),

    /** OAuth app credentials; a social provider is offered only when both of its values are set. */
    GITHUB_CLIENT_ID: optionalNonEmpty,
    GITHUB_CLIENT_SECRET: optionalNonEmpty,
    GOOGLE_CLIENT_ID: optionalNonEmpty,
    GOOGLE_CLIENT_SECRET: optionalNonEmpty,
    /** Resend API Key */
    RESEND_API_KEY: v.string(),
    RESEND_EMAIL_SENDER: v.string(),
    /** The app's one secret: signs better-auth sessions and cookies, media and draft-file URLs, and keys the email rate-limit hashes. */
    AUTH_SECRET: v.pipe(v.string(), v.nonEmpty("AUTH_SECRET is required")),
    /** 32-byte base64 key that encrypts stored credentials such as AI provider API keys (`openssl rand -base64 32`). */
    SECRETS_ENCRYPTION_KEY: v.pipe(
        v.string(),
        v.check((value) => Buffer.from(value, "base64").length === 32, "SECRETS_ENCRYPTION_KEY must be 32 bytes encoded as base64"),
    ),

    /** Cloudflare Turnstile secret key; sign-up, sign-in and password reset skip the captcha while it is unset. */
    TURNSTILE_SECRET_KEY: optionalNonEmpty,
    /** "false" runs without the captcha; otherwise production refuses to start without TURNSTILE_SECRET_KEY. */
    TURNSTILE_ENABLED: v.pipe(
        v.optional(v.picklist(["true", "false"]), "true"),
        v.transform((value) => value === "true"),
    ),

    BETTER_AUTH_URL: v.optional(v.string()),
    /**
     * One request header that the edge proxy overwrites with the real client IP, e.g. cf-connecting-ip behind
     * Cloudflare. Clients can send any header, so name only one the proxy always replaces. Unset, no header
     * is trusted and the per-IP auth rate limits are off.
     */
    CLIENT_IP_HEADER: optionalNonEmpty,

    TRUSTED_ORIGINS: v.pipe(
        v.optional(v.string(), "http://localhost:4000,http://localhost:9400"),
        v.transform((v) =>
            v
                ? v
                      .split(",")
                      .map((s) => s.trim().replace(/\/+$/, ""))
                      .filter(Boolean)
                : ["http://localhost:4000", "http://localhost:9400"],
        ),
    ),

    /** TikHub API Base URL */
    TIKHUB_API_BASE_URL: v.optional(v.string()),
    /** TikHub API Key */
    TIKHUB_API_KEY: v.optional(v.string()),

    S3_ENDPOINT: v.string(),
    S3_ACCESS_KEY_ID: v.string(),
    S3_SECRET_ACCESS_KEY: v.string(),
    S3_REGION: v.string(),
    S3_BUCKET: v.pipe(v.string(), v.nonEmpty("S3_BUCKET is required")),

    CDN_BASE_URL: v.string(),
    STORAGE_IS_PUBLIC: v.pipe(
        v.optional(v.string(), "false"),
        v.transform((v) => v === "true"),
    ),

    POST_UPDATE_THRESHOLD_HOURS: v.pipe(
        v.optional(v.string(), "24"),
        v.transform((v) => parseInt(v, 10)),
    ),

    /**
     * Comma-separated IPv4/IPv6 CIDR blocks allowed in addition to public destinations when the server
     * fetches user-provided URLs (media imports and custom AI provider base URLs). Private, loopback,
     * link-local, CGNAT, and cloud metadata addresses are blocked by default; set this when a local
     * service (e.g. Ollama or a LAN NAS) must be reached, such as "192.168.0.0/16,fc00::/7".
     */
    ALLOWED_PRIVATE_CIDRS: v.pipe(
        v.optional(v.string(), ""),
        v.transform((value) =>
            value
                .split(",")
                .map((cidr) => cidr.trim())
                .filter(Boolean),
        ),
        v.check(
            (cidrs) => cidrs.every(isCidr),
            "ALLOWED_PRIVATE_CIDRS must be comma-separated IPv4 or IPv6 CIDR blocks, e.g. 192.168.0.0/16,fc00::/7",
        ),
    ),
});

export const env = v.parse(envSchema, process.env);

if (env.SERVER_ENV === "production" && env.TURNSTILE_ENABLED && !env.TURNSTILE_SECRET_KEY) {
    throw new Error("TURNSTILE_SECRET_KEY is required in production; set TURNSTILE_ENABLED=false to run without the captcha");
}
