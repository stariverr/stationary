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

A post's `external_id` is unique within its platform across every kind of content the platform has. When a platform numbers different kinds separately, so that their ids can collide, the client prefixes the id with the kind, such as `answer:<id>` (see "Post ID Prefixes").

### 2.1 Post ID Prefixes

The prefixes each platform uses. A platform not listed here sends its post ids as they are.

| Platform (`platform`) | Content        | `external_id`   |
| :-------------------- | :------------- | :-------------- |
| `ZHIHU`               | Question       | `question:<id>` |
| `ZHIHU`               | Answer         | `answer:<id>`   |
| `ZHIHU`               | Column article | `article:<id>`  |
| `ZHIHU`               | Pin (想法)     | `pin:<id>`      |

`<id>` is the platform's own numeric id. The same content always gets the same prefix, whether it is sent as a saved post, as a context post or as the target of a reference.

### 2.2 Fallback Pseudo-ID Generation

If the source platform does not provide a native media identifier, the client must compute a **Pseudo-ID** using the following steps:

1. **URL Cleaning**: Extract the resource URL's base path, **stripping all dynamic query parameters** (such as `?x-expires=...`, tokens, or anti-leech signatures).
2. **Hash Computation**: Calculate the **MD5** hash of the cleaned URL encoded as UTF-8. Use the resulting 32-character lowercase hexadecimal string as the `external_id`.

MD5 serves only to derive a stable identifier from a URL, not as a security measure. Every Pseudo-ID stored so far was computed with MD5, and changing the algorithm would give the same media a new `external_id`, so the server would treat it as a different item.

### 2.3 Composite Asset Anchoring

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
            "kind": "POST",
            "format": "TEXT",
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

A post with a Markdown body and inline images is shown in "Rich-text bodies and inline images".

#### Field Constraints

| Field Path                       | Type   | Required | Constraints                                                                                                                                       |
| :------------------------------- | :----- | :------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `library_id`                     | String | Yes      | UUID of the target library, taken from `GET /api/v1/library/list`.                                                                                |
| `posts[].platform`               | String | Yes      | One of `UNKNOWN`, `X`, `XHS`, `BILIBILI`, `DOUYIN`, `TIKTOK`, `INSTAGRAM`, `ZHIHU`.                                                               |
| `posts[].external_id`            | String | Yes      | Stable identity of the post on its platform; never empty.                                                                                         |
| `posts[].author`                 | Object | Yes      | The post's author; may be `{}` when the author is unknown.                                                                                        |
| `posts[].author.name`            | String | No       | Display name; default `""`.                                                                                                                       |
| `posts[].author.external_id`     | String | No       | The author's user id on the platform, which never changes. Left out or `""`, no Author is created.                                                |
| `posts[].author.short_id`        | String | No       | Short id or handle people read, which the user may change: X's `screen_name`, the XHS ID (小红书号), the Douyin ID (抖音号), Zhihu's `url_token`. |
| `posts[].author.avatar_file_url` | String | No       | Avatar as an http(s) URL; `""` or `null` means none.                                                                                              |
| `posts[].author.signature`       | String | No       | The author's bio.                                                                                                                                 |
| `posts[].kind`                   | String | No       | One of `POST`, `QUESTION`, `ANSWER`, `ARTICLE`; default `POST` ("Post kinds").                                                                    |
| `posts[].format`                 | String | No       | Format of `description`: `TEXT` or `MARKDOWN`; default `TEXT` ("Rich-text bodies and inline images").                                             |
| `posts[].inline_images`          | Array  | No       | Images a Markdown `description` shows inline `{ external_id, url }`; only with `format: "MARKDOWN"`.                                              |
| `posts[].cover`                  | Object | No       | The post's own cover `{ external_id, url }`, or `null` for none ("Post covers").                                                                  |
| `posts[].media[].external_id`    | String | Yes      | Stable identity of the media on its platform; unique within the post.                                                                             |
| `posts[].media[].type`           | String | Yes      | One of `IMAGE`, `VIDEO`, `LIVE_PHOTO`, `AUDIO`, `PDF`.                                                                                            |
| `posts[].media[].originals`      | Array  | Yes      | At least one original `{ url, source_key, kind, language?, label?, is_default? }`.                                                                |
| `posts[].media[].cover`          | Object | No       | Cover `{ url, source_key }`.                                                                                                                      |
| `posts[].media[].captions`       | Array  | No       | Captions `{ url, source_key, language?, label?, is_default? }`.                                                                                   |
| `posts[].media[].published_time` | String | No       | Original publish time of the media; the post's is used when it is missing.                                                                        |
| `posts[].is_context`             | Bool   | No       | `true` for a post sent only as the context of another; default `false`.                                                                           |
| `posts[].partial`                | Bool   | No       | `true` when the client did not get the post's full content; default `false`.                                                                      |
| `posts[].refs`                   | Array  | No       | References to other posts `{ kind, platform, external_id, url? }`.                                                                                |

The `url` of an original, cover, caption or inline image is one http(s) URL, or an array of them in order of preference when the platform offers several addresses of the same file (mirrors or CDN lines): the download tries them in turn and takes the first that works, and fails the source only when every one fails. An array holds at least one URL; duplicates are dropped.

```json
"originals": [{ "url": ["https://cdn-a.platform.com/v.mp4", "https://cdn-b.platform.com/v.mp4"], "source_key": "video", "kind": "VIDEO" }]
```

What `source_key` and `kind` mean, and how originals may combine, is in [media.md](./media.md) "media_original" and "Composition".

An author is identified by `platform` and `author.external_id` within the library: posts that send the same pair share one Author. An import that sends `external_id` updates that Author: `name` replaces its display name, so leaving `name` out clears it; `short_id`, `signature` and `avatar_file_url` replace the stored values only when they are sent, and a different avatar URL is fetched again. Without `external_id` the post keeps only `name`, so anonymous, deleted and missing authors are never merged into one Author. Never send a value the user can change, such as a handle, as `external_id`: once it changes, the same person becomes a second Author.

For Zhihu, `external_id` is the user's `id` (32 lowercase hexadecimal characters, which never change) and `short_id` is the `url_token`, the part of the profile URL after `/people/`, which the user can change. An anonymous answer sends neither.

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

#### Post kinds

`kind` says what the post is on its platform, and decides how clients lay it out. The client sets it from the content; the server never infers it from the platform or the format.

| `kind`     | Content                                                                                      |
| ---------- | -------------------------------------------------------------------------------------------- |
| `POST`     | The default: a short post, such as a tweet, an XHS note or a Zhihu pin.                      |
| `QUESTION` | A question; `title` is the question and `description` its details. Zhihu questions.          |
| `ANSWER`   | An answer to a question. It carries an `ANSWER_OF` reference to its question. Zhihu answers. |
| `ARTICLE`  | A long-form article, such as a Zhihu column article or an X Article.                         |

- Leaving `kind` out means `POST`, so clients that predate this field are unaffected.
- A full import writes the `kind` it sends. A partial import of a post already in the library leaves its `kind` alone.
- What to send with each kind, such as the question that goes with an answer, is in [content_model.zh-Hans.md](./content_model.zh-Hans.md) "2.3 各场景".

#### Rich-text bodies and inline images

`format` says how to read `description`. The title is always plain text.

| `format`   | `description` is                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `TEXT`     | The default. Plain text shown as it is: `*`, `#` and `_` are only characters.                   |
| `MARKDOWN` | Markdown in the dialect below. Platforms that publish HTML, such as Zhihu, are converted to it. |

The client declares `format` for every post whose body is Markdown; the server never infers it from the platform or `kind`. Leaving it out means `TEXT`, so clients that predate this field are unaffected.

The Markdown dialect is [CommonMark](https://spec.commonmark.org/) with these additions and limits:

- **Added**: GFM tables and strikethrough (`~~text~~`), and math: `$…$` inline and `$$…$$` as a block, written in TeX and parsed by `@comark/plugin-katex`. Inline `$…$` cannot span lines or start with a digit (so "from $100 to $200" stays text); escape a literal `$` as `\$`.
- **Not recognized**: raw HTML and component syntax (such as `::name`). They are shown as literal text.
- **Images**: only `![caption](inline:<external_id>)` is an image, naming an entry of `inline_images`; its alt text is the caption. An image with any other destination is shown as a link and never loaded.
- **Links**: only `http`, `https` and `mailto` links are links. Any other destination is shown as text.
- A reference inside a code span, code block, or math formula is source text, not an image.

`description` and `format` belong together:

- When the user has edited the post's description in Stationary, an import changes neither of them.
- A partial import that fills an empty description writes its `format` too. When it leaves the description alone, it leaves the format alone.

`inline_images` lists the images a Markdown description shows within its text, as `{ external_id, url }`. They are part of the body, not media: they do not appear in `media` and have no title or tags of their own. The server never picks one as the post's cover; a cover is sent in `cover` ("Post covers").

| Field         | Constraints                                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `external_id` | Stable identity of the image within the post; unique within the post. Only `A`–`Z`, `a`–`z`, `0`–`9`, `-`, `.`, `_` and `~`, at least one character. |
| `url`         | One http(s) URL, or an array of them in order of preference, as for an original.                                                                     |

- `external_id` is limited to these characters because the description carries it inside a Markdown link destination (`inline:<external_id>`). Whitespace, parentheses, brackets and backslashes would change how the link is read, and anything outside these characters could be rewritten when the destination is normalized; any of them is rejected with 400.
- The description references an image as `![caption](inline:<external_id>)`, as many times as it shows it.
- Only entries the description references take effect; the rest are ignored. An image the description references without an entry is shown as a placeholder until an import sends its address.
- Leaving `inline_images` out keeps the addresses of the post's inline images as they are. Sending it sets the address of each listed image the description references; images not listed keep theirs. This holds when the user has edited the description too, for the images the edited description still references, so that a broken image can still be repaired. A new address for an image the server has already downloaded does not download it again. `null` is rejected: leave the field out instead.
- When the description stops referencing an image, by an import or by the user's edit, the server drops that image.
- `inline_images` with `format: "TEXT"`, or with `format` left out, is rejected with 400.
- In a partial import of a post already in the library, inline images follow the description: they are taken only when the import fills an empty description, and ignored otherwise.
- Only raster images are kept. A URL that returns SVG or an HTML page fails the image.

For Zhihu, an image's `external_id` is the `data-original-token` of its `<img>`. Without a usable one, it is the image's file name without the size suffix and the extension, the same as for a column article's cover ("Post covers"), and when the URL has no such name, the Pseudo-ID of the cleaned URL ("Fallback Pseudo-ID Generation"). Zhihu serves one file under several hosts, size suffixes and `?source=` values, so a hash of the whole URL would make the same image a different one on each import. How the client converts Zhihu HTML to Markdown is in [content_model.zh-Hans.md](./content_model.zh-Hans.md) "3.5 客户端负责的清洗".

A Zhihu answer with its question as context:

```json
[
    {
        "external_id": "answer:2000",
        "platform": "ZHIHU",
        "kind": "ANSWER",
        "format": "MARKDOWN",
        "title": "Question title",
        "url": "https://www.zhihu.com/question/1000/answer/2000",
        "description": "First paragraph.\n\n![A caption](inline:v2-0123456789abcdef0123456789abcdef)\n\nEnergy: $E = mc^2$",
        "inline_images": [
            {
                "external_id": "v2-0123456789abcdef0123456789abcdef",
                "url": "https://pic1.zhimg.com/v2-0123456789abcdef0123456789abcdef_r.jpg"
            }
        ],
        "refs": [
            { "kind": "ANSWER_OF", "platform": "ZHIHU", "external_id": "question:1000", "url": "https://www.zhihu.com/question/1000" }
        ],
        "author": { "name": "Author nickname", "external_id": "0123456789abcdef0123456789abcdef", "short_id": "author-url-token" },
        "media": []
    },
    {
        "external_id": "question:1000",
        "platform": "ZHIHU",
        "kind": "QUESTION",
        "title": "Question title",
        "url": "https://www.zhihu.com/question/1000",
        "is_context": true,
        "partial": true,
        "author": { "name": "" },
        "media": []
    }
]
```

#### Post covers

`cover` is an image the platform names as the face of the post, such as the title image of a Zhihu column article or the cover of an X Article. It is neither media nor an inline image: it is not in `media`, has no title or tags of its own, and need not appear in the description. Boards show it in place of the post's first media. The server never picks a cover on its own; a post has one only when an import sends it.

```json
"cover": { "external_id": "v2-0123456789abcdef0123456789abcdef", "url": "https://picx.zhimg.com/v2-0123456789abcdef0123456789abcdef_720w.jpg" }
```

| Field         | Constraints                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------- |
| `external_id` | Stable identity of the image within the post, with the same characters as an inline image's. |
| `url`         | One http(s) URL, or an array of them in order of preference, as for an original.             |

- Leaving `cover` out keeps the post's cover as it is. `null` means the post has no cover, and removes the one it had.
- An `external_id` equal to the current cover's only refreshes its address: an image the server has already downloaded is not downloaded again. A different `external_id` replaces the cover.
- The cover is kept apart from the inline images: when its `external_id` equals an inline image's, the two are still stored and downloaded separately.
- A cover does not depend on `format`; a `TEXT` post may have one.
- In a partial import of a post already in the library, a cover is taken only when the post has none, and `null` is ignored.
- Only raster images are kept, as for inline images.

For a Zhihu column article, `cover` is the article's `title_image`, left out when that is empty. Its `external_id` is the image's file name without the size suffix and the extension, such as `v2-0123456789abcdef0123456789abcdef` from `https://picx.zhimg.com/v2-0123456789abcdef0123456789abcdef_720w.jpg?source=…`; when the URL has no such name, it is the Pseudo-ID of the cleaned URL ("Fallback Pseudo-ID Generation").

#### Partial data

Set `partial: true` when what the client got of a post is incomplete, such as a question that came with an answer and has only its title. Partial data never overwrites what is already saved:

| Case                           | Result                                                                                                                                                                                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The post is not in the library | Created as sent.                                                                                                                                                                                                                                                            |
| The post is in the library     | Only empty fields are filled, and an empty description is filled together with its format and inline images; a cover is set only when the post has none; `kind` and tags are left alone; new media and references are added, existing ones are neither changed nor removed. |
| The post is in the recycle bin | Left there; a full import restores it.                                                                                                                                                                                                                                      |

---

## 5. Integration Checklist (for Synchronization Clients)

- [ ] Have all media items been assigned valid `external_id` tags?
- [ ] Are query parameters stripped from URLs before calculating Pseudo-IDs?
- [ ] For Live Photos, is only the static image URL used to calculate the Pseudo-ID?
- [ ] Are `external_id` values unique within a single post's media list?
- [ ] Are posts sent only as context marked `is_context`, and is `partial` set from what the client actually got?
- [ ] Do post ids of kinds a platform numbers separately carry their prefix ("Post ID Prefixes"), the same one wherever the post appears?
- [ ] Is `kind` set for questions, answers and articles, and does every answer carry an `ANSWER_OF` reference?
- [ ] Is `format: "MARKDOWN"` set on every post whose description is Markdown, and is plain text left as `TEXT`?
- [ ] Does every `inline:<external_id>` in a description have an entry in `inline_images`, with an `external_id` made only of the allowed characters?
- [ ] Is a cover the platform names for a post, such as a Zhihu column's title image, sent in `cover` rather than as media or an inline image?
