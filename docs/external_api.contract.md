# Metadata Sync Workflow & API Specification

> [简体中文](./external_api.contract.zh-Hans.md)

This specification defines the communication schema, synchronization lifecycles, and idempotency guarantees between external synchronization clients (e.g. integration agents) and the Stationary backend (`TaskService`).

---

## 1. Core Principles

The synchronization pipeline is designed around **Separation of Concerns** and **Contract-First Validation** to maintain reliability and idempotency over repetitive synchronization runs.

- **Client Responsibilities**: Resolves source platform metadata, strips anti-leech query tokens, formats the standard payload, and provides a stable, non-empty `external_id` for every Post and Media before calling the synchronization API. Manual uploads use a separate flow where the server generates the Media identity.
- **Server (`TaskService`) Responsibilities**: Records metadata payloads, coordinates background queues, handles state machines (PENDING, IN_PROGRESS, SUCCESS, FAILED), detects updates, and manages physical files in storage (S3). The server never guesses Media identity from `sort_order` or array indexes.

---

## 2. Unique Identifier (`external_id`) Specifications

Every asset synced into the system must use a stable `external_id`. **Do not use array indices (index)** as identifiers, as edits to posts on the source platform can reorder arrays and corrupt existing records.

A post's `external_id` is unique within its platform across every kind of content the platform has. When a platform numbers different kinds separately, so that their ids can collide, the client prefixes the id with the kind, such as `answer:<id>`.

### 2.1 Fallback Pseudo-ID Generation

If the source platform does not provide a native media identifier, the client must compute a **Pseudo-ID** using the following steps:

1. **URL Cleaning**: Extract the resource URL's base path, **stripping all dynamic query parameters** (such as `?x-expires=...`, tokens, or anti-leech signatures).
2. **Hash Computation**: Calculate the **MD5** hash of the cleaned URL encoded as UTF-8. Use the resulting 32-character lowercase hexadecimal string as the `external_id`.

MD5 serves only to derive a stable identifier from a URL, not as a security measure. Every Pseudo-ID stored so far was computed with MD5, and changing the algorithm would give the same media a new `external_id`, so the server would treat it as a different item.

### 2.2 Composite Asset Anchoring

For logical assets composed of multiple physical files (like a Live Photo or a video with a cover image), the `external_id` **must be generated from the primary asset only**.

- **Live Photo (`type: "LIVE_PHOTO"`)**
    - **Primary Asset**: Static image.
    - **Secondary Asset**: Dynamic video Track.
    - **Rule**: `external_id = MD5(cleaned static image URL)`. The dynamic video Track URL is ignored during ID calculation.
- **Video (`type: "VIDEO"`)**
    - **Primary Asset**: Video file.
    - **Secondary Asset**: Cover image Track.
    - **Rule**: `external_id = MD5(cleaned video URL)`. The cover Track URL is ignored during ID calculation.

> [!IMPORTANT]
> **Why this matters**: If an anti-leech token changes on a secondary asset (such as the dynamic video track of a Live Photo), the primary asset's `external_id` remains unchanged. This allows the server to perform a clean update (updating only the video URL) without deleting and re-downloading the entire Live Photo asset.

---

## 3. Streaming Media Adaptations

Streaming media addresses (e.g., live streams, segmented M3U8/HLS endpoints) differ from static media files: **they are highly transient, token-dependent, and do not map to a single file hash.**

For streaming media, the synchronization flow adapts as follows:

1. **Identity Anchoring**: If a media item is a stream and lacks a native ID, its `external_id` is generated as `parentPostId + "_video_stream"`.
2. **Bypassing Change Detection**: Because stream URLs rotate frequently, the server updates only the database URL records. It skips the physical file cleanup and S3 deletion rules that apply to normal static URLs.
3. **Asynchronous Recording**: Stream recording is flagged under `STREAM_PROCESSING` and handled by a separate background capture runner. The primary metadata sync workflow does not wait for it.

---

## 4. API Contract & Payload Schema

### 4.1 Paths and Authentication

The server's routes fall into two groups by caller, both under `/api`:

| Prefix            | Caller                                        | Authentication  | Compatibility                                                          |
| :---------------- | :-------------------------------------------- | :-------------- | :--------------------------------------------------------------------- |
| `/api/v1/*`       | Callers outside this repository (Public API)  | API tokens only | Kept compatible; a breaking change goes into a new version (`/api/v2`) |
| `/api/internal/*` | This repository's web, Flutter and Apple apps | Sessions only   | Not guaranteed; changes together with the clients                      |

`/api/auth/*` (better-auth) and `/api/health/*` belong to neither group.

An API token goes in the `Authorization: Bearer st_...` header. A token can be scoped to one library when it is created: it then sees and writes that library only, and every other library reads as missing (404).

The Public API keeps the server's standard envelope `{ success, code, message, data }`.

### 4.2 List Libraries

- **Endpoint**: `GET /api/v1/library/list`
- Returns every active library the token reaches, in creation order: an account token gets all of its owner's libraries, a library-scoped token only its own. Callers use it to let the user pick where to import.

```json
{
    "success": true,
    "code": 0,
    "message": "Success",
    "data": {
        "list": [
            {
                "id": "uuid",
                "name": "Library name",
                "description": "",
                "create_time": "2026-12-08T10:00:00Z"
            }
        ],
        "total": 1
    }
}
```

### 4.3 Sync Posts

- **Endpoint**: `POST /api/v1/post/sync`
- **Content-Type**: `application/json`
- **Limit**: at most 100 posts per request; a larger batch is rejected with 400. Split it into several requests.
- Creates or updates posts and media by `external_id`, synchronously within the request ([ingest.md](./ingest.md)). A `library_id` the token cannot reach answers 404 and writes nothing.
- On success `data` is `{ "count": <posts synced> }`.

#### Request Body

```json
{
    "library_id": "uuid-of-target-library",
    "posts": [
        {
            "title": "Post title",
            "url": "https://platform.com/post/12345",
            "description": "Post description",
            "external_id": "platform_post_unique_id",
            "tags": ["tag1", "tag2"],
            "platform": "XHS",
            "published_time": "2026-05-19T10:00:00Z",
            "author": {
                "name": "Author nickname",
                "short_id": "123456",
                "external_id": "author_platform_unique_id",
                "avatar_file_url": "https://platform.com/avatar.jpg"
            },
            "media": [
                {
                    "external_id": "media_unique_id",
                    "title": "Media title",
                    "description": "Media description",
                    "type": "IMAGE",
                    "originals": [{ "url": "https://platform.com/media_primary.jpg", "source_key": "image", "kind": "IMAGE" }],
                    "tags": [],
                    "published_time": "2026-05-19T10:00:00Z"
                }
            ]
        }
    ]
}
```

#### Field Constraints

| Field Path                       | Type   | Required | Constraints                                                                        |
| :------------------------------- | :----- | :------- | :--------------------------------------------------------------------------------- |
| `library_id`                     | String | Yes      | UUID of the target library, taken from `GET /api/v1/library/list`.                 |
| `posts[].platform`               | String | Yes      | One of `UNKNOWN`, `X`, `XHS`, `BILIBILI`, `DOUYIN`, `TIKTOK`, `INSTAGRAM`.         |
| `posts[].external_id`            | String | Yes      | Stable identity of the post on its platform; never empty.                          |
| `posts[].media[].external_id`    | String | Yes      | Stable identity of the media on its platform; unique within the post.              |
| `posts[].media[].type`           | String | Yes      | One of `IMAGE`, `VIDEO`, `LIVE_PHOTO`, `AUDIO`, `PDF`.                             |
| `posts[].media[].originals`      | Array  | Yes      | At least one original `{ url, source_key, kind, language?, label?, is_default? }`. |
| `posts[].media[].cover`          | Object | No       | Cover `{ url, source_key }`.                                                       |
| `posts[].media[].captions`       | Array  | No       | Captions `{ url, source_key, language?, label?, is_default? }`.                    |
| `posts[].media[].published_time` | String | No       | Original publish time of the media; the post's is used when it is missing.         |
| `posts[].is_context`             | Bool   | No       | `true` for a post sent only as the context of another; default `false`.            |
| `posts[].partial`                | Bool   | No       | `true` when the client did not get the post's full content; default `false`.       |
| `posts[].refs`                   | Array  | No       | References to other posts `{ kind, platform, external_id, url? }`.                 |

The `url` of an original, cover or caption is one http(s) URL, or an array of them in order of preference when the platform offers several addresses of the same file (mirrors or CDN lines): the download tries them in turn and takes the first that works, and fails the source only when every one fails. An array holds at least one URL; duplicates are dropped.

```json
"originals": [{ "url": ["https://cdn-a.platform.com/v.mp4", "https://cdn-b.platform.com/v.mp4"], "source_key": "video", "kind": "VIDEO" }]
```

What `source_key` and `kind` mean, and how originals may combine, is in [media.md](./media.md) "media_original" and "Composition".

#### Context posts and references

A post the user saved can carry the posts it depends on: the tweet it quotes, the tweet it replies to, the root of the conversation. Send them in the same `posts[]` as `is_context: true`, and link them with `refs`. Which posts to send for each case is in [content_model.zh-Hans.md](./content_model.zh-Hans.md) "2.3 各场景".

```json
{
    "external_id": "1002",
    "platform": "X",
    "refs": [
        { "kind": "REPLY", "platform": "X", "external_id": "1001", "url": "https://x.com/a/status/1001" },
        { "kind": "REPLY_ROOT", "platform": "X", "external_id": "1000", "url": "https://x.com/a/status/1000" }
    ]
}
```

| `kind`       | Points to                                                                            |
| ------------ | ------------------------------------------------------------------------------------ |
| `QUOTE`      | A post this one quotes                                                               |
| `REPLY`      | The post this one replies to                                                         |
| `REPLY_ROOT` | The first post of the conversation; every reply carries it, the root itself does not |
| `ANSWER_OF`  | The question this answer belongs to                                                  |

- A reference names its target by `platform` and `external_id`. The target does not have to be in the request or in the library: the reference is kept, and joins the target whenever it is imported later. When the target is deleted or cannot be fetched, send the reference without a context post for it.
- `url` is the target's address on its platform. When the client knows only the target's id, send any address that opens it, such as `https://x.com/i/status/<id>`.
- A post has at most one `REPLY`, one `REPLY_ROOT` and one `ANSWER_OF`. The same reference must not appear twice, and a post must not refer to itself.
- Leaving `refs` out keeps the post's references as they are. Sending `refs` replaces them, so `[]` removes them all; in a partial import it only adds. `null` is rejected: leave the field out instead.
- `is_context` turns false once a full (`partial: false`) import sends the post with `is_context: false`. Nothing turns it back to true.

#### Partial data

Set `partial: true` when what the client got of a post is incomplete, such as a question that came with an answer and has only its title. Partial data never overwrites what is already saved:

| Case                           | Result                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| The post is not in the library | Created as sent.                                                                                                                      |
| The post is in the library     | Only empty fields are filled; tags are left alone; new media and references are added, existing ones are neither changed nor removed. |
| The post is in the recycle bin | Left there; a full import restores it.                                                                                                |

---

## 5. Integration Checklist (for Synchronization Clients)

- [ ] Have all media items been assigned valid `external_id` tags?
- [ ] Are query parameters stripped from URLs before calculating Pseudo-IDs?
- [ ] For Live Photos, is only the static image URL used to calculate the Pseudo-ID?
- [ ] Are `external_id` values unique within a single post's media list?
- [ ] Are posts sent only as context marked `is_context`, and is `partial` set from what the client actually got?
