# Background job queue

> [简体中文](./job_queue.zh-Hans.md)

Downloads, avatars, previews, AI descriptions, search documents and embeddings all run on one reconcile queue kept in PostgreSQL (`job_queue`) and executed by `QueueWorker`. This document describes the mechanism as it is today.

- **Governs**: `apps/server/src/infra/queue`, every pipeline handler (`*-pipeline.ts`), `api/jobs.ts`, the jobs page in `apps/web`.
- **Read before**: adding or changing a pipeline, touching claim, retry or shutdown logic, or calling `markChanged` from a new writer.
- **Not covered**: what each pipeline computes. Downloads are in [ingest.md](ingest.md), previews in [media.md](media.md), AI pipelines in [search.md](search.md).

How to read it: for an overview, read "Model" and "Overview diagram". To change or add a pipeline, read "Code map", "Pipelines" and "Adding a pipeline". To touch claiming, retries or shutdown, read "Queue", "Failures, retries and interruptions" and "Runtime", then run the tests listed in "Tests". To tell whether a problem is already known, read "Accepted costs".

## Model

Background work comes in two kinds:

| Kind                                                                                                                                                                                                                                | Examples                                                                                                       | Mechanism                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Derived state** that converges to what it should be. Either _continuously derived_ (computed from source data and settings, always kept current) or _landed once_ (fetching a source into storage; once fetched it never changes) | Continuously derived: previews, AI descriptions, search documents, embeddings. Landed once: downloads, avatars | The reconcile queue (this document) |
| **Operations** a user starts, with a beginning and an end, that must be listed, tracked and cancelled                                                                                                                               | ZIP export, storage migration, provider Batch APIs                                                             | An operation layer, not built yet   |

Derived state is not queued as commands. It is reconciled the way a Kubernetes controller works:

1. **The desired state is computed, not stored.** It follows from source data and library settings. A result row records only what it was produced from (its provenance) and the latest failure together with the input it failed on. When the input changes, the old failure no longer applies.
2. **The queue holds only keys.** A row `(pipeline, subject)` means "this subject may be stale; go and look". A reconcile reads the current state and does only the difference, so it can run any number of times. The difference goes both ways: missing results are added, results that should not exist are removed (for example rows left under the old library after a media moves).
3. **Writers report only what changed.** A writer calls `markChanged`; a declaration table decides which pipelines follow. Enqueuing happens in the same transaction as the business write. Handlers never enqueue the next step directly.
4. **Progress, failures and cancellation are read from state.** Progress is coverage, failures are on result rows, and cancelling means changing the setting back or pausing the library.

## Overview diagram

```mermaid
flowchart TD
    A[API / ingest / settings] -->|markChanged in the same transaction| B[(job_queue)]
    P[Daily patrol] -->|enqueue scans| B
    W[QueueWorker] -->|claim FOR NO KEY UPDATE SKIP LOCKED| B
    W -->|reconcile one subject or a batch| H[Pipeline handler]
    H -->|write results, then fence, which reports the changes| B
```

The worker runs inside the server process (`SERVER_ROLE=all`, the default and what the single Docker image runs) or as its own process (`src/worker.ts`, the `worker` Deployment of the Helm chart, with the API pods set to `SERVER_ROLE=api`).

## Code map

| Path                                                                                     | Contents                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/server/src/infra/queue/pipelines.ts`                                               | The declaration table: which aspects each pipeline reads and produces, queue name formats, lock order, the cycle check at startup                                                          |
| `infra/queue/changes.ts`                                                                 | `markChanged`, `requeue` (used by "retry failed"), `requestScan`                                                                                                                           |
| `infra/queue/store.ts`                                                                   | All SQL on `job_queue`: `enqueue`, `claim`, `claimBatch`, `fence`, `finish`, `defer`, `postpone`, `giveUp`, `advance` (scan paging), pause switch, counts; `claimPatrol` on `queue_patrol` |
| `infra/queue/worker.ts`                                                                  | `QueueWorker`: polling, slots, heartbeats, timeouts and aborts, stuck-run detection, scans, patrol, drain                                                                                  |
| `infra/queue/runtime.ts`                                                                 | Starts the worker and the daily cleanup in either process                                                                                                                                  |
| `infra/queue/types.ts`                                                                   | The handler interface: results of `reconcile` / `reconcileBatch`, `recordFailure`, `scanPage`, and so on                                                                                   |
| `infra/queue/policy.ts`                                                                  | Constants: lease, heartbeat, retry count and backoff, timeouts, scan page size, patrol interval, priorities                                                                                |
| `infra/queue/status.ts`                                                                  | Status, failure lists and "retry failed" for the jobs page                                                                                                                                 |
| `infra/queue/handlers.ts`                                                                | Registry from pipeline name to handler                                                                                                                                                     |
| `features/ingest/download-pipeline.ts`                                                   | `download`                                                                                                                                                                                 |
| `features/author/avatar-pipeline.ts`                                                     | `avatar`                                                                                                                                                                                   |
| `features/media/preview-pipeline.ts`                                                     | `preview`                                                                                                                                                                                  |
| `features/ai/describe-pipeline.ts`, `index-pipeline.ts`, `embed-pipeline.ts`             | `ai.describe`, `ai.index`, `ai.text` / `ai.image` (one file for both)                                                                                                                      |
| `features/ai/rate-limit.ts`                                                              | Redis rate limiter and circuit breaker                                                                                                                                                     |
| `features/ai/embedding-spaces.ts`                                                        | Promoting and dropping embedding spaces                                                                                                                                                    |
| `api/jobs.ts`                                                                            | Pipeline status, pause switch, failure list, "retry failed"                                                                                                                                |
| `apps/web/app/pages/jobs.vue`, `components/jobs/`, `components/GlobalProviderNotice.vue` | The jobs page and the provider-blocked banner                                                                                                                                              |
| `docker/entrypoint.ts`                                                                   | PID 1 of the single image: forwards shutdown signals to the server and waits for it                                                                                                        |

## Queue

### Table

```sql
job_queue(
  pipeline text, subject_id text, library_id uuid,
  priority smallint, enqueued_at timestamptz, available_at timestamptz,
  dirty boolean, cursor text,
  lease_token uuid, lease_expires_at timestamptz, attempts int, interruptions int,
  PRIMARY KEY (pipeline, subject_id)
)
-- plus job_queue_claim_idx (priority DESC NULLS LAST, available_at) for claiming, and (library_id, pipeline) for progress
```

The `pipeline` column holds a queue name, not only a pipeline name:

- A plain pipeline uses its name, such as `preview`.
- A pipeline split by embedding space carries the space row id, such as `ai.text:<space id>`, so each space fills and counts on its own.
- A library scan has the `scan:` prefix and the library id as its subject, such as `scan:preview` or `scan:ai.text:<space id>`.

### Operations

The semantics match client-go's workqueue:

- **enqueue**: `INSERT … ON CONFLICT DO UPDATE`. On an existing row, `priority` takes the higher of the two; a row that is running is marked `dirty`. However often a subject changes, the queue holds one row for it.
- **claim**: picks rows that are due and have no lease or an expired one, locks them with `FOR NO KEY UPDATE SKIP LOCKED`, writes a lease and adds 1 to `attempts`. Expired leases are reclaimed here, so there is no sweeper. Claiming skips paused libraries and only takes queue names this version knows.
- **finish**: checks `lease_token` and deletes the row. A row marked `dirty` is released and runs again at once.
- **defer**: after a failure, sets a new `available_at` with exponential backoff and jitter, and releases the lease.
- **postpone**: when rate limited, releases the lease like `defer` but gives back the attempt this claim counted.
- **giveUp**: when retries run out, the pipeline's `recordFailure` first writes the failure to the result rows, then the queue row is deleted, then what `recordFailure` returned as changed is reported.

The worker runs at most 8 runs at a time, shared by all pipelines. While there is work it polls every second; after a claim that finds nothing the interval doubles up to 10 seconds, and returns to one second after a successful claim. A run that ends claims again immediately, so the work it produces does not wait for the next poll. `LISTEN/NOTIFY` is not used: new work can start up to 10 seconds late when idle, in exchange for no dedicated listening connection and no dependence on the connection pool mode.

A pipeline may declare `concurrency`, a cap on its runs inside one worker. It is only a cap and adds no slots; its runs still take places among the 8.

| Pipeline   | Cap | Why                                                                                                                    |
| ---------- | --- | ---------------------------------------------------------------------------------------------------------------------- |
| `download` | 4   | One run may take up to 2 hours. Uncapped, a batch of slow downloads would fill all 8 slots and starve `preview` and AI |
| `preview`  | 2   | One render can need about 800 MiB; the cap protects the container's memory ([media.md](media.md) "Previews")           |

Capped pipelines are claimed separately, up to their cap. The general claim skips their rows, so queued downloads and previews do not hold free slots, and AI pipelines always keep at least 2 of the 8. Caps are per process; each replica has its own. Scan rows are not capped.

### Leases and fencing

- A lease lasts 60 seconds and is renewed every 20 seconds while the run lasts. A failed renewal aborts the run.
- The transaction that writes results calls `ctx.fence(tx, changes)` after writing the results, to confirm that the queue row's `lease_token` is still its own; the fence then reports `changes` at the run's priority. A worker whose lease expired cannot write: its transaction rolls back. Each `(pipeline, subject)` has one row and one lease, so two workers never describe the same media at once.
- **Lock order is the same everywhere: result rows first, then the run's own queue row, then the queue rows of the work that follows.** That is why `fence` comes after the result writes, and why the worker, not the pipeline, reports a run's changes: only after `fence`, or after `giveUp` or `finish` deleted the row. `markChanged` throws when called inside a run (the worker marks its runs with an `AsyncLocalStorage` scope), so a pipeline cannot report before it holds its row. When `enqueue` writes several rows it sorts them by `queueLockOrder` (a scan before its pipeline, a pipeline before the pipelines that read its output), so the order of `PIPELINES` must be the dependency order; a test enforces it. Under load (8 writers against 16 concurrent runs for 15 seconds), fencing before the writes produced 108 deadlocks and fencing after them produced none, with about 10 times the throughput, so there is no retry on 40P01.
- `giveUp` keeps the same order: it writes the result rows first, then deletes the queue row unless it is marked `dirty`, then reports what the failure changed. If no row was deleted the whole transaction rolls back: a `dirty` row runs again, and a lost lease does nothing.

### At least once

A crash, an expired lease or a shutdown can run the same reconcile again, so every handler is idempotent: it reads the current state first and ends at once if everything is already current.

## Pipelines

### Declaration table

| Pipeline           | Subject | Reads                                                 | Produces                                                                 | Where failures are recorded                                                                                                                                                                                                       |
| ------------------ | ------- | ----------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `download`         | media   | `media.source`                                        | `media.content`, `media.cover` (files of originals, captions and covers) | On the source rows (`media_original`, `media_caption`, `media_cover`): `status`, `last_error`, `error_kind`, `error_source_urls`, summed up into the media's and post's `sync_status` ([ingest.md](ingest.md) "Source row state") |
| `avatar`           | author  | `author.avatar_source`                                | `author.avatar_file_id`                                                  | `author.avatar_error`, `avatar_error_origin`                                                                                                                                                                                      |
| `preview`          | media   | `media.content`, `media.cover`                        | `media.preview` (`media_preview`, three sizes)                           | `media_preview.last_error`, with the `source_file_id` and `recipe_version` it failed on                                                                                                                                           |
| `ai.describe`      | media   | `media.preview`, `media.library`, `library.ai_config` | `media.description` (`asset_ai_metadata`)                                | `asset_ai_metadata.last_error`, `error_input_hash`                                                                                                                                                                                |
| `ai.index`         | media   | `media.description`, `media.meta`, `media.library`    | `media.search_doc` (`asset_search_document`)                             | Calls no provider; logs only                                                                                                                                                                                                      |
| `ai.text:<space>`  | media   | `media.search_doc`, `media.library`, `library.spaces` | `asset_embedding`                                                        | `asset_embedding.last_error`, `error_input_hash`                                                                                                                                                                                  |
| `ai.image:<space>` | media   | `media.preview`, `media.library`, `library.spaces`    | `asset_embedding`                                                        | `asset_embedding.last_error`, `error_input_hash`                                                                                                                                                                                  |

- `ai.describe` and `ai.image` read only the large preview, never the content or cover directly.
- Every failure is stored with the input it failed on (`error_input_hash`, a preview's `source_file_id` and `recipe_version`, a source row's `error_source_urls`, `avatar_error_origin`, and so on). When the input changes, a scan picks the subject up again. A description's hash is computed from the image, model, prompt version and language; an embedding's hash is that of the search document or the image.
- The `ai.index` scan compares content hashes, so the patrol retries its failures and catches changes nobody reported. The cost is one extra group of queries per 200 media. The hash depends on tag names, sorted first.
- `media.library` means the media moved to another library. AI result rows carry their own `library_id`; when a reconcile finds it differs from the media's current library, it deletes them and rebuilds under the new library's settings. Previews do not depend on the library and are kept.

### markChanged

```ts
markChanged(tx, aspect, ids, priority);
```

- Subject aspects (`media.*`, `author.*`): the ids are the subjects of the pipelines that read the aspect, enqueued directly. `ai.text` / `ai.image` expand into one row per space the library is currently writing.
- The priority is required and given by the caller: changes reported by user actions (API, import, settings) use `Priority.CHANGE`. A run does not call `markChanged`: what it passes to `ctx.fence`, returns from `recordFailure` or returns as `changed` is reported by the worker at the run's own priority, as "Scheduling" explains.
- Library aspects (`library.*`): enqueue one scan row per pipeline that reads the aspect, with the library id as subject. A scan row is always CHANGE, whatever priority is passed; the subjects a scan finds are BACKFILL.
- Report a change only when an output **really changed**; a reconcile that finds everything current does not propagate. The exception is previews: AI pipelines wait for them, so a final failure (`recordFailure`) and a run with nothing to do (returning `{ kind: "done", changed }`, reported in the transaction that deletes the queue row) also report `media.preview`. Otherwise `ai.describe` and `ai.image` waiting on it would never wake.
- Every reconcile first checks its preconditions. For example, while a media is still in the `preview` queue, `ai.describe` ends without recording a failure; the `media.preview` reported once the preview is written queues it again.

### Scans and the patrol

- Each scan step takes the next 200 subjects after `cursor`, keeps only those that need work (the same condition as coverage, which also skips failures that still apply to the current input), enqueues them in bulk as `Priority.BACKFILL`, saves `cursor`, and deletes the scan row when it reaches the end.
- A scan triggered again while running resets `cursor` and starts over. Rows already queued read the current settings when they run, so nothing stale is produced.
- A scan has no result row to record a failure on, and giving up would lose its progress, so it has no attempt limit: each failure is logged, and it continues after a backoff.
- **The patrol** enqueues one scan per pipeline for every library once a day, to catch changes nobody reported. The time of the last patrol is kept in the single-row table `queue_patrol`, shared by all processes. Every process checks on startup and then every hour; `claimPatrol` moves the time to now with one conditional upsert, and the process whose update succeeds (24 hours since the last patrol, or none yet) enqueues the scans in the same transaction. If enqueuing fails the time rolls back and the next check tries again. A timer kept only in memory would never fire in a service that restarts more often than the interval, or would scan on every restart, so the time lives in the database.
- Each pipeline's upkeep (promoting embedding spaces, dropping expired ones) is not bound to this interval: every process runs it on every check, and one failing does not stop the others. They read only a few space rows.

### Switching embedding spaces

When the text or image embedding model changes, a new space is created as BUILDING and written alongside the old one. After every `ai.text` / `ai.image` run and on every patrol check, once the new space's queues (scans included) are empty, coverage decides whether it can be promoted to ACTIVE; promotion deletes the queues of the space it replaces. Dropping a space deletes all its vectors with one `DELETE` inside the user's request (see "Accepted costs").

## Failures, retries and interruptions

### Three outcomes

A handler returns `done` or one of three outcomes (throwing counts as `retry`):

| Outcome                                           | Examples                                                                                                                         | Handling                                                                                                                      |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Input rejected (`rejected`)                       | Image over the size limit or in an unsupported format, provider returns 413, FFmpeg cannot read the file, repeated interruptions | No retry; the failure and its input are written to the result rows. Scans skip it until the input changes or the user retries |
| Other failure (`retry`), including unknown errors | Provider 400 / 422, other 4xx, 5xx, timeouts, network errors, auth failures, storage unavailable                                 | Backoff (5 s × 4ⁿ with jitter, at most 300 s), 5 attempts by default; then written to the result rows like a rejection        |
| Rate limited (`deferred`)                         | Provider at its limit, circuit open                                                                                              | `postpone` to the time the limiter gives; no attempt used                                                                     |

- When unsure, an error is retryable; only errors known to be the input's fault are rejected. Providers also return 400 / 422 for configuration mistakes, so those count as other failures.
- `download` classifies errors per source ([ingest.md](ingest.md) "Error kinds"): 400 / 403 / 404 / 410 and unreadable files fail that source at once while the other sources keep downloading, and the media fails when the run ends; if some source can still be retried, the whole media returns `retry`. CDNs sometimes return 403 briefly, so a 403 is tried once more after a few seconds within the same run. "Retry failed" resets only sources with network or internal errors; the media editor can also retry a single source.
- A failure that used up its attempts also records its input, and the patrol does not pick it up again. Otherwise a subject that keeps failing would be retried 5 times on every patrol, burning provider quota. The cost is listed under "Accepted costs".
- A result row that still carries a failure is not current: changing the input back and running again clears it.
- "Retry failed" clears the recorded failures and requeues (`requeue`) with the same priority as an edit.

### Interruptions

A run that does not succeed ends in one of two ways, counted separately:

- **Failed**: the run completed and the handler returned `retry` or `rejected`; the cause is known.
- **Interrupted**: the run did not complete. The process crashed, was killed or got stuck, and the next claim reclaimed the row after its lease expired. No error was reported; the queue only knows the last run never ended.

|            | `attempts`                                                                                | `interruptions`                                                                                                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Answers    | Is this subject worth trying again?                                                       | Does running it take the worker down (a poison pill)?                                                                                                                              |
| Increments | On every claim, interrupted runs included                                                 | On a claim that finds the previous lease was never released                                                                                                                        |
| Resets     | When the input changes, on "retry failed", on scan paging                                 | Same, and also when a run fails normally (`defer`); `postpone` leaves it, since a rate-limited run never started                                                                   |
| Checked    | When a run returns `retry`: back off below the limit, give up at it and record this error | Before a run starts: at the limit of consecutive interruptions (5 by default) the run does not start and is recorded as rejected input, "The run was interrupted N times in a row" |

Interruptions are checked before a run, because an interrupted run never reaches the step after it. Without this check a poison pill would be picked up by every patrol and take the worker down again. Alternating failures and interruptions do not make a poison pill; `attempts` eventually gives up on them as ordinary failures. Batching pipelines also keep rows with interruptions out of batches ("Batching").

## Runtime

### Timeouts and stuck runs

- Every run has a total time limit, 10 minutes by default. `download` has 2 hours: large files on slow links are simply slow, and a connection that truly stalls is caught by a 30-second idle read timeout. A run that times out is aborted and retried as a failure, ignoring what it reported after the abort, because such an error (a render process killed, say) says nothing about the input.
- A run that has not returned 30 seconds after its abort is stuck, whatever the reason for the abort (timeout, lost lease, shutdown). JavaScript cannot kill it, so the worker stops waiting, frees the slot and stops its heartbeat. Once the lease expires the row counts as interrupted; any later write is stopped by the fence. Stuck runs still hold memory and connections: with more than 8 of them the process shuts down gracefully with exit code 1, and Kubernetes or Docker restarts it.
- Everything a handler waits on must take `ctx.signal`.

### Database timeouts

Every connection sets `statement_timeout` (120 seconds by default, adjustable with `DB_STATEMENT_TIMEOUT_MS`, where 0 means no limit, for one-off scripts that really need longer), `lock_timeout` (30 seconds) and `idle_in_transaction_session_timeout` (60 seconds), plus a client-side `query_timeout` for a server or network that stops answering. These are sent as startup parameters, so a PgBouncer in front needs `ignore_startup_parameters`.

### Shutdown

- On SIGTERM the worker waits 10 seconds for running runs to finish, then aborts the rest and returns their rows with `postpone`, using no attempt, and waits at most 5 more seconds. An abort counts as cancellation and does not feed the circuit breaker. A run that ignores the abort waits for its lease to expire and counts as one interruption.
- In the single image, `docker/entrypoint.ts` is PID 1: it forwards the signal to its children, waits for all of them to exit and exits with the server's code, so the drain can finish and the exit code 1 of a stuck-run restart is not lost.
- The drain takes at most 15 seconds, within Kubernetes' default 30-second grace period; `docker-compose.yml` sets `stop_grace_period: 30s` (Docker's default is 10 seconds).

### Batching

`ai.text:<space>` and `ai.image:<space>` claim up to N rows of the same queue at once (N is set by the provider, such as 64 for text or 6 for Gemini images), send one provider request and settle each row on its own.

- A batch does not wait to fill up; it takes what is due. `AiService.forLibrary()` is resolved once per batch.
- Rows that failed before keep batching; otherwise one provider outage would turn the whole backlog into single requests. Rows that fail in one batch share one backoff (computed from the highest attempt count in the batch) and return as one batch.
- Rows with interruptions run alone, since running them may be what takes the worker down.
- An input error inside a batch is located within the same run by `embedSplittingOnInputError`, which splits the batch in half and resends until the bad item fails alone and the others get their vectors (as AWS Lambda's `BisectBatchOnFunctionError` does). A 400 / 422 met while splitting is retried as another failure, neither recorded as a rejection nor counted by the circuit breaker. Other errors apply to the whole batch.

## Scheduling: rate limits, circuit breaker, priority, pause

- **Rate limits**: when a provider is at its limit, the Redis limiter (`rate-limit.ts`) returns when to try again, and the row is postponed to that time without counting a failure. Limits are shared across processes.
- **Circuit breaker**: also in the Redis limiter, sharing the cooldown key with rate limiting, plus a counter of consecutive failures. After 5 consecutive failures that point at the provider (auth, unavailable, model, unknown) it blocks the provider for 30 seconds, doubling on every failed probe up to 1 hour; any success resets it. While blocked, callers see the same as a rate limit: rows are `deferred`, use no attempt and send no request. Input errors and 429s are not counted. Updating the provider's key, address or template clears the block. The breaker logs `[AI LIMIT]` when it opens.
- **Priority**: two levels, `Priority.CHANGE` for user actions and `Priority.BACKFILL` for what scans find. Claims order by `priority DESC NULLS LAST, available_at`, which uses `job_queue_claim_idx`.
    - **Downstream work inherits the priority of the run that reports it.** Changes reported inside a run are enqueued with that run's row priority, not raised to CHANGE. This covers result writes, `recordFailure`, and `{ kind: "done", changed }` (the preview exception above), so claimed rows carry `priority` into `ReconcileContext` and `FailureRecord`. A backfill stays BACKFILL along the whole chain (download → preview → AI), so new content stays ahead of it in every pipeline; a user's edit stays CHANGE along the chain.
    - A row enqueued with both priorities keeps the higher one, so a subject in a backfill that the user edits rises to CHANGE, and so does its downstream work.
    - "Retry failed" (`requeue`) is a user action and uses CHANGE.
    - Helpers shared by the API and runs (`CoverService`, the original writers in `originals.ts`) take the priority from their caller.
    - Batching pipelines (`ai.text`, `ai.image`) have no downstream work, so they need no per-row priority. A future batching pipeline that reports changes uses each subject's own row priority.
- **Pause**: `library.jobs_paused`, switched per library on the jobs page, stored in the database so it survives restarts, and applying to all of the library's pipelines.
    - Only claiming reads it. Running runs finish; enqueuing, scans and the patrol carry on, and rows wait in the queue to be processed with their original priority and time after resuming.
    - After resuming, the worker claims on its next poll (within 10 seconds when idle). Pausing and resuming write only `library`, never queue rows, so the lock order is unaffected.
    - Deleting a library clears its pause; otherwise its queued rows could never be released.
    - Cost: with 200,000 due rows (PostgreSQL 18), picking a row takes 0.04 ms with no paused library and 17.6 ms when a paused library's 200,000 rows sit in front; with 20,000 libraries it is 0.8 and 18.4 ms. `library` therefore has no index for it.

## Progress, UI and tests

### Progress

Progress is computed from state; there are no job counters:

| Shown              | Computed as                                                                |
| ------------------ | -------------------------------------------------------------------------- |
| Total              | Live media in the library                                                  |
| Remaining          | Rows in `job_queue` for the library and pipeline                           |
| Done               | Total − remaining (holds because scans enqueue only subjects needing work) |
| Running / retrying | Remaining rows with a valid lease / with `attempts > 0` and no valid lease |

- While the library's scan row exists the page shows "counting…", since remaining would be too low.
- `enqueued_at` is written only when the row is created; retries, `postpone` and re-enqueuing leave it, so it shows the real wait. The pipeline status endpoint returns the longest wait (scan rows included) and how long the provider stays blocked (`blocked_seconds`, 429 cooldowns included).
- No job history is kept; logs are the record.

### UI

- The jobs page (`jobs.vue`) shows queued, running and failed counts with reasons per library and pipeline, polling every 5 seconds, with "retry all", per-group and per-item retry, and the pause switch. Settings pages poll preview and AI progress every 2 seconds and show "paused" when paused.
- The banner (`GlobalProviderNotice.vue`) appears when the current library's provider has been blocked for at least 2 minutes, which a provider that keeps failing reaches on its third block. It reads `blocked_seconds` every 60 seconds and does not poll while the tab is hidden or the jobs page is open. Once dismissed it stays hidden until that block ends.

### Endpoints

All under `/api/internal/jobs`, checking that the library belongs to the caller and that an API token's library scope covers it:

- `GET pipelines?library_id=`: status of each pipeline, pause state, wait and block durations.
- The pause switch, with body `{ paused }`.
- `GET pipelines/:library_id/:pipeline/failures`: current failures grouped by `kind`, `{ groups: [{ kind, count, retryable, item_retryable, items }] }`, largest group first. `limit` is the items per group; `kind` and `offset` fetch the next page of one group.
- `POST pipelines/:library_id/:pipeline/retry-failed`, with an empty body, `{ kind }` or `{ subject_ids }`: requeues all, one group or the named failures, only those a retry can fix. The pipeline's `retryable(kind, targeted)` decides which, with `targeted` true for named failures; a pipeline with `resetFailures` resets its own rows. See [ingest.md](ingest.md) "Views".
- `POST /api/internal/ai/media/process`: retries recorded failures and requests one scan for each of the four AI pipelines.

### Adding a pipeline

1. Declare it in `PIPELINES` in `pipelines.ts`: subject, aspects read and produced, placed in dependency order (pipelines that read its output come after it). Add any new aspect to `Aspect`.
2. Implement the handler (`types.ts`):
    - `reconcile`: read the current state and do only the difference. In the transaction that writes results, write first, then call `ctx.fence(tx, changes)` with the produced aspects that really changed. Never call `markChanged` in a run; it throws.
    - `recordFailure`: write the failure and its input to the result rows, and return what that changed, if anything. If the result rows have nowhere to record a failure, add the columns first.
    - `scanPage`: page through subjects by id and return only those that need work and whose failure does not apply to the current input.
    - `countFailures`, `listFailures`: for the jobs page. `listFailures` may set `kind` on each failure (the page groups by it), and for media subjects also `media` and `post` (via `features/media/failure-subject.ts`); a pipeline without classification leaves `kind` unset. Add the subject id when sorting by time so paging is stable. The jobs page (every 5 seconds) and the banner (every 60 seconds) compute `countFailures` for every pipeline, so it must use an index: failed rows are few, so give the failure condition a partial index (such as `media_preview_failed_idx`, `media_library_failed_idx`) instead of scanning the table.
    - A classifying pipeline also implements `retryable(kind, targeted)`: whether a bulk retry (`targeted` false) or a named retry can get past that kind of failure. Without it, everything is retryable. If a retry must change the result rows first, implement `resetFailures` too.
    - Optional: `maxAttempts`, `timeoutMs`, `blockedMs`, `patrol`, `settled`.
3. Register it in `handlers.ts`.
4. Make every writer that changes its inputs call `markChanged` in its own transaction.
5. Add tests and run the commands under "Tests". A new pipeline can be rolled out gradually, since old versions only claim queue names they know. When a pipeline is removed, delete the rows it left in `job_queue` as part of the release.

### Tests

- `bun run --cwd apps/server test:unit`: unit tests, including `tests/queue-pipelines.test.ts` (declaration table, lock order) and `tests/queue-failures.test.ts`.
- `bun run --cwd apps/server test:db`: adds tests on a real PostgreSQL (claiming, fencing, interruptions, pausing, the embedding pipelines and more). It needs a test database with the `vector`, `pg_trgm` and `unaccent` extensions, with `DB_URL` pointing at it. CI runs this set against a PostgreSQL service container.

## Accepted costs

These costs are accepted on purpose, or are problems not yet met with a single replica and few users. Change them only when needed, after confirming the problem really occurs.

**Failures and retries**

- **No automatic recovery after a long outage.** A failure that used up its attempts records its input, and the patrol leaves it; the user has to "retry failed". While the circuit is open rows are postponed without using attempts, so this mostly affects the few subjects that failed before the breaker opened, and subjects failing on configuration or auth errors.
- **A poison pill can take running neighbours with it.** When the worker crashes, every row running in that process records an interruption, and after 5 in a row they are all recorded as rejected input; "retry failed" recovers them. Running rows with interruptions alone used to prevent this, but made claiming much more complex while repeated crashes are rare, so it was removed; only batching still keeps them apart.
- **`ai.index` and scan failures are only logged.** Neither has a result row to record a failure on. `ai.index` calls no provider, so a failure there is a bug and the patrol retries it; a failing scan usually means the database is in trouble and the whole app shows errors. Extra columns and endpoints for them are not worth it.

**Scheduling**

- **All pipelines share 8 slots.** `download` takes at most 4 and `preview` at most 2, leaving AI pipelines at least 2. The caps were estimated from a single run's time and memory, not measured under real load.
- **Total concurrency is not raised.** Each process has a database pool of 10 connections by default. Before raising concurrency, check the connection limit of the database (and of any pooler in front of it) across all processes: running out once made every claim fail, which looks like a stuck queue.
- **The general claim skips rows of capped pipelines.** `job_queue_claim_idx` has no `pipeline` column, so a large backlog in front (say 18,000 preview rows) is read and discarded on every general claim. The same query shape was measured under "Pause": skipping 200,000 rows takes about 17.6 ms, acceptable once a second. If it ever becomes a slow query, add an index with `pipeline`.
- **Unreported changes are caught up to a day later.** Each patrol reads every subject of every library together with its result rows, about 75 MB for a library of 30,000 media. Hourly patrols multiplied database egress about thirty-fold on a hosted database, so the patrol runs daily. Writers report their changes; the patrol is only the safety net, and a day's delay is acceptable.
- **No round-robin between libraries.** One large library can fill every slot. Add it when there are many users.
- **"Retry failed" has the same priority as new content**, since it goes through `requeue` like an edit.
- **No separate pause while rate limited.** When a provider is at its limit, every backlog row (every batch, for batching pipelines) is claimed once per waiting window, checks Redis and goes back, without calling the provider or using an attempt. An in-memory "queue × library" deadline used to save these claims; it was removed because it only saved idle work and cost extra state.
- **New work starts up to 10 seconds late when idle.** Polling replaced `LISTEN/NOTIFY` so that no listening connection is needed and any pool mode works. Each poll is three claims (`download`, `preview` and the rest); even when nothing is claimed, the column descriptions and so on come to about 855 bytes, about 74 MB of egress a day at one poll per second, so idle polling backs off to every 10 seconds.
- **Pausing stops a whole library.** A single pipeline cannot be paused, so media uploaded during a pause get no previews either.

**Runtime**

- **With the worker in the server process, a stuck-run restart takes the API down too.** More than 8 stuck runs restart the whole process. Running the worker as its own process (`SERVER_ROLE=api` plus `src/worker.ts`, as the Helm chart does) avoids this.
- **A scan step cannot be stopped.** `scanPage` does not take the abort signal. On a timeout or shutdown the worker frees the slot after 30 seconds, but the query keeps its connection until it finishes, up to the 120-second statement timeout; later enqueues are stopped by the fence, the row records an interruption and continues from `cursor` next time. `node-postgres` queries take no `AbortSignal`, and passing one would only stop between statements, so this is not done.
- **Dropping an embedding space is one long synchronous statement.** Changing a model, turning off an embedding role or deleting a provider makes `dropSpace` delete the whole space's vectors with one `DELETE` inside the user's request (for a provider, every library's space using that model). A failure rolls it all back, so nothing is half deleted. Measured on PostgreSQL 18 with 1536-dimension `halfvec` and HNSW: 50,000 rows in 0.66 s, 250,000 in 3.8 s, about 15 µs a row. `DELETE` does not touch HNSW; index cleanup is left to VACUUM (22 s for 300,000). At this rate one space would need about 8 million rows to hit the 120-second statement timeout. At that scale, delete only the space and queue rows and let the patrol delete orphaned vectors in chunks.
- **`AiService.forLibrary` is not cached.** Every batch resolves the settings and decrypts the key again, as do the jobs page and the banner.
- **autovacuum runs with default settings.** The table sees many inserts and deletes, but it is not tuned until claims are measured to slow down.

**Visibility**

- **No notifications.** An open circuit shows only in the banner while the app is open; no email or push.
- **Limited banner coverage.** Pauses have no global notice; the breaker banner only covers the current library; settings pages have their own layout without the banner; the banner appears only minutes into an outage.
- **No metrics or alerts.** Only the jobs page shows the longest wait and block duration.
- **No job history.** Only the current queue and failures that still apply are visible.

## Not built yet

- **The operation layer**, built when the first operation (ZIP export, storage migration) is needed:
    - An `operation` table (owner, library, type, status, context, progress, cancel flag, result, error), driven by one queue row `op` / operation_id.
    - Steps written as `await ctx.step(name, fn)`, each result stored on the operation row, so a retry returns completed steps' stored results instead of a hand-written state machine.
    - Long steps renew their lease by heartbeat; the cancel flag reaches an AbortSignal through the heartbeat and stops between steps; waits (such as deleting an export after 24 hours) use `available_at`.
    - Evaluate [Absurd](https://github.com/earendil-works/absurd) first (PostgreSQL only; v0.5.1 with an experimental Go SDK as of 2026-10); if it is not mature, write `ctx.step` in-house.
    - No fan-out and join, branching or compensation inside an operation; evaluate Temporal if that is ever needed.
- **Batch APIs**, built on the operation layer in three steps: submit, poll, write back.
    - Image descriptions (the most expensive single call) come first, embedding backfills second. The real-time path always stays; batch is only for whole-library backfills the user explicitly chooses and can wait for, so the switch belongs to the "start backfill" action, not to the provider connection.
    - Submit with traceable `metadata` (such as OpenAI Batch's `metadata`) and look for orphaned jobs when resuming, to avoid paying twice.
    - Each reconcile skips media in flight; media without a result stay stale and the real-time path fills them in, so partial results and degradation need no special handling.
    - Cancelling the operation cancels the provider's job too.
    - Protocol differences live in the provider adapter (`submit / poll / cancel`): OpenAI and Bailian compatible mode use Files + Batches, Gemini's Batch Mode uses another format.
- **Copying a post or media to another library**: create post and media rows in the target library, then `markChanged("media.source")` on the new media. Files are owned one-to-one today, so copying means copying files, which becomes an operation for large amounts; with shared file references ([delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)) it would be one synchronous request.
- **Round-robin between libraries, slots per provider, notifications, metrics and alerts**: see "Accepted costs"; built when needed.
- **Pushed progress.** Clients poll today; if needed, `finish` can `NOTIFY` into server-sent events.

## Why it is this way

The design was settled in 2026-10 after looking at the systems below. Their behaviour is as their documentation and source showed at the time, not checked since.

**A comparable product: Immich (self-hosted photos with AI search)**

|                      | Immich                                                                                                                                    | Stationary                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Execution            | BullMQ (Redis), one queue per kind of work: thumbnails, CLIP search, faces, OCR, transcoding                                              | One `job_queue` table in PostgreSQL, one queue name per pipeline (per space for embeddings)                                      |
| How next steps start | A central switch in `JobService.onDone`: a finished thumbnail queues search, faces and OCR. Enqueuing is outside the business transaction | Upstream reports only which aspect changed; the declaration table decides who follows; enqueuing shares the business transaction |
| State                | One `asset_job_status` row per asset with completion times; "missing" queries empty times, "all" adds `force`                             | Result rows record provenance and the input of their failure; the desired state is computed, with no separate completion times   |
| UI                   | Running, waiting and failed counts per queue, "missing / all" buttons, no per-operation job records                                       | Per library × pipeline, progress as coverage; no job history either                                                              |

Stationary copies Immich's UI and its "fill in what is missing" idea, but not its chaining in completion callbacks. Many entry points make downstream work stale (tag edits, info edits, replaced files, library moves, restores from the trash) and none of them is "the previous step finished"; and one output has several consumers (a new cover means a new description and new image vectors in every space). Chaining in callbacks would mean revisiting every upstream for each new pipeline.

**Reconcile and dependency declarations: Kubernetes, Dagster, Dropbox Cape**

| Stationary                                                                                   | Source                                                                                                                                      |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| The queue holds keys; the worker reads current state and does the difference                 | Level-triggered reconcile in Kubernetes controllers; Dagster deciding whether an asset is current                                           |
| `(pipeline, subject)` primary key; re-enqueuing a running row marks it `dirty` and it reruns | client-go workqueue's dirty / processing sets, same semantics                                                                               |
| Per-subject exponential backoff with jitter                                                  | client-go's `ItemExponentialFailureRateLimiter`                                                                                             |
| Failures recorded on result rows with their input                                            | Kubernetes `status.conditions` with `observedGeneration`                                                                                    |
| Consumers declare what they read; producers do not know who uses them                        | Kubernetes `Watches(...)`; Dagster asset `deps` with `AutomationCondition.eager()`; each Cape lambda declaring the domains it subscribes to |
| Writers report only "this aspect of this subject changed"                                    | Cape writers send a light ping without naming who handles it                                                                                |
| A periodic patrol fills gaps                                                                 | Kubernetes resync; Dagster `on_missing`; Cape's Refresh worker scanning continuously                                                        |
| Changing a setting scans and enqueues                                                        | Dagster backfills; Kubernetes list plus resync                                                                                              |
| Progress is computed                                                                         | A Kubernetes Deployment's status is computed too                                                                                            |
| Cancelling changes the desired state back; libraries can also be paused                      | Changing a Kubernetes spec. Pausing is our own addition, for stopping a large backfill without reverting settings                           |

**Execution details of PostgreSQL queues: River, Oban, graphile-worker, pg-boss, DBOS**

| Stationary                                                                                      | Source                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Leases + `SKIP LOCKED` claims + fencing tokens                                                  | River, Oban and graphile-worker all do this; Stationary uses the lighter `FOR NO KEY UPDATE`                                                                                                                                                                       |
| Enqueuing in the business transaction (transactional enqueue)                                   | River documents it as the default for reliable systems, Oban and graphile-worker advertise it, and Rails 8's Solid Queue shows the move from Redis back to database queues                                                                                         |
| A run that ignores its abort for 30 seconds is stuck and gives up its slot                      | River's stuck-job handling                                                                                                                                                                                                                                         |
| Few indexes and short claim transactions                                                        | DBOS, "Making Postgres queues scale": a queue table with frequent deletes collects dead tuples that slow query plans                                                                                                                                               |
| 5 retries, then the failure goes to the result rows until the input changes or the user retries | River defaults to 25 attempts over about 3 weeks, Sidekiq to 25 over about 20 days. Here failures are visible on result rows with one-click retry and rerun on their own when the input changes, so weeks of retries are not needed to wait out an external outage |

**Batching: AWS Lambda.** Input errors inside a batch are located by bisection, as with the Lambda event source mapping's `BisectBatchOnFunctionError`.

**Interruptions counted apart from attempts.** Both approaches are common (documentation checked 2026-11). Counted separately: Sidekiq Pro's super_fetch counts jobs recovered after a crash, three recoveries within 72 hours making a poison pill, independent of exception retries; BullMQ keeps `stalledCounter` and `maxStalledCount` (default 1) apart from `attemptsMade`. Counted together: Oban, River and Graphile Worker count on claim, so a crash uses an attempt, as do SQS receive counts and Temporal heartbeat timeouts; their defaults are much higher (River 25, Oban 20), so one crash is a small share. With only 5 attempts here, one count would blame a subject for an unrelated crash: a subject that failed 4 times and was running when the process happened to be killed would be given up without its last run, and its result row would say "interrupted" instead of the real error (a provider's 502, say), looking like an input problem. The price of the separate count is one column and a reset in each lease-releasing operation.

## Rejected alternatives

| Alternative                                             | What it offers                                                                                                                                           | Why not                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pg-boss                                                 | PostgreSQL, Bun support, a Drizzle adapter, transactional enqueue; `singletonKey` with `stately` gives "one queued while one runs"; `batchSize`, `group` | No throttling on the consumer side (throttle applies on send), and `groupConcurrency` caps each group rather than rotating, so per-provider concurrency limits cannot be expressed; under `stately` one key can have only one retrying job; `flow()` only links jobs created in the same call. Per-provider limits and breakers, per-library pause and per-space batching would still be hand-written into the claim |
| graphile-worker                                         | PostgreSQL, `job_key` dedup and replacement, merging array payloads                                                                                      | A running job is left alone and a new one created; group fairness and rate limiting are not documented                                                                                                                                                                                                                                                                                                               |
| BullMQ                                                  | The Node standard, used by Immich, and Redis is already deployed                                                                                         | Enqueuing cannot share the business transaction; state lives in Redis and needs persistence; group fairness is in the paid Pro edition                                                                                                                                                                                                                                                                               |
| DBOS                                                    | PostgreSQL, durable workflows                                                                                                                            | Re-enqueuing a dedup id that is queued or running is an error, so changes during a run are lost; a durable workflow with step checkpoints per media is heavy for hundreds of thousands of media; no official Bun support, small community                                                                                                                                                                            |
| Temporal, Hatchet, Inngest, Restate                     | Full workflow orchestration                                                                                                                              | Another service to deploy, too heavy for a self-hosted media app; derived state needs no branching, joins or compensation                                                                                                                                                                                                                                                                                            |
| Chaining the next step in completion callbacks (Immich) | Simple for a linear chain                                                                                                                                | Many entry points make downstream work stale and one output has several consumers (see "Why it is this way")                                                                                                                                                                                                                                                                                                         |
| One counter for attempts and interruptions              | One column and fewer resets                                                                                                                              | Blames subjects for unrelated crashes and records "interrupted" instead of the real error (see "Why it is this way")                                                                                                                                                                                                                                                                                                 |
| Hourly patrol                                           | Missed changes caught within the hour                                                                                                                    | Reads every subject and result row each time; on a hosted database it raised egress about thirty-fold                                                                                                                                                                                                                                                                                                                |
| `LISTEN/NOTIFY` instead of polling                      | New work starts at once                                                                                                                                  | Needs a dedicated listening connection and breaks behind transaction-mode poolers                                                                                                                                                                                                                                                                                                                                    |
| Post status as a pipeline                               | Post status computed like any other derived state                                                                                                        | Pausing a library would freeze post status, new posts would flash PENDING, and it needs its own subject type and slot. Post status stays out of the queue: `refreshPostSyncStatus` locks the post row and computes it, with the rules in its comment                                                                                                                                                                 |
| Raising every downstream change to CHANGE               | Simpler `markChanged`                                                                                                                                    | After a migration requested a BACKFILL `download` scan, every finished download queued its preview as CHANGE, and new imports waited days behind 18,000 previews. Downstream work now inherits the run's priority                                                                                                                                                                                                    |

Writing the queue in-house also keeps the door open to a later backend in Go: no engine can carry running work across languages (pg-boss and BullMQ tie the job format to the library; Temporal and DBOS have Go SDKs, but in-flight workflows resume only by replaying the same code). This queue holds only keys, so a Go worker can be written against the same table, with River still a candidate (its dedup can be limited to waiting jobs, and an advisory lock gives the same semantics).
