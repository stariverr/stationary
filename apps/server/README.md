# Stationary Backend (Server)

> [简体中文](./docs/README.zh-Hans.md)

The backend is built on the **Bun** runtime, the **Hono** framework, and **Drizzle ORM**. It is responsible for metadata management, interfacing with S3-compatible object storage, handling user authentication via Better Auth, and scheduling distributed media downloads using Upstash Workflow.

---

## 🛠️ Local Development

### 1. Install Dependencies

Ensure dependencies are installed at the monorepo root:

```bash
bun install
```

### 2. Run Development Server

```bash
# In the apps/server directory
bun run dev
```

The development server will run with hot-reloading at `http://localhost:9400`.

### 3. Type Checking & Building

- **Type Check**: `bun run typecheck`
- **Build**: `bun run build` (outputs to `./dist`)

---

## 🗄️ Database Operations (Drizzle ORM)

The project uses PostgreSQL. Database schemas are defined in `src/db/schema/index.ts` and logical relations in `src/db/schema/relations.ts`.

#### 1. Schema Syncing

After making changes to schemas, sync them to the database by running:

```bash
bun run db:migrate
```

This triggers `drizzle-kit generate` and `drizzle-kit push` under the hood to automatically sync changes.

#### 2. Drizzle Configuration

The config resides in `drizzle.config.ts`.

---

## 🔄 Background Job Queue

Downloads, covers, avatars and AI work run on a reconcile queue kept in PostgreSQL (`job_queue`) and an in-process `QueueWorker` (`src/infra/queue`).

### 1. Key Principles

- **Reconcile, not replay**: writers report which aspect of a subject changed (`markChanged`) in the same transaction; each pipeline reads the subject's current state and brings its outputs up to date. One row per queue and subject, so repeated changes merge.
- **Leases and fencing**: claims use `FOR NO KEY UPDATE SKIP LOCKED` with database-clock leases renewed by a heartbeat. Results are written before the queue row is fenced, so a worker that lost its lease cannot commit.
- **At-least-once execution**: a run can repeat after a crash, so handlers must be idempotent.
- **Self-healing**: expired leases are reclaimed by the next claim, and an hourly patrol scans every library for work no writer reported.

> 📖 **Specification**: see [System Design, section 6](../../docs/system_design.md#6-background-job-queue) for the queue and cover rules, and [job_queue.zh-Hans.md](../../docs/job_queue.zh-Hans.md) for the full design.

---

## 📦 Object Storage Paths (S3)

All files are stored in an S3-compatible bucket specified by `S3_BUCKET` in the `.env` file.
Physical files follow a collision-resistant path convention (S3 Keys):

- **Media Assets**:
  `v2/p/{postId.slice(-2)}/{postId}/{media_index}_{role}.{ext}`
    - _Example_: `v2/p/a3/550e8400-e29b-41d4-a716-4466554400a3/0_PRIMARY.jpg`
    - Valid roles include: `file` (PRIMARY), `alt` (ALTERNATIVE), `live` (LIVE_PHOTO_VIDEO), and `cover` (COVER).
- **Author Avatars**:
  `v2/a/{authorId.slice(-2)}/{authorId}/original.{ext}`

---

## 🔑 Authentication & User Lifecycles

The system uses **Better Auth** for session authentication (supporting credentials and OAuth providers like GitHub and Google). The API endpoints catch all routes under `/api/auth/*`.

1. **User Profile Sync Hook**:
   Under `src/lib/auth/index.ts` in `databaseHooks`, a `user.create.after` hook automatically inserts a corresponding profile into the business `User` table whenever a new user registers via Better Auth.
2. **Auth Middlewares**:
    - `authMiddleware`: Non-blocking. Parses cookies/headers and attaches `authUser` (Better Auth session) and the business `user` record to the Hono context (`c.get("user")`).
    - `requireAuth`: Blocking. Rejects requests with a `1004` (UNAUTHORIZED) response code if no active session is present.
3. **Password length**: 8–20 characters (`minPasswordLength` / `maxPasswordLength` in `src/lib/auth/index.ts`). ⏸️ **Deferred**: raising the maximum to 32 is put off; to be reworked later. When it happens, the checks in the web app's `AuthCard.vue` and `forgot-password.vue` change in the same commit, or the web app and the server disagree on what is allowed.

---

## 📄 API Documentation (deferred)

⏸️ **Deferred** (decided 2026-11-25): there is no generated HTTP API document. The hand-written OpenAPI generator was removed and hono-openapi was not adopted; to be reworked later. Until then the routes in `src/api` and their valibot schemas (`validate` middleware) are the reference, and the sync client's contract is [external_api.contract.md](../../docs/external_api.contract.md).
