# AGENTS.md

- Do not preserve backward compatibility. Remove obsolete paths instead of
  adding compatibility layers, fallbacks, or migrations. The one exception is
  the public API under `/api/v1`, a contract for callers outside this
  repository (`docs/external_api.contract.md`): keep it compatible and put a
  breaking change into a new version.
- Choose the simplest implementation that fully meets the current
  requirements. Avoid speculative abstractions, configuration, and
  indirection.
- Grow the system in layers. Start from the smallest version that works end
  to end, and add each new capability on top of a product that already
  works. Never trade a working product for unfinished complexity.
- Keep components modular and concerns clearly separated.
- Prefer established, well-maintained libraries when they reduce overall
  complexity or improve reliability. Do not reimplement common
  functionality without a clear reason.
- Lean on the dependencies already in the project before writing your own
  implementation or adding packages. Do not assume a library lacks a
  capability without checking its documentation and types.
- Make architectural decisions for the long term. Do not accept a stopgap
  that only works for now and is meant to be replaced later.
- Commit only documents that stay true as the code evolves: architecture,
  design rules, contracts, guides. Plans, audits, verification notes, status
  and other material that goes stale once the work is done belong in Linear
  (project `stationary`), not in git; scratch files and one-off scripts stay
  out of the repo entirely.

## API routes (`apps/server`)

- A path says what the call does. Do not design routes as pure REST
  resources, and never nest them under a parent such as
  `/libraries/:id/posts`.
- Use only `GET` for reads and `POST` for writes, never `PUT`, `PATCH` or
  `DELETE`.
- Order a path as resource → id → sub-resource → verb, with singular
  resource names: `GET /post/list`, `GET /post/:id`, `GET /post/:id/media`,
  `POST /post/create`, `POST /post/:id/trash`, `POST /media/:id/cover/delete`.
- End every write with a verb that names the operation: `create`, `add`,
  `update`, `replace`, `reorder`, `remove`, `delete`, `trash`, `restore`,
  `regenerate`, `sync`, `upload-url`, `download-url`. `delete` removes the
  record; `remove` only unlinks it.
- The library a call works in is a parameter (`library_id` in the query or
  body), not a parent path: `POST /post/sync` with `library_id` in the body.
- Join words in a segment with hyphens (`upload-url`), never underscores.
- These rules apply to `/api/internal` and `/api/v1` alike.

## Frontend (`apps/web`)

- Before changing anything users see in `apps/web`, read `DESIGN.md`: the
  tokens, components and layout rules every screen follows.
- Validate at runtime with Valibot, and handle dates and times with
  `Temporal`, keeping `Date` only where an API requires it.
