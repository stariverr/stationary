# Ingest: saving imports and downloading their files

> [简体中文](./ingest.zh-Hans.md)

How a post sent by a sync program is saved, how its files are downloaded, how download failures are classified and shown, and why a sync never undoes what the user fixed.

- **Governs**: `apps/server/src/features/ingest` (`pipeline.ts`, `persistence.ts`, `media-sources.ts`, `download-pipeline.ts`, `download-kinds.ts`, `source-errors.ts`, `tag-sync.ts`), `features/media/source-rows.ts`, `features/media/download-kinds.ts`, `features/media/ownership.ts`, `features/post/body-images.ts`, `features/post/cover.ts`, `features/post/post-image-kinds.ts`, `features/post/inline-image-kinds.ts`, `features/post/post-cover-kinds.ts`, `lib/markdown/body.ts`, `features/sync/retry-sync.ts`, the media editor's repair endpoints in `api/media.ts`, and `api/v1/post.ts`.
- **Read before**: changing the sync payload, how imported posts and media are matched, the `download` pipeline, source row status, or anything that writes user-edited fields.
- **Not covered**: the payload schema itself ([external_api.contract.md](external_api.contract.md)), what inline images and post covers are ([content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图", "3.7 Post 封面"), the media tables and probing ([media.md](media.md)), the queue mechanics ([job_queue.md](job_queue.md)), manual uploads through drafts (`features/import`, which probe before they write and never go through `download`).

## Flow

1. A sync program calls `POST /api/v1/post/sync` with posts for one library.
2. `IngestPipeline.processPostIngest` opens one transaction per post and calls `saveIngestMetadata(postData, targetLibraryId, tx)`:
    1. Locks the library for writing and normalizes every `external_id`; duplicate media ids in one post are rejected.
    2. Upserts the author on `(library_id, platform, eid)`. A new avatar URL replaces the wanted avatar source; if the avatar origin changed, it reports `author.avatar_source`.
    3. Finds the live post on `(library_id, source, eid)`. An existing post is updated (fields in `user_edited_fields` are kept, `recycle_time` is cleared, which restores it from the recycle bin, and `is_context` is cleared unless the import sends it); otherwise a new post is inserted as `PENDING`. A deleted post is history, so the import creates a new one. `kind` is written as sent; `format` goes with the description, so a description the user edited keeps its format.
    4. Writes the description through `setPostBody` (`features/post/post-body.ts`), the only writer of a post's `description`, `format` and `excerpt`, and reconciles the inline images with it (`reconcileBodyImages`). One parse with the same comark parser the web renders with (`lib/markdown/body.ts`) gives both the card excerpt and the `inline:<eid>` references (a reference in code is code). The reconcile deletes the `inline_image` rows the description no longer references, and gives each offered image it references a row or its new addresses ("Source row state"). Images the description does not reference are ignored; a referenced one without an offer gets no row. Then it applies the import's `cover` (`syncPostCover`): left out, the cover stays; `null` deletes the post's `post_cover` row; the same `external_id` gives the row its new addresses; another one deletes the row and inserts a new one. Deleted rows go with their previews, and their files are soft deleted for the purge.
    5. Syncs post tags as importer tags, and writes the post's `refs` when the import sends them (`syncPostRefs`).
    6. Deletes live media the import no longer lists (their ratings, notes and assets go with them).
    7. Inserts new media or updates listed ones (user-edited fields kept, the user's type wins), syncs their tags, and calls `syncImportedSources` to insert, refresh or skip each original, caption and cover by its `source_key`.
    8. Renumbers the post's media and refreshes the media and post `sync_status`.

    A partial import (`partial: true`) of a post that exists takes another path in steps 3–7: it fills only empty fields, and an empty description together with its format and inline images (otherwise it leaves all three alone, and ignores the offered images), and a cover only when the post has none (a `null` cover is ignored); it leaves `kind`, tags, `is_context` and the recycle bin alone, keeps every media as it is, and only adds new media after them and new references ([external_api.contract.md](external_api.contract.md) "Partial data").

    When two syncs create the same post at once, the later insert fails on the unique index once the earlier commits; the pipeline runs that post's transaction once more, and it updates the post instead.

3. In the same transaction it reports `<kind>.source` for every source row it inserted or gave new addresses (`media_original.source`, `media_caption.source`, `media_cover.source`, `inline_image.source` for a post's inline images and `post_cover.source` for its cover), and `media.meta` for every media, which queues `download` and the search document ([job_queue.md](job_queue.md) "markChanged").
4. The `download` pipeline fetches each pending source row in a run of its own, completes it (an original is probed and checked against its declared kind, outside the transaction that writes it) and marks it `COMPLETED`, or records the failure on that row. Once the last original or cover of a media settles, the media's previews follow ([job_queue.md](job_queue.md) "Subject kinds", "Owners and sync status").

## Source row state

Applies to the table of every kind of `download` ([job_queue.md](job_queue.md) "Subject kinds"): `media_original`, `media_caption`, `media_cover`, `inline_image` and `post_cover`. A run of `download` works on one row, so everything below is about that row alone.

| Column              | Meaning                                                                     |
| ------------------- | --------------------------------------------------------------------------- |
| `status`            | `PENDING`, `IN_PROGRESS`, `COMPLETED`, `FAILED`                             |
| `source_urls`       | Download addresses in priority order, at least one; empty for uploaded rows |
| `copy_file_id`      | A file of another media to copy first; set on copies of context posts       |
| `last_error`        | Details of the latest error on the current addresses, for people            |
| `error_kind`        | Error class ("Error kinds")                                                 |
| `error_source_urls` | The addresses the error happened on                                         |

Constraints:

- `COMPLETED` ⇔ the file column is set, and then the three error columns are empty.
- `FAILED` ⇒ the error columns are set. The error columns are all set or all empty.
- An error ⇒ `error_source_urls = source_urls`. An error therefore always belongs to the current addresses; an import that changes the addresses must clear it or the database rejects the write. Every statement that records a failure is conditioned on the addresses it used, so a failure on addresses replaced meanwhile is dropped.

| When                                                               | Write                                                                             |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| A new key is imported                                              | Insert `PENDING`, no error                                                        |
| An existing key with new addresses, not completed                  | Update `source_urls`, set `PENDING`, clear the error                              |
| An existing key, already completed                                 | Update `source_urls` only; never download again                                   |
| A run starts on the source                                         | `IN_PROGRESS`                                                                     |
| A retryable error                                                  | `PENDING` with the error columns; the queue backs off                             |
| A rejected error                                                   | `FAILED` with the error columns                                                   |
| Retries run out (`recordFailure`)                                  | The row becomes `FAILED`, keeping its own error or taking the run's as `INTERNAL` |
| Fetched and completed by its kind (an original probed and checked) | `COMPLETED`, file set, error cleared                                              |
| The user retries                                                   | `PENDING`, error cleared, `markChanged(<kind>.source)`                            |
| A context post is copied into another library                      | Insert `PENDING` with `copy_file_id` and the original's addresses, no error       |

`media.sync_status` and `post.sync_status` are summaries, computed in the same transaction as every source write: any source `IN_PROGRESS` ⇒ `IN_PROGRESS`; else any `PENDING` ⇒ `PENDING`; else any `FAILED` ⇒ `FAILED`; else `COMPLETED`. A media sums up its originals, captions and cover; a post sums up its active media, its inline images and its cover. That transaction locks the post and then the media before it writes the row ([job_queue.md](job_queue.md) "Owners and sync status"). Failure details are read from the source rows, never copied up.

A row with `copy_file_id` is fetched by copying that file inside S3 first: it is the archived content, which the platform may no longer serve. Once the file is gone (no longer `ACTIVE`), the row downloads from `source_urls`; with none, it fails as `SOURCE_UNAVAILABLE`. Completing a row clears `copy_file_id`. A row counts as a source while it has addresses or a file to copy, so a copied upload holds its media back until the copy lands. Copies come from moving posts between libraries ([content_model.zh-Hans.md](content_model.zh-Hans.md) "4.5 跨库移动").

A download tries `source_urls` in order and uses the first that works. If all fail, it records a retryable error if any address gave one, otherwise the last address's error. Errors after the file is fetched (probe, kind mismatch, storage) do not try other addresses.

## Error kinds

| `error_kind`         | Cause                                                                                                                                | Handling                      | What the user can do                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- | --------------------------------------------------- |
| `NETWORK`            | Timeouts, dropped connections, 5xx, 429                                                                                              | Back off; `FAILED` when spent | Retry                                               |
| `SOURCE_UNAVAILABLE` | 400, 404, 410; 403 after one short retry within the run                                                                              | `FAILED` at once              | Share the post to the sync program again; retry one |
| `KIND_MISMATCH`      | The probed content does not match the declared `kind`                                                                                | `FAILED`, file not kept       | Change the type or replace the file                 |
| `UNREADABLE`         | Probe failed, format unsupported, caption conversion failed, an inline image that is not a bitmap by its content (SVG, an HTML page) | `FAILED` at once              | Replace the file                                    |
| `INTERNAL`           | Anything else: storage, bugs, run timeout                                                                                            | Back off; `FAILED` when spent | Retry; repeated means a bug                         |

When unsure, an error is classed as retryable. The UI words its message from `error_kind` only; `last_error` is shown as collapsible technical detail.

**Admission check.** After probing an imported original, its probed kind must equal the declared `kind`. If not, the uploaded File is soft-deleted, nothing else is written, and the original is `FAILED` with `KIND_MISMATCH` ("declared VIDEO, probe found audio only"). Bad content therefore never becomes a completed original, and once all sources are completed the media's composition is valid by construction.

## The sync never undoes the user's fixes

- **Excluded source keys.** `media.excluded_source_keys` holds prefixed keys (`original:video`, `caption:zh-CN`, `cover:cover`). Deleting an imported source removes its row and excludes its key; replacing one excludes the old key and inserts an uploaded row that inherits `language`, `label` and `is_default`. Syncs skip excluded keys.
- **User-edited fields.** `user_edited_fields` on media (`type`, `title`, `description`, `published_time`) and posts (`title`, `description`, `published_time`) records what the user changed; imports leave those fields alone. A post's `description` covers its `format` too. Tags are separated by their source instead.
- **Inline images follow the user's description.** An edit of the description deletes the inline images it stops referencing, in the same transaction, files left to the purge; the user removed them on purpose. Imports then still refresh the addresses of the images the edited description references, so a broken image can be repaired, and never bring back the others.
- **The effective type decides the sources.** `syncImportedSources` uses the effective type (the user's if edited). An imported original is taken only if its declared kind still has a free place in that type; places held by uploaded originals are not filled by imports. An uploaded cover is never replaced by an imported one.
- **Matching by key and kind.** An original is matched on `source_key` and `kind`; the same key with another kind is a new original, and the old one is deleted with what was extracted from it.
- A media the user deleted stays deleted; one the source lists again comes back as a new media.

## Repairs and views

The media editor offers, each probed and checked in one transaction and rejected with 400 if the composition breaks: replace a source (original, caption, cover), delete a source, change the type (with the originals to delete, as one request), retry one source, move to the recycle bin. There is no way to type a source URL: signed URLs expire, and uploading solves the same problem.

| View                        | Reads                                                                               | Offers                                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Media editor                | Each source's status, `error_kind`, `last_error`                                    | Every repair above                                                                                                                                                                     |
| Media card, bulk action bar | The media's summary and its main `error_kind`                                       | One line of reason; "Retry" only for retryable failures                                                                                                                                |
| Post details                | The post's summary, each media's state and the state of its inline images and cover | A link to the platform page for `SOURCE_UNAVAILABLE`; links to the media for the rest; retry for a failed inline image or cover                                                        |
| Jobs page (`/jobs`)         | Current failures grouped by error kind, one per file, each naming its owner         | Bulk retry for `NETWORK` and `INTERNAL`; one-by-one retry for `SOURCE_UNAVAILABLE`; links to the owner for the other kinds: the media editor, or the post for inline images and covers |

- **Main error kind** of a media or post is computed when read (`mainErrorKind`), from the source rows with an error that the media or post sums up ("Source row state"), in the order `SOURCE_UNAVAILABLE` > `KIND_MISMATCH` > `UNREADABLE` > `INTERNAL` > `NETWORK`: what a retry cannot fix comes first, so a retryable main kind means every failure below it is retryable.
- **Retry** only resets retryable failures to `PENDING` and requeues them. Bulk retries take `NETWORK` and `INTERNAL`; a retry the user aims at one item also takes `SOURCE_UNAVAILABLE`, since only the user knows the platform is back (`retryableKinds(targeted)`).
- A source that is pending with an error shows "retrying" and its reason, with no button.

## Avatars

Avatars are landed once like downloads but are still fetched by their own `avatar` pipeline: the importer writes `avatar_source_url` and the pipeline records `avatar_error` with its origin, with no address fallback, no 403 retry and no error kinds. They are to become a kind of `download`, with an `author_avatar` table holding the source row columns and a stable key for which avatar is wanted instead of the URL itself, since a signed URL changes on every sync and would download the avatar again ([job_queue.md](job_queue.md) "Not built yet").

## Why it is this way

- **Downloading is reconciliation.** Sending the same import twice does no work twice (same `source_key`), a source the importer drops is removed, cancelling means deleting the post or media, and a failure clears itself when the input changes. It is state-driven, so it belongs on the reconcile queue, as the "landed once" kind: the output is source data that cannot be recomputed and that users edit directly ([job_queue.md](job_queue.md) "Model").
- **Failures belong to their input.** A failure only holds for the addresses it happened on. A new signed URL from the importer clears it without any key change.
- **One fact, many views.** The failure lives on the source row; media, post, card, editor and jobs page are summaries of it, so they never disagree.
- **Bad content stops at the original.** Checking the declared kind at download time turns vague media-level composition errors into a precise reason on the one file at fault.
- **One run per file.** A run fetches one source row, so a slow original does not hold back the cover, one file's network error backs off that file alone, and a failure is recorded on the file it happened to, never spread over the files still waiting. The owners' statuses stay right because each write locks them and sums up their rows again.
- **403 gets one short retry.** CDNs sometimes return 403 briefly; an expired signature should not wait through five backoffs either.

## Rejected alternatives

| Alternative                                                        | Why not                                                                                                                                                      |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Retrying 403 like any network error                                | Expired signed URLs never succeed; five backoffs waste hours                                                                                                 |
| Checking composition only after every download                     | Bad files were stored as completed and the media showed one vague error                                                                                      |
| Tombstone rows for removed sources                                 | Playback and composition queries would all have to skip them; a key list on the media is enough                                                              |
| Letting the user type a source URL                                 | Signed URLs expire quickly; uploading a file solves the same problem                                                                                         |
| Copying failure details onto media and post rows                   | Two places to keep in sync; summaries are computed instead                                                                                                   |
| An "import record" owning download state                           | A record of what happened may be added later on top of downloads, but never a second copy of source state                                                    |
| One `download` run per media, fetching its files one after another | A slow file held back the others, a retryable error on one file retried them all, and giving up could only fail every file still waiting with the same error |
