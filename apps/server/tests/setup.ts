/**
 * Preloaded by bunfig.toml for every test file: fills in the environment the modules need to load. Tests that need
 * PostgreSQL and Redis run only with RUN_DB_TESTS=1 and DB_URL / REDIS_URL pointing at disposable instances.
 */
const defaults: Record<string, string> = {
    SERVER_ENV: "test",
    DB_URL: "postgresql://postgres:postgres@127.0.0.1:5432/stationary_test",
    REDIS_URL: "redis://127.0.0.1:6379",
    RESEND_API_KEY: "re_test",
    RESEND_EMAIL_SENDER: "test@example.com",
    AUTH_SECRET: "test-auth-secret-min-32-characters-long",
    SECRETS_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    S3_ENDPOINT: "https://s3.example.com",
    S3_ACCESS_KEY_ID: "test",
    S3_SECRET_ACCESS_KEY: "test",
    S3_REGION: "auto",
    S3_BUCKET: "stationary-test",
    CDN_BASE_URL: "https://cdn.example.com",
    // GitHub is configured and Google is not, so tests see both cases.
    GITHUB_CLIENT_ID: "test-github-client-id",
    GITHUB_CLIENT_SECRET: "test-github-client-secret",
    // Cloudflare's test secret key: every token passes.
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
};

for (const [key, value] of Object.entries(defaults)) {
    process.env[key] ??= value;
}

// Bun has already loaded apps/server/.env, which may configure Google: unset it so Google stays unconfigured.
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
