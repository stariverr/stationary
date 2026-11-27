# AGENTS.md

- Do not preserve backward compatibility. Remove obsolete paths instead of
  adding compatibility layers, fallbacks, or migrations.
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

## Frontend (`apps/web`)

- Before changing anything users see in `apps/web`, read `DESIGN.md`: the
  tokens, components and layout rules every screen follows.
- Validate at runtime with Valibot, and handle dates and times with
  `Temporal`, keeping `Date` only where an API requires it.
