# AGENTS.md

Stationary is a self-hostable media library: it imports the posts and media (images, videos, Live Photos) you saved from other platforms, and lets you archive, browse and search them. This file is the entry point for people and agents working in this repository. Read it first, then use [docs/README.md](docs/README.md) to find the document that covers the code you are about to change.

## Repository

| Path                | Contents                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `apps/server`       | Bun + Hono + Drizzle. HTTP API (`src/api`), domain logic (`src/features`), job queue (`src/infra/queue`) |
| `apps/web`          | Nuxt + Vue 3 + Tailwind CSS v4 web client                                                                |
| `apps/flutter`      | Flutter client for iOS, Android, macOS, Windows and Linux                                                |
| `apps/apple`        | Native SwiftUI client. Paused: it does not follow server changes                                         |
| `packages/markdown` | `@stationary/markdown`: the Markdown body parser that the server and the web share                       |
| `charts`            | Helm chart                                                                                               |
| `docker`            | Entry point and Caddy config for the single-image deployment                                             |
| `docs`              | Design rules, contracts and guides, indexed in [docs/README.md](docs/README.md)                          |
| `DESIGN.md`         | Design system of the web client                                                                          |

## Commands

From the repository root:

```bash
bun install
bun run dev            # server on 9400 and web on 4000
bun run typecheck
bunx oxlint
bunx oxfmt <files>     # formatting; never prettier
bun run db:migrate     # generate and apply migrations
```

Tests:

```bash
bun run --cwd apps/server test:unit
bun run --cwd apps/server test:db    # needs a disposable PostgreSQL and Redis (DB_URL, REDIS_URL); never the dev environment
bun run --cwd apps/web test
```

CI (`.github/workflows/ci.yaml`) runs typecheck, oxlint, `oxfmt --check`, the web build and tests, and `test:db`.

## Where things live

- **Rules and decisions** live in this repository, in `docs/` and `DESIGN.md`: the conclusion, the reasons and the rejected alternatives.
- **Tasks, plans, progress, audits and verification notes** live in the Linear project `stationary`. An issue states its scope and done criteria and links to the docs for the rules instead of restating them.
- **Product direction and open questions** live on the Stationary page in Notion: one line of conclusion per question, with a link to the doc.

## Principles

- Do not preserve backward compatibility. Remove obsolete paths instead of adding compatibility layers, fallbacks or migrations. The one exception is the public API under `/api/v1`, a contract for callers outside this repository ([external_api.contract.md](docs/external_api.contract.md)): keep it compatible and put a breaking change into a new version.
- Choose the simplest implementation that fully meets the current requirements. Avoid speculative abstractions, configuration and indirection.
- Grow the system in layers. Start from the smallest version that works end to end, and add each new capability on top of a product that already works. Never trade a working product for unfinished complexity.
- Keep components modular and concerns clearly separated.
- Prefer established, well-maintained libraries when they reduce overall complexity or improve reliability. Do not reimplement common functionality without a clear reason.
- Lean on the dependencies already in the project before writing your own implementation or adding packages. Do not assume a library lacks a capability without checking its documentation and types.
- Make architectural decisions for the long term. Do not accept a stopgap that only works for now and is meant to be replaced later.

## Documentation

- Commit only documents that stay true as the code evolves: architecture, design rules, contracts, guides. Plans, audits, verification notes and status go stale once the work is done and belong in Linear. Scratch files and one-off scripts stay out of the repository.
- English is the source. A Simplified Chinese translation sits next to it as `<name>.zh-Hans.md` and says that the English text prevails. Update the translation in the same commit as the English; delete a translation rather than leave it out of date.
- Some documents exist only as `<name>.zh-Hans.md`. They have no English original yet: when you rewrite one, write the English original first and translate it.
- Every topic document opens by saying which code it governs, when you must read it, and what it does not cover. Decisions sit next to the rules they shape; a topic document ends with "Why it is this way" and "Rejected alternatives" instead of a separate decision log.
- When code and documents point at each other, name the file and the heading, such as `media.md "Just-in-time packaging"`, never a section number: renumbering silently breaks every such reference.
- When you change behavior, change the document that describes it. When you add or rename a document, update [docs/README.md](docs/README.md).

## Server (`apps/server`)

### Database

- Column names are snake_case only.
- Declare no physical foreign keys and no database cascades. The application owns relations, tenant checks and cascading cleanup; [architecture.md](docs/architecture.md) "Why it is this way" explains why.
- Every new table states its deletion policy: who deletes its rows, when, and what related rows go with them. The unified deletion engine is designed in [delete_engine.zh-Hans.md](docs/delete_engine.zh-Hans.md).
- Never call S3, HTTP or a message queue inside a database transaction. Commit the database state first and leave external cleanup to a background job. Background jobs are idempotent: an object that is already gone counts as success.
- Never delete large amounts of data inside a request. Hand it to a background job that works in chunks.
- When you change an index definition, rename the index too: migrations compare indexes by name only.

### API

- A path says what the call does. Do not design routes as pure REST resources, and never nest them under a parent such as `/libraries/:id/posts`.
- Use only `GET` for reads and `POST` for writes, never `PUT`, `PATCH` or `DELETE`.
- Order a path as resource → id → sub-resource → verb, with singular resource names: `GET /post/list`, `GET /post/:id`, `GET /post/:id/media`, `POST /post/create`, `POST /post/:id/trash`, `POST /media/:id/cover/delete`.
- End every write with a verb that names the operation: `create`, `add`, `update`, `replace`, `reorder`, `remove`, `delete`, `trash`, `restore`, `regenerate`, `sync`, `upload-url`, `download-url`. `delete` removes the record; `remove` only unlinks it.
- The library a call works in is a parameter (`library_id` in the query or body), not a parent path: `POST /post/sync` with `library_id` in the body.
- Join words in a segment with hyphens (`upload-url`), never underscores.
- Requests: paginate with `page` (from 1) and `page_size`; sort with `sort_by` and `sort_order`, where `sort_by` is a field name of the response; pass several filter values comma-separated (`tag_ids=a,b`). Define each endpoint's schema once, in `src/api/schemas/`.
- Responses: the envelope is `{ success, code, message, data }`, built with `success()` and `error()` from `src/lib/response.ts`. A list is `{ list, total, page, page_size }`. Fields are always present; a missing value is `null`. Times are ISO 8601 strings in fields ending in `_time`. A resource has exactly two shapes, a summary and a detail, and the detail is a superset of the summary. Do not return values that follow from other fields.
- These rules apply to `/api/internal` and `/api/v1` alike.

## Web (`apps/web`)

- Before changing anything users see, read [DESIGN.md](DESIGN.md): the tokens, components and layout rules every screen follows.
- Every string ships in all 12 locales (`apps/web/i18n/locales`).

## TypeScript and Bun

- Validate at runtime with Valibot.
- Handle dates and times with `Temporal`, keeping `Date` only where an API requires it.
- Use Web Streams, not `node:stream`.
- Read and write files with `Bun.file()` and Bun's file APIs, not `node:fs`.
- Comment complicated logic with the reason it is written that way.
