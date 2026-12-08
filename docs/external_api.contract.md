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

### 2.1 Fallback Pseudo-ID Generation

If the source platform does not provide a native media identifier, the client must compute a **Pseudo-ID** using the following steps:

1. **URL Cleaning**: Extract the resource URL's base path, **stripping all dynamic query parameters** (such as `?x-expires=...`, tokens, or anti-leech signatures).
2. **Hash Computation**: Calculate a **BLAKE3** hash of the cleaned URL. Use the resulting 32-character hexadecimal string as the `external_id`.

### 2.2 Composite Asset Anchoring

For logical assets composed of multiple physical files (like a Live Photo or a video with a cover image), the `external_id` **must be generated from the primary asset only**.

- **Live Photo (`type: "LIVE_PHOTO"`)**
    - **Primary Asset**: Static image.
    - **Secondary Asset**: Dynamic video Track.
    - **Rule**: `external_id = BLAKE3(cleaned static image URL)`. The dynamic video Track URL is ignored during ID calculation.
- **Video (`type: "VIDEO"`)**
    - **Primary Asset**: Video file.
    - **Secondary Asset**: Cover image Track.
    - **Rule**: `external_id = BLAKE3(cleaned video URL)`. The cover Track URL is ignored during ID calculation.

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
- Creates or updates posts and media by `external_id`, synchronously within the request ([save_metadata_flow.md](./save_metadata_flow.md)). A `library_id` the token cannot reach answers 404 and writes nothing.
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

The `url` of an original, cover or caption is one http(s) URL, or an array of them in order of preference when the platform offers several addresses of the same file (mirrors or CDN lines): the download tries them in turn and takes the first that works, and fails the source only when every one fails. An array holds at least one URL; duplicates are dropped.

```json
"originals": [{ "url": ["https://cdn-a.platform.com/v.mp4", "https://cdn-b.platform.com/v.mp4"], "source_key": "video", "kind": "VIDEO" }]
```

What `source_key` and `kind` mean, and how originals may combine, is in [media_refactor.zh-Hans.md](./media_refactor.zh-Hans.md) section 6.3.

---

## 5. Integration Checklist (for Synchronization Clients)

- [ ] Have all media items been assigned valid `external_id` tags?
- [ ] Are query parameters stripped from URLs before calculating Pseudo-IDs?
- [ ] For Live Photos, is only the static image URL used to calculate the Pseudo-ID?
- [ ] Are `external_id` values unique within a single post's media list?
