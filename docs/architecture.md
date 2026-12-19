# Architecture

> [简体中文](./architecture.zh-Hans.md)

How Stationary is put together: the processes, the stores, the data model, the lifecycle of content and who may see it. Each part links to the document that covers it in depth.

- **Governs**: the shape of the whole system. `apps/server/src/db/schema`, `relations.ts`, the trash and cleanup code (`features/trash`, `features/cleanup`), library access (`features/library/access.ts`).
- **Read before**: adding a table, a process, a store or a client; changing how content is deleted, restored or shared.
- **Not covered**: the media tables and playback ([media.md](media.md)), how imports are saved and downloaded ([ingest.md](ingest.md)), the job queue ([job_queue.md](job_queue.md)), search ([search.md](search.md)), relations between posts, notes, ratings and the planned access model ([content_model.zh-Hans.md](content_model.zh-Hans.md)), ownership and teams ([ownership_and_teams.md](ownership_and_teams.md)), deployment ([deployment.md](deployment.md)).

## Components

```mermaid
flowchart LR
    subgraph Clients
        W[Web browser]
        F[Flutter app]
        S[Sync script / API token]
    end
    subgraph Stationary
        C[Caddy :4000]
        N[Nuxt web :3000]
        A[Hono server :9400]
        Q[Queue worker]
    end
    P[(PostgreSQL<br/>pgvector, pg_trgm, unaccent)]
    R[(Redis)]
    O[(S3-compatible storage)]
    W --> C
    F --> C
    S --> C
    C -->|/api| A
    C -->|everything else| N
    N -->|SSR requests| A
    A --> P
    Q --> P
    A --> R
    Q --> R
    A --> O
    Q --> O
    W -.->|files, signed URLs| O
    F -.->|files, signed URLs| O
```

| Part                | What it does                                                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`       | Bun + Hono + Drizzle. The internal API for the clients (`/api/internal`), the public API for sync programs (`/api/v1`, [external_api.contract.md](external_api.contract.md)), auth (Better Auth)     |
| Queue worker        | Downloads, avatars, previews, AI descriptions, search documents and embeddings, plus the daily cleanup. Runs inside the server process (`SERVER_ROLE=all`) or on its own (`src/worker.ts`)           |
| `apps/web`          | Nuxt with server-side rendering, Vue 3, Tailwind CSS v4. Its design system is in [DESIGN.md](../DESIGN.md)                                                                                           |
| `apps/flutter`      | iOS, Android, macOS, Windows and Linux. Follows the web client's features; signs in through the system browser                                                                                       |
| `apps/apple`        | Native SwiftUI client. Paused: it does not follow server changes                                                                                                                                     |
| `packages/markdown` | `@stationary/markdown`: the comark options, math plugin and `inline:` rule for Markdown descriptions, shared by the server and the web so both read the same text the same way                       |
| PostgreSQL          | The one durable store: all records, the job queue, search documents and vectors                                                                                                                      |
| Redis               | State that may be lost: AI provider rate limits and circuit breakers, sign-in rate limits, short-lived caches (query vectors, rerank scores, packaging indexes)                                      |
| S3                  | Every file. Clients read files straight from storage or a CDN through signed URLs; only just-in-time packaged video segments pass through the server ([media.md](media.md) "Just-in-time packaging") |

The single Docker image runs Caddy, Nuxt and the server (with its worker) in one container; the Helm chart runs web, server and worker as separate Deployments. [deployment.md](deployment.md) covers both.

## Data model

```mermaid
erDiagram
    User ||--o{ Library : "owns"
    User ||--o{ UserGroupMember : "member of"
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
    Post ||--o{ Note : "has"
    Media ||--o{ Note : "has"
```

**Content**

- **Library**: the boundary for content and access. Every post, media, author and tag belongs to exactly one library.
- **Author**: a platform account, unique per `(library_id, platform, eid)`, with nickname, signature and avatar.
- **Post**: one item saved from a platform: `source` (the platform), `eid` (its id there), `kind` (post, question, answer or article), title, description with its `format` (plain text or Markdown), tags, `published_time` and the URL of the original page.
- **Media**: one image, video, Live Photo, audio file or PDF. It belongs to a post, or stands alone (`post_id` is null), which is a normal state, not an orphan. It holds its type, title, description, position in the post (`sort_order`), and the display size and duration probed from its originals. It holds no file addresses: its files hang off the asset tables.
- **Tag**: per library, with aliases; a post or media links to tags with the source of each link (user or importer).
- **Rating** and **Note**: a user's own 1–5 stars, and plain-text notes that editors write on a post or media. Relations between posts (quotes, replies, threads, questions and answers), collections, annotations and the planned access model are in [content_model.zh-Hans.md](content_model.zh-Hans.md).

**Assets.** A `File` row points at one object in S3 (`bucket`, `path`, `size`, `mime_type`, an optional hash). A File is never shared: each original, cover, preview, caption, lyrics file, avatar, library cover and draft upload owns its own. A media's files hang off one table per role (`media_original`, `media_cover`, `media_preview`, `media_caption`, `media_lyrics`, with `av_file` and `av_stream` describing audio and video originals); [media.md](media.md) defines them. The inline images of a post's Markdown description are not media: they are `inline_image` rows with their `inline_image_preview` renditions ([content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图").

**Identity**

| Record           | Identity                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| Post             | `(library_id, source, eid)`, at most one row that is not deleted (`post_library_source_eid_active_unique`) |
| Media in a post  | `(post_id, source, eid)` among live rows                                                                   |
| Media on its own | `(library_id, source, eid)` among live rows                                                                |
| Author           | `(library_id, platform, eid)`                                                                              |
| Inline image     | `(post_id, eid)`                                                                                           |

`eid` is never empty once stored. A sync program sends a stable id for every post and media; a request without one is rejected rather than given a random id, which would duplicate the item on the next sync. A media uploaded by hand takes its own UUIDv7 as its `eid`. `sort_order` is only the display order and never identifies a media.

## Database rules

- Table and column names are snake_case. The tables Better Auth creates (`better_user`, `better_session` and so on) keep Better Auth's naming.
- There are no physical foreign keys and no database cascades. Relations are declared with Drizzle's `defineRelations` in `relations.ts` for typed queries only. The application checks the parent and its library before it writes, deletes what depends on a record itself, and background scans find what slipped through.
- Every table states who deletes its rows, when, and what goes with them. A planned unified deletion engine is designed in [delete_engine.zh-Hans.md](delete_engine.zh-Hans.md).
- A transaction never calls S3, HTTP or a queue outside the database. It commits the state; a background job does the external work, and treats an object that is already gone as success.

## Lifecycle

### The recycle bin and deletion

Posts and media have three states, set by two columns:

| State              | `recycle_time` | `delete_status` | What the user sees                       | Assets and files     |
| ------------------ | -------------- | --------------- | ---------------------------------------- | -------------------- |
| Live               | `NULL`         | `ACTIVE`        | Listed                                   | Kept                 |
| In the recycle bin | set            | `ACTIVE`        | Only in the recycle bin; can be restored | All kept, untouched  |
| Deleted            | —              | `DELETED`       | Nowhere; cannot be restored              | Released (see below) |

- **Trash** sets `recycle_time` on the post and its media. Tags, asset rows, files and AI data stay, so **restore** only clears it.
- **Delete** (one item, from the recycle bin, or emptying it) sets `delete_status = DELETED` and `delete_time`, on the post's media too. In the same transaction it removes tag links, ratings, notes, AI data and the media's asset rows, and marks the File rows they own `DELETED`. An item need not be in the recycle bin first. Post and media rows themselves stay as history.
- **File cleanup** (`startDailyCleanup`) runs in the worker process on startup and every 24 hours. It deletes the S3 object and then the row of every File that has been `DELETED` for more than 30 days, uploads left `PENDING` for more than 2 hours, and candidate tags nothing links to. A file that fails is logged and tried again next time. Several replicas may run it at once: each step deletes only rows that still match its condition, so a repeated run does nothing.

### Importing again

A sync program may send the same item again ([ingest.md](ingest.md) has the full flow):

- **A live post** is updated. Fields the user edited keep the user's values.
- **A post in the recycle bin** is restored and then updated; media the import still lists are restored with it.
- **A deleted post** stays as history; the import creates a new post and downloads its media again.
- **Media** follow the same rule. Media the source no longer lists are deleted.

Deleting therefore removes content only for now: if the source still has it, the next sync brings it back. Moving a post into a library that already holds a post for the same source item is rejected.

### Deleting a library

A library can be deleted only when it is empty, recycled posts and media included. This keeps one click from removing a whole archive.

## Access

- Users create libraries and user groups. A library is shared with a user (`LibraryUserAccess`) or a group (`LibraryGroupAccess`) with one of three roles: `VIEWER` reads, `EDITOR` also adds, edits and moves content, `ADMIN` also manages sharing and deletes the library.
- Every request resolves the libraries the caller may see before it reads anything, search included ([search.md](search.md) "Access before ranking"). API tokens can be limited to some libraries.
- Who owns and pays for shared resources, such as AI provider keys, is separate from who may see a library: [ownership_and_teams.md](ownership_and_teams.md).

## Background work

Everything slow or external runs on the reconcile queue in PostgreSQL: writers report what changed in the same transaction as their write, and pipelines bring derived state up to date. [job_queue.md](job_queue.md) covers the model, the pipelines and their costs.

## Clients

The web client has a post view, and a media view that either stacks a post's media into one card (the first media with a `+N` badge) or lists every media on its own; post details with a media carousel; editing, tags, ratings, notes, the recycle bin, the jobs page and settings. Every string ships in the 12 locales under `apps/web/i18n/locales`. The Flutter app follows the web client's features; a feature added to one is added to the other.

## Why it is this way

**No physical foreign keys.** Cascades and foreign-key checks take locks on parent rows, which contend under the concurrent writes of imports and pipelines, and they hide deletion work inside the database where a request cannot bound it. The application already owns tenant checks and must clean up S3 objects, which no database cascade can do, so it owns relations too. The cost is that integrity depends on code paths and scans rather than the database.

**PostgreSQL is the only durable store.** Records, the job queue, search documents and vectors live in one database, so enqueuing and search indexing share the business transaction and a self-hosted install needs one database, one Redis and one bucket. Redis holds nothing that cannot be rebuilt.

**Originals are never modified and no derived audio or video is stored.** Playback reads the original, or packages it into fMP4 segments at request time. There is nothing to keep in sync or migrate, and storage does not double ([media.md](media.md) "Why it is this way").

**Search works per media, not per post.** Results open a specific image or video, and the post's title, description and tags are folded into each media's search document, so a post needs no vector of its own ([search.md](search.md)).

**One table per kind of file.** Media files used to live in one `Track` table holding originals, platform low-resolution copies, generated covers, captions and split DASH streams. What a row meant depended on a combination of columns, metadata was spread over three places, and multi-language audio did not fit. It was replaced by the asset tables in [media.md](media.md).

**A single image and a split deployment.** The single image runs everything behind one port with no CORS, for people who host it themselves. The Helm chart splits web, server and worker so the API stays up when the worker restarts and each can scale on its own.

## Rejected alternatives

| Alternative                            | Why not                                                                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Physical foreign keys with cascades    | Lock contention under concurrent writes; unbounded deletes inside a request; cannot delete S3 objects                                                           |
| A message broker or Redis-backed queue | Enqueuing could not share the business transaction, and self-hosters would run one more stateful service ([job_queue.md](job_queue.md) "Rejected alternatives") |
| A `Track` table for every kind of file | Meaning inferred from column combinations, duplicated metadata, no room for multi-language audio                                                                |
| Vectorizing posts as well as media     | Duplicate embeddings with no visual content of their own; results must open a media                                                                             |
| Reusing a File across records          | Deleting one record would have to check every other user of the file; a reference-counted design is in [delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)     |
| Deleting post and media rows outright  | A re-import could not tell a deleted item from a new one, and the history of what was removed would be lost                                                     |
