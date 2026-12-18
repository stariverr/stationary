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

| Path                                                                                          | Contents                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/infra/queue/pipelines.ts`                                                    | The declaration table: which aspects each pipeline reads and produces, queue name formats, lock order, the cycle check at startup                                                                                               |
| `infra/queue/changes.ts`                                                                      | `markChanged`, `requeue` (used by "retry failed"), `requestScan`                                                                                                                                                                |
| `infra/queue/store.ts`                                                                        | All SQL on `job_queue`: `enqueue`, `claim`, `claimBatch`, `fence`, `finish`, `defer`, `postpone`, `giveUp`, `advance` (scan paging), pause switch, counts; `claimPatrol` on `queue_patrol`                                      |
| `infra/queue/worker.ts`                                                                       | `QueueWorker`: polling, slots, heartbeats, timeouts and aborts, stuck-run detection, scans, patrol, drain                                                                                                                       |
| `infra/queue/runtime.ts`                                                                      | Starts the worker and the daily cleanup in either process                                                                                                                                                                       |
| `infra/queue/types.ts`                                                                        | The handler interface: results of `reconcile` / `reconcileBatch`, `recordFailure`, `scanPage`, and so on                                                                                                                        |
| `infra/queue/policy.ts`                                                                       | Constants: lease, heartbeat, retry count and backoff, timeouts, scan page size, patrol interval, priorities                                                                                                                     |
| `infra/queue/status.ts`                                                                       | Status, failure lists and "retry failed" for the jobs page                                                                                                                                                                      |
| `infra/queue/handlers.ts`                                                                     | Registry from pipeline name to handler                                                                                                                                                                                          |
| `features/ingest/download-pipeline.ts`                                                        | `download`: fetching and copying a file, error classification, failure recording and retries, shared by every subject kind                                                                                                      |
| `features/media/preview-pipeline.ts`                                                          | `preview`: opening a source and rendering, failure recording, shared by every subject kind                                                                                                                                      |
| `features/ingest/download-kinds.ts`, `features/media/preview-kinds.ts`                        | What a kind supplies to `download` or to `preview`, and the registry of each pipeline's kinds ("Subject kinds")                                                                                                                 |
| The adapters of each subject kind, next to their tables (`features/media/`, `features/post/`) | The kinds themselves, such as `features/post/inline-image-kinds.ts` for both kinds of `inline_image`; the images a post owns share theirs in `features/post/post-image-kinds.ts`, listed once in `features/post/post-images.ts` |
| `infra/queue/kinds.ts`                                                                        | Summing the failure counts and merging the failure lists of a pipeline's kinds                                                                                                                                                  |
| `features/author/avatar-pipeline.ts`                                                          | `avatar`                                                                                                                                                                                                                        |
| `features/ai/describe-pipeline.ts`, `index-pipeline.ts`, `embed-pipeline.ts`                  | `ai.describe`, `ai.index`, `ai.text` / `ai.image` (one file for both)                                                                                                                                                           |
| `features/ai/rate-limit.ts`                                                                   | Redis rate limiter and circuit breaker                                                                                                                                                                                          |
| `features/ai/embedding-spaces.ts`                                                             | Promoting and dropping embedding spaces                                                                                                                                                                                         |
| `api/jobs.ts`                                                                                 | Pipeline status, pause switch, failure list, "retry failed"                                                                                                                                                                     |
| `apps/web/app/pages/jobs.vue`, `components/jobs/`, `components/GlobalProviderNotice.vue`      | The jobs page and the provider-blocked banner                                                                                                                                                                                   |
| `docker/entrypoint.ts`                                                                        | PID 1 of the single image: forwards shutdown signals to the server and waits for it                                                                                                                                             |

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

- A pipeline with one subject kind uses its name, such as `ai.describe`.
- A pipeline with several subject kinds carries the kind, such as `download:media_original` or `preview:inline_image` ("Subject kinds"), so each kind is scanned and counted on its own while the subject id stays the id of a row of that kind's table.
- A pipeline split by embedding space carries the space row id, such as `ai.text:<space id>`, so each space fills and counts on its own. A pipeline is split by space or by kind, never both.
- A library scan has the `scan:` prefix and the library id as its subject, such as `scan:download:inline_image` or `scan:ai.text:<space id>`.

### Operations

The semantics match client-go's workqueue:

- **enqueue**: `INSERT … ON CONFLICT DO UPDATE`. On an existing row, `priority` takes the higher of the two; a row that is running is marked `dirty`. However often a subject changes, the queue holds one row for it.
- **claim**: picks rows that are due and have no lease or an expired one, locks them with `FOR NO KEY UPDATE SKIP LOCKED`, writes a lease and adds 1 to `attempts`. Expired leases are reclaimed here, so there is no sweeper. Claiming skips paused libraries and only takes queue names this version knows: the exact names of the declared kinds (`download:media_original`, …), never a pattern such as `download:%`, so a kind added in a newer version is left alone by an older worker during a rolling release. Only space pipelines match a pattern (`ai.text:_%`), since their spaces are created at runtime.
- **finish**: checks `lease_token` and deletes the row. A row marked `dirty` is released and runs again at once.
- **defer**: after a failure, sets a new `available_at` with exponential backoff and jitter, and releases the lease.
- **postpone**: when rate limited, releases the lease like `defer` but gives back the attempt this claim counted.
- **giveUp**: when retries run out, the pipeline's `recordFailure` first writes the failure to the result rows, then the queue row is deleted, then what `recordFailure` returned as changed is reported, all in one transaction. It is restartable (`restartableTransaction`), so a `recordFailure` that finds its owners moved starts the whole transaction over.

The worker runs at most 8 runs at a time, shared by all pipelines. While there is work it polls every second; after a claim that finds nothing the interval doubles up to 10 seconds, and returns to one second after a successful claim. A run that ends claims again immediately, so the work it produces does not wait for the next poll. `LISTEN/NOTIFY` is not used: new work can start up to 10 seconds late when idle, in exchange for no dedicated listening connection and no dependence on the connection pool mode.

A pipeline may declare `concurrency`, a cap on its runs inside one worker. It is only a cap and adds no slots; its runs still take places among the 8. The cap covers every subject kind of the pipeline: a cap protects a resource (the network, the memory of a render), and the work of one pipeline uses the same resource whatever it is done for.

| Pipeline   | Cap | Why                                                                                                                                                    |
| ---------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `download` | 4   | One run fetches one file and may take up to 2 hours. Uncapped, a batch of slow downloads would fill all 8 slots and starve `preview` and AI            |
| `preview`  | 2   | One render can need about 800 MiB, whether of a media or of an inline image; the cap protects the container's memory ([media.md](media.md) "Previews") |

Capped pipelines are claimed separately, up to their cap, across the queues of all their kinds. The general claim skips their rows, so queued downloads and previews do not hold free slots, and AI pipelines always keep at least 2 of the 8. Caps are per process; each replica has its own. Scan rows are not capped.

### Leases and fencing

- A lease lasts 60 seconds and is renewed every 20 seconds while the run lasts. A failed renewal aborts the run.
- The transaction that writes results calls `ctx.fence(tx, changes)` after writing the results, to confirm that the queue row's `lease_token` is still its own; the fence then reports `changes` at the run's priority. A worker whose lease expired cannot write: its transaction rolls back. Each `(pipeline, subject)` has one row and one lease, so two workers never describe the same media at once.
- **Lock order is the same everywhere: result rows first, then the run's own queue row, then the queue rows of the work that follows.** That is why `fence` comes after the result writes, and why the worker, not the pipeline, reports a run's changes: only after `fence`, or after `giveUp` or `finish` deleted the row. `markChanged` throws when called inside a run (the worker marks its runs with an `AsyncLocalStorage` scope), so a pipeline cannot report before it holds its row. When `enqueue` writes several rows it sorts them by `queueLockOrder` (a scan before its pipeline, a pipeline before the pipelines that read its output), so the order of `PIPELINES` must be the dependency order; a test enforces it. The queues of one pipeline's kinds follow the order its kinds are declared in. Under load (8 writers against 16 concurrent runs for 15 seconds), fencing before the writes produced 108 deadlocks and fencing after them produced none, with about 10 times the throughput, so there is no retry on 40P01.
- `giveUp` keeps the same order: it writes the result rows first, then deletes the queue row unless it is marked `dirty`, then reports what the failure changed. If no row was deleted the whole transaction rolls back: a `dirty` row runs again, and a lost lease does nothing.

### At least once

A crash, an expired lease or a shutdown can run the same reconcile again, so every handler is idempotent: it reads the current state first and ends at once if everything is already current.

## Pipelines

### Pipelines are named for the work

A pipeline is one kind of work, such as fetching a file or rendering previews, never one kind of owner. Whatever owns the files (a media, a post, later an author) plugs into the pipeline that does the work, so a new owner of files adds no pipeline and no second copy of fetching, rendering, failure recording, retries, scans or jobs page plumbing.

The subject of a run is the smallest thing that has one input and one result:

| Pipeline   | Subject                                            | One run                                                    |
| ---------- | -------------------------------------------------- | ---------------------------------------------------------- |
| `download` | One source row: an imported or copied file to land | Fetches or copies that one file and completes that one row |
| `preview`  | One renderable: something with one preview source  | Renders the preview sizes of that one source               |
| AI         | One media                                          | Describes, indexes or embeds that media                    |

A slow or failing file therefore holds back no other file of its media or post, backs off on its own, and is retried on its own.

### Subject kinds

A pipeline declares one or more subject kinds. A kind is a table whose rows are the pipeline's subjects; its queue is `<pipeline>:<kind>` ("Table") and its subject ids are ids in that table.

| Pipeline   | Kind             | Rows                                        |
| ---------- | ---------------- | ------------------------------------------- |
| `download` | `media_original` | Originals of a media                        |
|            | `media_caption`  | Caption files of a media                    |
|            | `media_cover`    | The cover of a media                        |
|            | `inline_image`   | Inline images of a post                     |
|            | `post_cover`     | The cover of a post                         |
| `preview`  | `media`          | Media, rendered from their cover or content |
|            | `inline_image`   | Inline images, rendered from their own file |
|            | `post_cover`     | Post covers, rendered from their own file   |

The pipeline owns the mechanism; a kind supplies only what differs:

- **`download`** owns fetching (copy first when `copy_file_id` is set, then the addresses in order, 403 tried once more), error classification, the source row states and their conditions on the addresses ([ingest.md](ingest.md) "Source row state"), `recordFailure` and retries, and sums up its kinds' failure counts and lists. Every kind's table has the source row columns. A kind supplies:
    - `prepare`, outside any transaction and with the run's abort signal: everything slow about the fetched file, such as probing an original and checking it against its declared kind, converting a caption to WebVTT, reading an image's size, uploading derived files;
    - `commit`, inside the transaction, after the owners are locked: writes the row and what belongs to the whole owner (stream summary, default audio and caption), and returns the aspects that changed. It never reports them itself;
    - `sameSource`: the condition under which a fetched file still belongs to the row, checked when it is committed. A media source row keeps its file while its `source_key` is unchanged; an inline image's `eid` never changes on a row, so the row being there is enough;
    - its owners: which to lock and refresh, and the lookup from owner ids to its rows ("Owners and sync status");
    - its queries over its own table: the rows a scan finds, and the failures the jobs page counts and lists, each named with its owner (a media and its post; an inline image's post and its place in the description).
- **`preview`** owns opening a source, rendering, writing preview rows and failure rows tied to `source_file_id` and `recipe_version`, and deciding from them which sizes need work. A kind supplies its preview source, its sizes with their profiles, its recipe version, its preview table, its owners as for `download`, the aspect that queues it, the aspect its run reports if any pipeline reads its previews (only `media.preview`), and its scan and failure queries as for `download`.

Rendering is `preview`'s `prepare`. For both pipelines, the run then opens one transaction: lock the owners, `commit`, refresh the owners' `sync_status` (for `download`; previews do not count in it), and `ctx.fence(tx, changes)` with the aspects `commit` returned, which the worker reports once the fence holds. Only the pipeline passes changes to the fence, so the lock order ("Leases and fencing") holds for every kind without each one having to get it right.

### Owners and sync status

A source row belongs to an owner whose `sync_status` sums it up ([ingest.md](ingest.md) "Source row state"): the media kinds to their media, and through it to the post; `inline_image` and `post_cover` to their post directly. A post's status sums up its active media, its inline images and its cover by the same rule.

Every transaction that writes a source row locks its owners first, in one order: the posts (`lockPosts`), then the media rows in id order with `FOR UPDATE`, then it reads each media's `post_id` again. If a media now belongs to a post that was not locked (it was bound to a post or moved in the meantime), `lockOwners` throws `OwnersMovedError`, a `RestartTransaction`: the transaction rolls back and `restartableTransaction` runs it again from the start, locking the posts it now finds. Locking that post in the old transaction would take a post after a media, the reverse of every other writer. Every transaction that locks owners runs this way, with no exception: a download's own writes, giving up on a run (`recordFailure`, followed in the same transaction by deleting the queue row and reporting what it changed), retrying failures from the jobs page (`resetFailures`), retrying sync and the media editor's repairs. Completions of two files of one media, such as the image and video of a Live Photo, therefore run one after the other, and each reads the other's committed rows when it derives what belongs to the whole media. A media without a post is serialized by its own row lock.

An owner reports its aspects once its files settle, not once per file. A media's `media.content` is reported by the transaction in which its last original or cover still `PENDING` or `IN_PROGRESS` becomes `COMPLETED` or `FAILED`, so a Live Photo or a video with an imported cover is rendered and described once, from all its files. A caption reports no media aspect: no pipeline reads captions. Inline images and post covers have no render of their owner, so each reports its own `inline_image.content` or `post_cover.content`.

A kind finds its rows from owner ids (`subjectsOf`). Every path that acts on an owner goes through it rather than passing owner ids on: moving to another library (`relocate` of the queue rows of every `download` and `preview` kind the moved posts and media own), restoring from the trash (reporting each `download` kind's `.source` and each `preview` kind's input aspect) and retrying sync (each kind's `.source`), and copying (each kind's `.source` for the copies). A run whose owner is deleted or in the trash ends without work, and scans, failure counts and failure lists skip such subjects; restoring the owner reports its rows again.

The tables of images a post owns are listed once, in `POST_IMAGES` (`features/post/post-images.ts`). Their `download` and `preview` kinds come from that list, and so do the operations each table supplies for the lifecycles of its post: deleting its rows with their previews when the post is deleted for good, pointing them at the new library when the post moves, copying them into a copied post with `copy_file_id`, and the daily sweep of rows whose post is gone. No lifecycle names these tables itself, so a table added to the list is reached by every one of them.

### Declaration table

| Pipeline           | Subject                                                                        | Reads                                                                        | Produces                                                                                                                 | Where failures are recorded                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `download`         | `media_original`, `media_caption`, `media_cover`, `inline_image`, `post_cover` | `<kind>.source` of each kind                                                 | `media.content` (once a media's originals and cover have settled), `inline_image.content`, `post_cover.content`          | On the source row itself: `status`, `last_error`, `error_kind`, `error_source_urls`, summed up into the `sync_status` of its media and post ([ingest.md](ingest.md) "Source row state") |
| `avatar`           | `author`                                                                       | `author.avatar_source`                                                       | `author.avatar_file_id`                                                                                                  | `author.avatar_error`, `avatar_error_origin`                                                                                                                                            |
| `preview`          | `media`, `inline_image`, `post_cover`                                          | `media.content`, `media.cover`; `inline_image.content`; `post_cover.content` | `media.preview` (`media_preview`, three sizes); `inline_image_preview` and `post_cover_preview`, which no pipeline reads | The preview rows' `last_error`, with the `source_file_id` and `recipe_version` it failed on                                                                                             |
| `ai.describe`      | media                                                                          | `media.preview`, `media.library`, `library.ai_config`                        | `media.description` (`asset_ai_metadata`)                                                                                | `asset_ai_metadata.last_error`, `error_input_hash`                                                                                                                                      |
| `ai.index`         | media                                                                          | `media.description`, `media.meta`, `media.library`                           | `media.search_doc` (`asset_search_document`)                                                                             | Calls no provider; logs only                                                                                                                                                            |
| `ai.text:<space>`  | media                                                                          | `media.search_doc`, `media.library`, `library.spaces`                        | `asset_embedding`                                                                                                        | `asset_embedding.last_error`, `error_input_hash`                                                                                                                                        |
| `ai.image:<space>` | media                                                                          | `media.preview`, `media.library`, `library.spaces`                           | `asset_embedding`                                                                                                        | `asset_embedding.last_error`, `error_input_hash`                                                                                                                                        |

- `ai.describe` and `ai.image` read only the large preview, never the content or cover directly.
- Every failure is stored with the input it failed on (`error_input_hash`, a preview's `source_file_id` and `recipe_version`, a source row's `error_source_urls`, `avatar_error_origin`, and so on). When the input changes, a scan picks the subject up again. A description's hash is computed from the image, model, prompt version and language; an embedding's hash is that of the search document or the image.
- The `ai.index` scan compares content hashes, so the patrol retries its failures and catches changes nobody reported. The cost is one extra group of queries per 200 media. The hash depends on tag names, sorted first.
- `media.library` means the media moved to another library. AI result rows carry their own `library_id`; when a reconcile finds it differs from the media's current library, it deletes them and rebuilds under the new library's settings. Previews do not depend on the library and are kept.

### markChanged

```ts
markChanged(tx, aspect, ids, priority);
```

- Subject aspects (`media.*`, `media_original.*`, `inline_image.*`, `author.*` and so on) belong to one subject kind, named before the dot, and the ids are rows of that kind: `media_original.source` takes the ids of the originals whose source changed, `media.content` the ids of the media whose content changed. They are enqueued directly in the queue of that kind of every pipeline that reads the aspect. `ai.text` / `ai.image` expand into one row per space the library is currently writing.
- The priority is required and given by the caller: changes reported by user actions (API, import, settings) use `Priority.CHANGE`. A run does not call `markChanged`: what it passes to `ctx.fence`, returns from `recordFailure` or returns as `changed` is reported by the worker at the run's own priority, as "Scheduling" explains.
- Library aspects (`library.*`): enqueue one scan row per pipeline that reads the aspect, with the library id as subject. A scan row is always CHANGE, whatever priority is passed; the subjects a scan finds are BACKFILL.
- Report a change only when an output **really changed**; a reconcile that finds everything current does not propagate. The exception is media previews: AI pipelines wait for them, so for the `media` kind of `preview` a final failure (`recordFailure`) and a run with nothing to do (returning `{ kind: "done", changed }`, reported in the transaction that deletes the queue row) also report `media.preview`. The other preview kinds have no reader and report nothing in these cases. Otherwise `ai.describe` and `ai.image` waiting on it would never wake.
- Every reconcile first checks its preconditions. For example, while a media is still in the `preview:media` queue, `ai.describe` ends without recording a failure; the `media.preview` reported once the preview is written queues it again.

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
- `download` classifies the error of its one file ([ingest.md](ingest.md) "Error kinds"): 400 / 403 / 404 / 410 and unreadable files fail the row at once and the run ends `done`; a retryable error leaves the row `PENDING` with its error and the run returns `retry`, backing off that file alone. CDNs sometimes return 403 briefly, so a 403 is tried once more after a few seconds within the same run. "Retry failed" resets only rows with network or internal errors; the media editor can also retry a single source.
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

| Shown              | Computed as                                                                      |
| ------------------ | -------------------------------------------------------------------------------- |
| Queued             | Rows in `job_queue` for the library and pipeline, in the queues of all its kinds |
| Running / retrying | Queued rows with a valid lease / with `attempts > 0` and no valid lease          |
| Failed             | `countFailures`: failures recorded on result rows that still apply               |
| Scanning           | A scan row of the library and pipeline exists, so queued may still grow          |

- `enqueued_at` is written only when the row is created; retries, `postpone` and re-enqueuing leave it, so it shows the real wait. The pipeline status endpoint returns the longest wait (scan rows included) and how long the provider stays blocked (`blocked_seconds`, 429 cooldowns included).
- No job history is kept; logs are the record.

### UI

- The jobs page (`jobs.vue`) shows queued, running and failed counts with reasons per library and pipeline, polling every 5 seconds, with "retry all", per-group and per-item retry, and the pause switch. A pipeline with several subject kinds is one entry; each failure names its subject and the subject's owner, such as an original of a media or an inline image of a post, and links to the owner's editor: the media editor for the media kinds, the post for inline images and post covers. Settings pages poll preview and AI progress every 2 seconds and show "paused" when paused.
- The banner (`GlobalProviderNotice.vue`) appears when the current library's provider has been blocked for at least 2 minutes, which a provider that keeps failing reaches on its third block. It reads `blocked_seconds` every 60 seconds and does not poll while the tab is hidden or the jobs page is open. Once dismissed it stays hidden until that block ends.

### Endpoints

All under `/api/internal/jobs`, checking that the library belongs to the caller and that an API token's library scope covers it:

- `GET pipelines?library_id=`: status of each pipeline, pause state, wait and block durations.
- The pause switch, with body `{ paused }`.
- `GET pipelines/:library_id/:pipeline/failures`: current failures of all the pipeline's subject kinds, grouped by error `kind`, `{ groups: [{ kind, count, retryable, item_retryable, items }] }`, largest group first. Each item carries its `subject_kind`, `subject_id` and owners (`media` with its id, type and position, `inline_image` with its id and its position in the post's description, `post` with its id, URL and title, each or null), for every pipeline including those with one kind, so a pipeline that gains a kind changes no endpoint. `limit` is the items per group; `kind` and `offset` fetch the next page of one group.
- `POST pipelines/:library_id/:pipeline/retry-failed`, with an empty body, `{ kind }` or `{ subjects: [{ subject_kind, subject_id }] }`: requeues all, one group or the named failures, only those a retry can fix. The pipeline's `retryable(kind, targeted)` decides which, with `targeted` true for named failures; a pipeline with `resetFailures` resets its own rows. See [ingest.md](ingest.md) "Repairs and views".
- `POST /api/internal/ai/media/process`: retries recorded failures and requests one scan for each of the four AI pipelines.

### Adding a subject kind

When something new owns files to fetch or images to render, add a kind to `download` or `preview` instead of a pipeline ("Pipelines are named for the work"):

1. Give its table the columns the pipeline works on: the source row columns for `download` ([ingest.md](ingest.md) "Source row state"); for `preview`, a preview table with `source_file_id`, `recipe_version`, `file_id`, `width`, `height` and `last_error`, one row per size.
2. Declare the kind under the pipeline in `PIPELINES`, with its input aspect (`<kind>.source` for `download`) and what it produces.
3. Write its adapter next to its table ("Subject kinds"): `prepare`, `commit`, its owners with `subjectsOf`, and how the jobs page names a failure.
4. Give its table partial indexes on the conditions scans and counts filter on, keyed by owner: the rows needing work and the failed rows. Media source tables have no `library_id`; their scans and counts join `media` for the library and for whether it is live.
5. Make every writer of its sources report `<kind>.source` for the rows it wrote. Owner lifecycles (hard delete, library move, restore, retry, copy) reach its rows through `subjectsOf` ([delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)). A table of images a post owns is one more `postImageKinds` spec in `POST_IMAGES` ("Owners and sync status"), which gives it the kinds and the lifecycle operations together; register its table in the delete registry (`infra/delete/registry.ts`).
6. When the release renames or splits queues, convert the old rows in the release migration: `job_queue` holds only keys, so a rename is an `UPDATE` and a split expands each row into the new subjects with the same priority and `enqueued_at`. Rows of a queue name no version knows are never claimed and would stay forever.

### Adding a pipeline

A new pipeline is a new kind of work. Check first that the work is not fetching or rendering, which are kinds of `download` and `preview`.

1. Declare it in `PIPELINES` in `pipelines.ts`: subject, aspects read and produced, placed in dependency order (pipelines that read its output come after it). Add any new aspect to `Aspect`.
2. Implement the handler (`types.ts`):
    - `reconcile`: read the current state and do only the difference. In the transaction that writes results, write first, then call `ctx.fence(tx, changes)` with the produced aspects that really changed. Never call `markChanged` in a run; it throws.
    - `recordFailure`: write the failure and its input to the result rows, and return what that changed, if anything. If the result rows have nowhere to record a failure, add the columns first.
    - `scanPage`: page through subjects by id and return only those that need work and whose failure does not apply to the current input.
    - `countFailures`, `listFailures`: for the jobs page. `listFailures` may set `kind` on each failure (the page groups by it), and for media subjects also `media` and `post` (via `features/media/failure-subject.ts`); a pipeline without classification leaves `kind` unset. Add the subject id when sorting by time so paging is stable. The jobs page (every 5 seconds) and the banner (every 60 seconds) compute `countFailures` for every pipeline, so it must use an index: failed rows are few, so give the failure condition a partial index (such as `media_preview_failed_idx`) instead of scanning the table.
    - A classifying pipeline also implements `retryable(kind, targeted)`: whether a bulk retry (`targeted` false) or a named retry can get past that kind of failure. Without it, everything is retryable. If a retry must change the result rows first, implement `resetFailures` too.
    - Optional: `maxAttempts`, `timeoutMs`, `blockedMs`, `patrol`, `settled`.
3. Register it in `handlers.ts`.
4. Make every writer that changes its inputs call `markChanged` in its own transaction.
5. Add tests and run the commands under "Tests". A new pipeline can be rolled out gradually, since old versions only claim queue names they know. When a pipeline is removed, delete the rows it left in `job_queue` as part of the release.

### Tests

- `bun run --cwd apps/server test:unit`: unit tests, including `tests/queue-pipelines.test.ts` (declaration table, lock order) and `tests/queue-failures.test.ts`.
- `bun run --cwd apps/server test:db`: adds tests on a real PostgreSQL (claiming, fencing, interruptions, pausing, the embedding pipelines and more). `tests/pipeline-kinds-db.test.ts`, `tests/inline-image-kinds-db.test.ts` and `tests/post-cover-db.test.ts` run real downloads and renders per subject kind against a local HTTP server that stands in for the source and for S3. It needs a test database with the `vector`, `pg_trgm` and `unaccent` extensions, with `DB_URL` pointing at it. CI runs this set against a PostgreSQL service container.

## Accepted costs

These costs are accepted on purpose, or are problems not yet met with a single replica and few users. Change them only when needed, after confirming the problem really occurs.

**Failures and retries**

- **No automatic recovery after a long outage.** A failure that used up its attempts records its input, and the patrol leaves it; the user has to "retry failed". While the circuit is open rows are postponed without using attempts, so this mostly affects the few subjects that failed before the breaker opened, and subjects failing on configuration or auth errors.
- **A poison pill can take running neighbours with it.** When the worker crashes, every row running in that process records an interruption, and after 5 in a row they are all recorded as rejected input; "retry failed" recovers them. Running rows with interruptions alone used to prevent this, but made claiming much more complex while repeated crashes are rare, so it was removed; only batching still keeps them apart.
- **`ai.index` and scan failures are only logged.** Neither has a result row to record a failure on. `ai.index` calls no provider, so a failure there is a bug and the patrol retries it; a failing scan usually means the database is in trouble and the whole app shows errors. Extra columns and endpoints for them are not worth it.

**Scheduling**

- **All pipelines share 8 slots.** `download` takes at most 4 and `preview` at most 2, leaving AI pipelines at least 2. The caps were estimated from a single run's time and memory, not measured under real load.
- **One queue row per file.** A Zhihu answer with 60 inline images queues 60 `download` rows and 60 `preview` rows, each claimed and fenced on its own. A run per file is what lets one file fail, back off and be retried alone; the claim costs are those of any other row.
- **Kinds share a cap first come, first served.** Within `download` or `preview`, rows of every kind are claimed by priority and wait time only, so the 60 images of one answer can hold the 4 download places ahead of a video imported a moment later. Add rotation between kinds if this is ever seen to matter.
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
- **Avatars as a `download` kind.** The `avatar` pipeline is a second, smaller way of fetching a file: it has no address fallback, no 403 retry and no error kinds. An `author_avatar` table with the source row columns becomes a kind of `download`, the avatar columns on `author` and the `avatar` pipeline go, and `ingest.md` "Avatars" describes the result.
- **Copying a post or media to another library**: create post and media rows in the target library, then report `<kind>.source` for the source rows they got. Files are owned one-to-one today, so copying means copying files, which becomes an operation for large amounts; with shared file references ([delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)) it would be one synchronous request.
- **Round-robin between libraries, slots per provider, notifications, metrics and alerts**: see "Accepted costs"; built when needed.
- **Pushed progress.** Clients poll today; if needed, `finish` can `NOTIFY` into server-sent events.

## Why it is this way

The design was settled in 2026-10 after looking at the systems below. Their behaviour is as their documentation and source showed at the time, not checked since.

**A comparable product: Immich (self-hosted photos with AI search)**

|                      | Immich                                                                                                                                    | Stationary                                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Execution            | BullMQ (Redis), one queue per kind of work: thumbnails, CLIP search, faces, OCR, transcoding                                              | One `job_queue` table in PostgreSQL, one queue name per pipeline (per subject kind, or per space for embeddings)                 |
| How next steps start | A central switch in `JobService.onDone`: a finished thumbnail queues search, faces and OCR. Enqueuing is outside the business transaction | Upstream reports only which aspect changed; the declaration table decides who follows; enqueuing shares the business transaction |
| State                | One `asset_job_status` row per asset with completion times; "missing" queries empty times, "all" adds `force`                             | Result rows record provenance and the input of their failure; the desired state is computed, with no separate completion times   |
| UI                   | Running, waiting and failed counts per queue, "missing / all" buttons, no per-operation job records                                       | Per library × pipeline, progress as coverage; no job history either                                                              |

Stationary copies Immich's UI and its "fill in what is missing" idea, but not its chaining in completion callbacks. Many entry points make downstream work stale (tag edits, info edits, replaced files, library moves, restores from the trash) and none of them is "the previous step finished"; and one output has several consumers (a new cover means a new description and new image vectors in every space). Chaining in callbacks would mean revisiting every upstream for each new pipeline.

**Pipelines named for the work (settled 2026-12).** Until then `download` and `preview` served media only, with one run per media, and `avatar` fetched avatars its own way. Inline images and post covers ([content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图") would have added `inline_image.download` and `inline_image.preview`: a third and a fourth copy of fetching, rendering, failure recording, retries, scans and failure lists, and two more caps that had to share the network and render memory with the media pipelines. Every such problem came from one choice, cutting pipelines by owner, so the cut moved to the work, as in Immich, whose thumbnail queue serves every asset. The subject became the smallest unit with one input and one result, which also ended a media's files waiting on each other inside one run, and failures counted per media while they happen per file. Splitting a kind's work into `prepare` and `commit`, with the pipeline the only one to pass changes to the fence, came from the review of this design: the media code of the time reported `media.content` before `fence` (`settleAfterOriginalChange`, and the preview's `recordFailure`), against the lock order, and per-file runs would have multiplied the chances for that to deadlock.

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

| Alternative                                                                                                          | What it offers                                                                                                                                           | Why not                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pg-boss                                                                                                              | PostgreSQL, Bun support, a Drizzle adapter, transactional enqueue; `singletonKey` with `stately` gives "one queued while one runs"; `batchSize`, `group` | No throttling on the consumer side (throttle applies on send), and `groupConcurrency` caps each group rather than rotating, so per-provider concurrency limits cannot be expressed; under `stately` one key can have only one retrying job; `flow()` only links jobs created in the same call. Per-provider limits and breakers, per-library pause and per-space batching would still be hand-written into the claim |
| graphile-worker                                                                                                      | PostgreSQL, `job_key` dedup and replacement, merging array payloads                                                                                      | A running job is left alone and a new one created; group fairness and rate limiting are not documented                                                                                                                                                                                                                                                                                                               |
| BullMQ                                                                                                               | The Node standard, used by Immich, and Redis is already deployed                                                                                         | Enqueuing cannot share the business transaction; state lives in Redis and needs persistence; group fairness is in the paid Pro edition                                                                                                                                                                                                                                                                               |
| DBOS                                                                                                                 | PostgreSQL, durable workflows                                                                                                                            | Re-enqueuing a dedup id that is queued or running is an error, so changes during a run are lost; a durable workflow with step checkpoints per media is heavy for hundreds of thousands of media; no official Bun support, small community                                                                                                                                                                            |
| Temporal, Hatchet, Inngest, Restate                                                                                  | Full workflow orchestration                                                                                                                              | Another service to deploy, too heavy for a self-hosted media app; derived state needs no branching, joins or compensation                                                                                                                                                                                                                                                                                            |
| Chaining the next step in completion callbacks (Immich)                                                              | Simple for a linear chain                                                                                                                                | Many entry points make downstream work stale and one output has several consumers (see "Why it is this way")                                                                                                                                                                                                                                                                                                         |
| One counter for attempts and interruptions                                                                           | One column and fewer resets                                                                                                                              | Blames subjects for unrelated crashes and records "interrupted" instead of the real error (see "Why it is this way")                                                                                                                                                                                                                                                                                                 |
| Hourly patrol                                                                                                        | Missed changes caught within the hour                                                                                                                    | Reads every subject and result row each time; on a hosted database it raised egress about thirty-fold                                                                                                                                                                                                                                                                                                                |
| `LISTEN/NOTIFY` instead of polling                                                                                   | New work starts at once                                                                                                                                  | Needs a dedicated listening connection and breaks behind transaction-mode poolers                                                                                                                                                                                                                                                                                                                                    |
| Post status as a pipeline                                                                                            | Post status computed like any other derived state                                                                                                        | Pausing a library would freeze post status, new posts would flash PENDING, and it needs its own subject type and slot. Post status stays out of the queue: `refreshPostSyncStatus` locks the post row and computes it, with the rules in its comment                                                                                                                                                                 |
| Raising every downstream change to CHANGE                                                                            | Simpler `markChanged`                                                                                                                                    | After a migration requested a BACKFILL `download` scan, every finished download queued its preview as CHANGE, and new imports waited days behind 18,000 previews. Downstream work now inherits the run's priority                                                                                                                                                                                                    |
| One pipeline per owner of files (`inline_image.download`, `inline_image.preview` beside `download` and `preview`)    | Each pipeline is written for one table, with no kind adapters                                                                                            | Every owner repeats fetching, rendering, failure recording, retries, scans and failure lists, and every new pipeline needs its cap shared with the others by hand ("Pipelines named for the work" under "Why it is this way")                                                                                                                                                                                        |
| Caps shared by resource groups across pipelines                                                                      | Keeps one pipeline per owner while protecting the network and render memory                                                                              | A second mechanism beside caps, needed only because the work was cut by owner; with the work cut by kind of work, one cap per pipeline already covers its resource                                                                                                                                                                                                                                                   |
| One run per media fetching all its files                                                                             | One subject per media, as for previews and AI                                                                                                            | A slow original holds back the cover, one file's retryable error retries the whole media, and a failure can only be recorded on every file still waiting                                                                                                                                                                                                                                                             |
| The kind inside `subject_id` (`inline_image:<id>`) with one queue per pipeline                                       | One queue name per pipeline                                                                                                                              | Each kind would no longer be scanned and counted on its own, and every reader of `subject_id` would parse it; the kind in the queue name follows the per-space queues already there                                                                                                                                                                                                                                  |
| One `source` table for every file to fetch, referenced by originals, captions, covers, inline images and post covers | Source row columns declared once                                                                                                                         | Every composition, playback and status query gains a join, and each role's own columns and constraints (`declared_kind`, `origin`, `language`) stay on the role table anyway; one set of columns per kind table with one adapter gives the same single mechanism                                                                                                                                                     |

Writing the queue in-house also keeps the door open to a later backend in Go: no engine can carry running work across languages (pg-boss and BullMQ tie the job format to the library; Temporal and DBOS have Go SDKs, but in-flight workflows resume only by replaying the same code). This queue holds only keys, so a Go worker can be written against the same table, with River still a candidate (its dedup can be limited to waiting jobs, and an advisory lock gives the same semantics).
