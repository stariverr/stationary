# Deployment

> [简体中文](./deployment.zh-Hans.md)

How to run Stationary: the single Docker image for self-hosting, and the Helm chart for Kubernetes. Host-specific runbooks are not kept in this repository.

- **Governs**: `Dockerfile`, `docker-compose.yml`, `docker/` (`entrypoint.ts`, the Caddy config), `charts/stationary`, `.env.example`, `apps/server/src/global/env.ts`, `.github/workflows/release.yaml`.
- **Read before**: adding an environment variable, a process or a port; changing the image, the chart or the release workflow.
- **Not covered**: what the processes do ([architecture.md](architecture.md)), queue tuning ([job_queue.md](job_queue.md) "Runtime").

## What you need

| Service                 | Notes                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL (CI uses 18) | Extensions `vector` (pgvector 0.8 or later), `pg_trgm` and `unaccent`. Holds every record, the job queue and vectors |
| Redis                   | Rate limits, circuit breakers and caches; nothing that cannot be lost                                                |
| S3-compatible storage   | Cloudflare R2, AWS S3, MinIO and so on. Every file lives here                                                        |
| Email (Resend)          | Verification and password-reset mail                                                                                 |

Neither deployment bundles these; point the app at them with `DB_URL`, `REDIS_URL` and the `S3_*` variables.

## Docker Compose

The image runs three processes under `docker/entrypoint.ts` (PID 1): Caddy on port 4000, Nuxt on 3000 and the server on 9400 with its queue worker (`SERVER_ROLE=all`). Caddy sends `/api/*` to the server and everything else to Nuxt, so the app is one origin on one port, with no CORS.

```bash
cp .env.example .env    # fill in DB_URL, REDIS_URL, AUTH_SECRET, SECRETS_ENCRYPTION_KEY, S3_*, RESEND_*
docker compose build
docker compose run --rm --entrypoint bun stationary --aot-program-file /app/server/db/migrate.aot
docker compose up -d
```

Then open `http://localhost:4000`. Run the migration command again after every upgrade, before `up -d`; the server does not migrate on its own.

- The entrypoint forwards stop signals to its children and exits with the server's code; `stop_grace_period: 30s` leaves room for the queue to drain.
- The worker's daily cleanup deletes expired files, stale uploads, unused candidate tags, and the images of posts left without a live post; no external scheduler is needed.

## Kubernetes

The Helm chart (`charts/stationary`) runs:

| Workload        | Image                                 | Role                                                                           |
| --------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| `web`           | `ghcr.io/stariverr/stationary-web`    | Nuxt on 3000                                                                   |
| `server`        | `ghcr.io/stariverr/stationary-server` | API on 9400 with `SERVER_ROLE=api`, so worker restarts never take the API down |
| `worker`        | `ghcr.io/stariverr/stationary-server` | `src/worker.ts`: the queue and the daily cleanup                               |
| `migrate` (Job) | `ghcr.io/stariverr/stationary-server` | Database migrations, run before the rollout                                    |
| `HTTPRoute`     | —                                     | Gateway API: `/api` to `server:9400`, `/` to `web:3000`                        |

Secrets come from an existing Secret (`existingSecretName`), such as one made by Sealed Secrets. Pushing a `v*` tag runs `.github/workflows/release.yaml`: checks and tests, the two images, the chart as an OCI artifact (`oci://ghcr.io/stariverr/charts/stationary`), and a release event for the GitOps repository that Argo CD reconciles.

Each process opens up to `DB_POOL_MAX` connections (10 by default, 5 in the chart). Count every replica of every workload against the database's connection limit, and that of any pooler in front of it. A PgBouncer in front needs `ignore_startup_parameters`, since timeouts are sent as startup parameters.

## Settings that need a decision

| Variable                              | What to set                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AUTH_SECRET`                         | Signs sessions, cookies and media URLs. `openssl rand -base64 32`. Changing it signs everyone out                                                                                                                                                                                                                                                                                          |
| `SECRETS_ENCRYPTION_KEY`              | Encrypts stored credentials such as AI provider keys. Losing it makes them unreadable                                                                                                                                                                                                                                                                                                      |
| `BETTER_AUTH_URL`, `TRUSTED_ORIGINS`  | The origin browsers use. Register `<BETTER_AUTH_URL>/api/auth/callback/<provider>` with each OAuth app                                                                                                                                                                                                                                                                                     |
| `CDN_BASE_URL`                        | Where clients fetch files: a custom domain or public bucket URL                                                                                                                                                                                                                                                                                                                            |
| `CLIENT_IP_HEADER`                    | The one header your edge overwrites with the client IP, used by sign-in rate limits. Compose sets `x-real-ip`, filled in by the bundled Caddy. Behind Cloudflare, use `cf-connecting-ip` when only Cloudflare can reach the host, or set Caddy's `trusted_proxies` to Cloudflare's ranges with `client_ip_headers CF-Connecting-IP`. Unset, no header is trusted and per-IP limits are off |
| `ALLOWED_PRIVATE_CIDRS`               | URLs fetched for users (imports, custom AI endpoints) may not reach private, loopback, link-local, CGNAT or cloud metadata addresses. List CIDRs to allow a local service such as Ollama or a NAS (`192.168.0.0/16`, or `127.0.0.0/8` on the host). S3, PostgreSQL and Redis are not affected                                                                                              |
| `SERVER_ROLE`                         | `all` (default) runs the worker in the server; `api` serves HTTP only, with `src/worker.ts` run separately                                                                                                                                                                                                                                                                                 |
| `DB_STATEMENT_TIMEOUT_MS`             | 120 seconds by default; 0 removes the limit for one-off scripts                                                                                                                                                                                                                                                                                                                            |
| `TURNSTILE_*`, `GITHUB_*`, `GOOGLE_*` | Optional bot check and OAuth sign-in                                                                                                                                                                                                                                                                                                                                                       |

## Why it is this way

- **One image, one port.** Self-hosters run one container next to their database, Redis and bucket; Caddy removes CORS and a second public port.
- **A split chart.** On Kubernetes the API, web and worker scale and restart on their own; a stuck worker restart no longer takes the API with it.
- **External stateful services.** Bundling PostgreSQL and Redis would make backups, upgrades and extensions the image's problem; people who self-host already run them or use a managed service.

## Rejected alternatives

| Alternative                                    | Why not                                                                                                   |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Separate web and API ports in Compose          | CORS configuration and two public endpoints for no gain                                                   |
| PostgreSQL and Redis inside the image          | Stateful services with their own upgrade and backup needs; pgvector versions would be pinned to the image |
| Runbooks for specific hosts in this repository | They describe one installation, change with it, and would go stale here                                   |
