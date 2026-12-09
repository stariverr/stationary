# Server

> [简体中文](./README.zh-Hans.md)

The HTTP API and the background worker, on Bun, Hono and Drizzle. It stores metadata in PostgreSQL, files in S3-compatible storage, and runs downloads, previews and AI work on a job queue in PostgreSQL. How the parts fit together is in [architecture.md](../../docs/architecture.md); this file covers working on the server locally.

## Layout

| Path            | Contents                                                                               |
| --------------- | -------------------------------------------------------------------------------------- |
| `src/api`       | Routes, request schemas (`src/api/schemas`) and middleware; internal API and `/api/v1` |
| `src/features`  | Domain logic, one folder per area (`ingest`, `media`, `playback`, `ai`, `post`, …)     |
| `src/infra`     | The job queue (`infra/queue`) and other infrastructure                                 |
| `src/db/schema` | Drizzle tables (`index.ts`) and relations (`relations.ts`)                             |
| `src/index.ts`  | HTTP server; with `SERVER_ROLE=all` (the default) it also runs the worker              |
| `src/worker.ts` | The worker on its own, for deployments that run it separately                          |

## Commands

Run from `apps/server`. The repository root's `bun run dev` starts the server and the web client together.

```bash
bun run dev           # http://localhost:9400, reloads on change
bun run typecheck
bun run test:unit
bun run test:db       # needs a disposable PostgreSQL and Redis (DB_URL, REDIS_URL)
bun run db:migrate    # generate a migration from the schema and apply it
bun run build         # server, worker and migrator into ./dist
```

Settings come from `apps/server/.env`; copy [.env.example](./.env.example) to start and [deployment.md](../../docs/deployment.md) explains the ones that need a decision.

## Database changes

Edit `src/db/schema/index.ts`, then run `bun run db:migrate`. It runs `drizzle-kit generate` and applies the new migration. Migrations compare indexes by name only, so rename an index whenever you change its definition. The rules for tables (no foreign keys, a deletion policy for each table) are in [AGENTS.md](../../AGENTS.md) "Database" and [architecture.md](../../docs/architecture.md) "Database rules".

## Background work

Downloads, avatars, previews and AI run on the reconcile queue in `src/infra/queue`: writers call `markChanged` in their transaction, and each pipeline brings its outputs up to date with the subject's current state. Read [job_queue.md](../../docs/job_queue.md) before you change a pipeline or add one.

## Object storage

Every stored file has a row in `file` and an immutable key derived from that row's id: `v3/f/{id.slice(-2)}/{id}.{ext}` (`fileKey` in `src/features/media/storage.ts`). Keys never change after a write; replacing a file creates a new row.

## Authentication

Better Auth serves `/api/auth/*`: email and password (8 to 20 characters), email codes, and GitHub and Google sign-in. A hook in `src/lib/auth/index.ts` creates the matching `user` row when an account is created. `authMiddleware` attaches the session and the user to the request when present; `requireAuth` answers `1004` (UNAUTHORIZED) without one.

## API reference

There is no generated API document. The routes in `src/api` and their Valibot schemas are the reference; callers outside this repository use [external_api.contract.md](../../docs/external_api.contract.md).
