# System Design & Database Specifications

> [简体中文](./system_design.zh-Hans.md)

This document details the business domain relationships, database design guidelines, dual-view UI rendering mechanisms, and multitenant permission layouts used in Stationary.

---

## 1. Database Design Guidelines

To guarantee high-throughput, low-latency, and horizontal scalability during concurrent sync pipelines, all tables follow these architectural database rules:

### 1.1 snake_case Naming

- All table names and column names must strictly follow **`snake_case`**. For example: `avatar_file_id`, `create_time`, and `sort_order`.
- _Note_: Tables created natively by Better Auth (e.g., `better_user`, `better_session`) follow Better Auth's default formatting, but all custom business fields and new tables must use `snake_case`.

### 1.2 Foreign-Key-Free Design (No Physical FKs)

- **Rule**: Do not declare physical foreign key constraints (`.references()`) in Drizzle schema definitions.
- **Why**: Physical foreign keys can trigger lock contention and cascade blocks under high-concurrency writes and make database partitioning or horizontal scaling difficult.
- **Implementation**: Relationships are treated as **logical associations** handled entirely in the application layer. These relations are declared via Drizzle's `defineRelations` in `relations.ts` to allow type safety and relational `with` queries at the API layer.

---

## 2. Core Model Relationships

The schema is divided into three layers: **Content layer**, **Physical asset layer**, and **Multitenant layout**.

```mermaid
erDiagram
    User ||--o{ Library : "owns"
    User ||--o{ UserGroupMember : "member_of"
    UserGroup ||--o{ UserGroupMember : "has"
    Library ||--o{ Post : "contains"
    Library ||--o{ Media : "contains"
    Author ||--o{ Post : "writes"
    Post ||--o{ Media : "has"
    Media ||--o{ MediaOriginal : "has"
    Media ||--o| MediaCover : "has"
    Media ||--o{ MediaPreview : "has"
    Media ||--o{ MediaCaption : "has"
    Media ||--o{ MediaLyrics : "has"
    MediaOriginal ||--o| AvFile : "described by"
    AvFile ||--o{ AvStream : "contains"
    User ||--o{ Rating : "rates"
    Post ||--o{ Rating : "rated by"
    Media ||--o{ Rating : "rated by"
    User ||--o{ Note : "writes"
    Post ||--o{ Note : "has"
    Media ||--o{ Note : "has"
```

### 2.1 Content Layer

- **Author**: Platform-wide unique profile (using the compound index of `library_id` + `platform` + `eid`). Stores nickname, signature, platform, and a reference to their avatar file (`avatar_file_id`).
- **Post**: Belongs to a specific `Library`. Functions as the container for posts synced from social sites, keeping records of platform `eid`, titles, description, tags, and original publishing date (`published_time`).
- **Media**: Belongs to a specific `Post` or floats as an independent asset (`post_id` is null). Stores stable external identity `eid`, title, description, ordering (`sort_order`), type (IMAGE, VIDEO, LIVE_PHOTO, AUDIO, PDF), and publication time. It also keeps the displayed size and duration probed from its originals. Media stores no file URLs; its files are reached through the asset tables in 2.2.
- **Relations between posts**: quotes, replies, borrowed media, Zhihu questions and answers, and context posts shown only inside other posts are specified in [content_model.zh-Hans.md](./content_model.zh-Hans.md) (Chinese).
- **Rating**: A user's own 1–5 stars on a post or media item, keyed by `(user_id, target_type, target_id)`. Each user sees only their own; see [content_model.zh-Hans.md](./content_model.zh-Hans.md) section 5.4 (Chinese).
- **Note**: Plain text that members who can edit write on a post or media item, attached by `(target_type, target_id)`; an item can have several. Everyone who can see the item sees them, and their text is searched as the item's. `created_by` and `updated_by` are cleared when the user is deleted and the note stays. See [content_model.zh-Hans.md](./content_model.zh-Hans.md) section 5.5 (Chinese).

### 2.2 Asset & Storage Layer (`File` and the media asset tables)

Each media's files hang off a few tables, one per role. [media_refactor.zh-Hans.md](./media_refactor.zh-Hans.md) section 3 has the full definitions.

- **File**: Points to physical file locations on S3. Uses a UUID as primary key, tracking an optional audit hash, `size`, `mime_type`, `path` (the globally unique S3 object key), and `bucket`. A File is never shared: each original, cover, preview, caption or lyrics file, author avatar, library cover, and draft upload gets its own. Dimensions, duration, and codecs live on `media`, `av_file` and `av_stream`, not on File.
- **media_original**: What the user uploaded or the import fetched, never modified. An imported original carries `source_urls` (its download addresses, tried in order) and its stable `source_key`, plus the kind the import declares; `status` turns `COMPLETED` once it is downloaded and probed. Which originals a type needs (one image, one video plus extra audio files, and so on) is checked by the application layer.
- **media_cover**: At most one per media, for VIDEO, AUDIO and PDF only: a user upload, or a platform cover downloaded from `source_urls`.
- **media_preview**: The AVIF previews the `preview` pipeline renders, one row per `size` (`SMALL`, `MEDIUM`, `LARGE`). A row records the file it was rendered from (`source_file_id`) and the `recipe_version`, and holds either the result or the final failure (`last_error`).
- **av_file / av_stream**: Container facts and streams of an audio or video original, read by the playback assembly (HLS and DASH).
- **media_caption / media_lyrics**: Captions (served as WebVTT) and lyrics (served as LRC) of audio and video media, either from a file (`FILE`) or extracted from an original (`EMBEDDED`).
- **File & deletion rule**: These rows are hard deleted when their asset is removed or replaced, and the files they own are marked `DELETED` in the same transaction. Physical S3 deletion is performed later by the purge worker.

---

## 3. Lifecycle & Deletion Policies

When database foreign keys are disabled, the application layer must enforce referential integrity and handle deletes explicitly.

### 3.1 The Recycle Bin and Deletion Are Different

`Post` and `Media` have three states, set by two columns:

| State              | `recycle_time` | `delete_status` | What the user sees                       | Assets and files     |
| ------------------ | -------------- | --------------- | ---------------------------------------- | -------------------- |
| Live               | `NULL`         | `ACTIVE`        | Listed                                   | Kept                 |
| In the recycle bin | set            | `ACTIVE`        | Only in the recycle bin; can be restored | All kept, untouched  |
| Deleted            | —              | `DELETED`       | Nowhere; cannot be restored              | Released (see below) |

- **Move to the recycle bin** (`trash`): sets `recycle_time` on the post and its media. Tags, asset rows, files and AI data stay, so a `restore` only clears `recycle_time`.
- **Delete** (`delete` of one item, deleting from the recycle bin, or emptying it):
    - Sets `delete_status = DELETED` and `delete_time`, on the post's media too.
    - In the same transaction it removes tag links, ratings, notes, AI data and the media's asset rows (2.2), and marks the `File` rows they own `DELETED`.
    - An item does not have to be in the recycle bin first.
    - `Post` and `Media` rows are never removed; they stay as history.
- **File cleanup** (`startDailyCleanup`):
    1. The worker runtime runs a daily cleanup in-process, once on startup and then every 24 hours, in every deployment. Besides expired files, it deletes uploads left `PENDING` for more than 2 hours and `CANDIDATE` tags that no post, media or alias points at. There is no HTTP trigger.
    2. It fetches `File` rows that have been `DELETED` for more than 30 days, deletes each S3 object and then its row. A file that fails is logged and retried on the next run. A File is never reused by another record.
    3. With several replicas, each runs the cleanup without a lock. Every step deletes only rows that match its condition, and a row another replica already removed is not found again, so a repeated run has no side effect.

### 3.2 Re-import

A sync program may send the same content again. A post's identity is `(library_id, source, eid)`: each library keeps its own copy of a source item, and holds at most one post that is not deleted (`post_library_source_eid_active_unique`, which constrains `ACTIVE` rows only). When a post is imported again:

- **A live post**: its metadata is updated. Fields the user edited keep the user's values.
- **A post in the recycle bin**: it is restored and then updated as usual. Media the import still lists are restored with it.
- **A deleted post**: it stays as history. The import creates a new post and downloads all of its media again.
- **Media** follow the same rule: a deleted media, or one the source dropped and later lists again, comes back as a new media as long as the import lists it. Media the source no longer lists are deleted.

Deleting therefore removes content only for now: if the source still has it, the next sync brings it back.

Moving a post to a library that already has a post for the same source item is rejected.

### 3.3 Library Deletion Policy

To prevent accidental deletion, non-empty libraries (`Library`) do not support direct deletes.

- **Pre-deletion Check**: Before deleting a `Library` record, the system verifies that there are no `Post` or `Media` items belonging to it, including recycled ones.
- **Validation**: The deletion is rejected if any content remains under the library. The library can only be deleted when completely empty.

---

## 4. Dual-View UI Mechanism

The user interface supports two primary data viewing flows:

### 4.1 Board View (Post List)

- Focuses on the `Post` unit. Every card renders a Post item, using the media item with `sort_order = 0` as the card's thumbnail cover.
- Displays author info, post titles, tags, and local publishing times.

### 4.2 All Pins View (Media List)

- Focuses on the individual `Media` file. Users can browse images and videos directly. Two display modes are supported:

| Display Mode     | SQL Filter Logic                                     | Rendering Output                                                                                                                                                                                                        |
| :--------------- | :--------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Flat Mode**    | No special filter (lists all `Media` items)          | Renders every image and video as an independent card. Ideal for granular asset search.                                                                                                                                  |
| **Stacked Mode** | `or(isNull(Media.post_id), eq(Media.sort_order, 0))` | Folds media assets belonging to the same post. Shows only independent files and the **first media (`sort_order = 0`)** of posts, displaying an overlay badge (e.g., `+5`) indicating other assets are grouped under it. |

---

## 5. Multitenancy & Sharing (User Group & Library)

The system supports group collaboration using fine-grained permissions. Ownership (who holds and pays for resources such as AI providers) is separate from access; see [ownership_and_teams.md](ownership_and_teams.md), including the planned team model.

### 5.1 Resource Entity

- **Library**: The physical isolation boundary for assets. All posts and media files must specify their parent `library_id` on creation.

### 5.2 Group Sharing & Access Control

- Users can create their own `Library` instances and build `UserGroup` teams.
- Library shares can be configured via two tables:
    1. **User-level sharing (`LibraryUserAccess`)**: Grants specific view or edit access to a single `User`.
    2. **Group-level sharing (`LibraryGroupAccess`)**: Grants access to all members of a `UserGroup`.
- **Access Roles**:
    - `VIEWER`: Read-only access to browse and retrieve assets.
    - `EDITOR`: Read and write access to upload, move, or edit posts and media.
    - `ADMIN`: Full administrative control, including library deletion and permission management.

---

## 6. Background Job Queue

Background work (downloads, covers, avatars, AI descriptions, search documents and vectors) runs on a reconcile queue kept in PostgreSQL (`job_queue`) and an in-process `QueueWorker`. There is no message broker; Redis is only used to share AI provider rate limits. Code lives in `apps/server/src/infra/queue`; the full design, its tradeoffs and what is not built yet are in [job_queue.zh-Hans.md](./job_queue.zh-Hans.md) (Chinese).

```mermaid
flowchart TD
    A[API / ingest / settings] -->|markChanged in the same transaction| B[(job_queue)]
    P[Hourly patrol / library scans] -->|enqueue missing work| B
    W[QueueWorker] -->|claim FOR NO KEY UPDATE SKIP LOCKED| B
    W -->|reconcile subject| H[Pipeline handler]
    H -->|write results, then fence and settle| B
```

### 6.1 Data Model

- **One row per (queue, subject)**: a queue is a pipeline (`download`, `avatar`, `cover`, `ai.describe`, `ai.index`, `ai.text`, `ai.image`), optionally per embedding space, plus a `scan:` queue per library. Enqueuing an existing row merges into it; a row that is running is marked `dirty` and reruns once the current run settles.
- **Pipelines reconcile, they do not replay commands**: each handler reads the subject's current state and brings its outputs up to date. Writers only report which aspect of a subject changed (`markChanged`), and `infra/queue/pipelines.ts` maps aspects to the pipelines that read them.
- **Results live on the result rows**: failures and the input they happened on are stored next to the outputs (for example `track.last_error`, `asset_embedding.last_error` and `error_input_hash`). A queue row is deleted when its run finishes.

### 6.2 Execution and Safety

1. **Claiming**: due rows are leased with `FOR NO KEY UPDATE SKIP LOCKED`, highest priority first (changes before backfills), skipping libraries the user paused. The worker polls every second; expired leases are reclaimed by the same claim, so there is no sweeper.
2. **Leases and fencing**: a 60-second lease is renewed every 20 seconds. Results are written first and the queue row is fenced afterwards, so a worker that lost its lease cannot commit. All writers lock result rows before queue rows.
3. **Retries**: failed runs back off exponentially with jitter (5 s × 4ⁿ, at most 300 s) for 5 attempts by default, then the failure is recorded on the result rows. Rate-limited runs are postponed without using an attempt. Inputs a provider rejects are not retried until they change.
4. **At-least-once**: a run can be repeated after a crash, so handlers must be idempotent.
5. **Patrol and scans**: on start and every hour each library gets a scan per pipeline, which pages through its media and queues what is missing or stale.

### 6.3 Preview Generation

The `preview` pipeline renders each media's previews ([media_refactor.zh-Hans.md](./media_refactor.zh-Hans.md) section 5 has the details):

- **Source**: VIDEO uses its cover, or a frame of the video; AUDIO uses its cover, or gets no preview; PDF uses its cover, or its first page; IMAGE and LIVE_PHOTO use the image original.
- **Current previews are not rendered again**: A `media_preview` row is current while its `source_file_id` is the media's current preview source and its `recipe_version` is the current recipe. A change to the cover or originals deletes the media's previews and queues the pipeline; raising the recipe version makes every row stale.
- **Failures**: A failure on the current source and recipe is stored in `last_error`. Library scans skip it; a change or an explicit requeue retries it.
- **Regenerating a library**: `POST /api/internal/library/:id/preview-jobs` queues the library; with `force` it first deletes all of the library's previews so every one is rendered again.
