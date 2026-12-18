# Media: files, previews and playback

> [简体中文](./media.zh-Hans.md)

How a media's files are stored, how previews are rendered, how audio and video are probed, and how they are played: directly from the original, or through HLS and DASH manifests packaged at request time.

- **Governs**: the media asset tables in `apps/server/src/db/schema` (`media_original`, `media_cover`, `media_preview`, `av_file`, `av_stream`, `media_caption`, `media_lyrics`), `features/media` (`originals.ts`, `cover.ts`, `captions.ts`, `lyrics.ts`, `composition.ts`, `probe.ts`, `preview.ts`, `preview-pipeline.ts`, `release.ts`), `features/playback` (`assembly.ts`, `manifests.ts`, `packaging.ts`), `lib/utils` (`mp4-*.ts`, `hls-manifest.ts`, `dash-manifest.ts`, `preview_renderer.ts`, `preview_profiles.ts`, `vvic.ts`), and the players in `apps/web` and `apps/flutter`.
- **Read before**: adding a media type or file role, changing probing, previews, manifests, packaging or a player.
- **Not covered**: how imported sources are matched, downloaded and failed ([ingest.md](ingest.md)), the queue that runs `download` and `preview` ([job_queue.md](job_queue.md)).

## Principles

1. **Originals are only added, never changed.** Replacing an original deletes the old row and inserts a new one, so probe results never go stale.
2. **One table per kind of thing.** No JSONB catch-alls and no "null in this column means that". Columns that apply to some types only are guarded by CHECK constraints.
3. **Only audio and video need special handling.** Images and PDFs have one original and no streams.
4. **An original can always be played or viewed.** Derived files only make it better; nothing depends on them.
5. **Result tables record results only.** A derived row holds either its file or its `last_error`, never both. Progress lives in the job queue.
6. **The system judges quality, not the user.** Every uploaded file is an original; imports take only the highest quality the platform offers.
7. **Metadata has two layers.** Facts about the media live on `media`; packaging facts live on `av_file` and `av_stream`, and only the playback assembly reads them.
8. **No extra copies.** Playback depends on no derived audio or video: the original plays directly, or the server packages it when a manifest is needed.

Relations are logical; `→` below means a logical reference.

## Tables

```text
media ─┬─ media_original ── file
       │       └─(audio/video)── av_file ── av_stream ── media_caption (EMBEDDED)
       ├─ media_cover ── file
       ├─ media_preview ── file
       ├─ media_caption ── file
       └─ media_lyrics ── file
```

All types use `media`, `media_original`, `media_cover` (where allowed) and `media_preview`. Only audio and video use `av_file`, `av_stream`, `media_caption` and `media_lyrics`.

### media

Besides its identity and descriptive columns ([architecture.md](architecture.md) "Data model"), `media` holds three probed summary columns:

| Column                            | IMAGE                    | VIDEO                                    | LIVE_PHOTO           | AUDIO          | PDF          |
| --------------------------------- | ------------------------ | ---------------------------------------- | -------------------- | -------------- | ------------ |
| `display_width`, `display_height` | Size after EXIF rotation | Video stream size after rotation         | The image original's | Must be null   | Must be null |
| `duration`                        | Must be null             | Longest of the audio and video originals | The video original's | The original's | Must be null |

- Null where a value applies means probing has not finished. Each value comes from one definite original; nothing is "kept from before".
- Lists, sorting and filters read only `media`, joined once to `media_preview` on `(media_id, size)` for the thumbnail.
- When the user changes the type, columns the new type must leave null are cleared in the same statement and the rest are recomputed from the remaining originals.
- `user_edited_fields` and `excluded_source_keys` keep a sync from undoing the user's edits ([ingest.md](ingest.md) "The sync never undoes the user's fixes").

### media_original

```text
media_original  id, media_id, file_id, source_urls, source_key, declared_kind, status, last_error, error_kind, error_source_urls
                CHECK ((status = 'COMPLETED') = (file_id IS NOT NULL))
                CHECK ((source_key IS NULL) = (declared_kind IS NULL))
```

- There is no role column. What an original is follows from its content: a video stream makes it the video original, audio streams only make it an audio original, an image makes it the image original.
- `declared_kind` (`VIDEO`, `AUDIO`, `IMAGE`, `PDF`) exists only on imported originals and must match the probe before the download completes, so a completed imported original's declaration and content always agree.
- `source_urls` and `source_key` belong to imports. An uploaded original has neither and is `COMPLETED` when inserted.
- `status` means downloaded and probed; a failed probe is `FAILED`. The error columns follow [ingest.md](ingest.md) "Source row state".

### media_cover

```text
media_cover  id, media_id (unique), origin (FILE|EMBEDDED), file_id, original_id → media_original,
             source_urls, source_key, status, last_error, error_kind, error_source_urls
             CHECK ((origin = 'EMBEDDED') = (original_id IS NOT NULL))
             CHECK ((status = 'COMPLETED') = (file_id IS NOT NULL))
```

- `FILE`: uploaded by the user or sent with an import. `EMBEDDED`: extracted from an original, such as album art; inserted only once extracted.
- At most one cover per media. When both kinds exist, `FILE` wins and no `EMBEDDED` row is kept.
- Only VIDEO, AUDIO and PDF can have a cover. An uploaded cover is never replaced or joined by an imported one.

### media_preview

```text
media_preview  id, media_id, size (SMALL|MEDIUM|LARGE), source_file_id, recipe_version,
               file_id, width, height, last_error
               unique(media_id, size)
               CHECK ((file_id IS NOT NULL) <> (last_error IS NOT NULL))
               CHECK ((file_id IS NULL) = (width IS NULL AND height IS NULL))
```

- Rendered by the system as AVIF with long edges of 360, 720 and 1440 pixels. Every media gets all three sizes.
- `source_file_id` records which file (cover or original) the row was rendered from. A row is current only while `source_file_id` is the media's current preview source and `recipe_version` is the current recipe, so writers never delete previews when a cover or original changes: the `preview` pipeline compares and renders again. Failure rows work the same way: scans skip a failure on the current source and recipe; a new recipe, a new source, a regenerate or a retry renders again.
- AI reads the LARGE preview (falling back to MEDIUM, then SMALL) and hashes the file named by `source_file_id`, so a recipe change does not trigger new descriptions or embeddings.

### av_file

```text
av_file  id, file_id (unique), container, duration, bitrate, fragmented,
         init_size, index_offset, index_size, timescale, earliest_presentation_time
         CHECK: the last five are all null or all set; with a sidx, fragmented must be true
```

- One row per audio or video original.
- `fragmented`: whether the `moov` has an `mvex`. A fragmented file enters manifests only through its `sidx`; it cannot be packaged at request time, so a fragmented file without a `sidx` stays out of manifests.
- The last five come from the `sidx`, present only for a fragmented MP4 with one. Such a file is referenced by byte range: the init segment is `[0, init_size)`, the index `[index_offset, index_offset + index_size)`. A plain MP4 is packaged at request time and its segment index is not stored here.

### av_stream

```text
av_stream  id, av_file_id, stream_index, type (VIDEO|AUDIO|SUBTITLE),
           codec, codec_string, bitrate, language, label, is_default,
           width, height, rotation, frame_rate, channels, sample_rate
           unique(av_file_id, stream_index)
```

CHECK constraints: video streams have width and height and only they have rotation and frame rate; rotation is 0, 90, 180 or 270; audio streams have channels and only they have a sample rate; subtitle streams have no `codec_string`.

- **`codec`** is ffprobe's `codec_name` (`h264`, `hevc`, `av1`, `aac`, `opus`, `ac3`, `webvtt`, `hdmv_pgs_subtitle` and so on), stored as is. Display names such as "HEVC" are mapped by the clients.
- **`codec_string`** is the RFC 6381 string (`avc1.640028`, `hvc1.2.4.L153.B0`, `mp4a.40.2`, `ec-3`), parsed from the sample entry's configuration box in the init segment, never guessed. Only streams inside MP4 or fragmented MP4 have one, which is every stream that can enter a manifest. It feeds HLS `CODECS`, DASH `codecs` and the clients' `MediaSource.isTypeSupported()`.
- **`width`, `height`** are the coded size; the display size follows with `rotation`, read from the display matrix (a portrait phone video is usually 1920×1080 rotated 90°).
- **Album art** is not a stream here: ffprobe reports it as a video stream with `attached_pic`, and it becomes an `EMBEDDED` cover.
- **`language`, `label`, `is_default`** come from the probe, are overridden by the import's declaration, and can then be edited by the user. A file is probed once, so user edits are never overwritten.
- A media has at most one default audio track across all its originals, checked by the application.

### media_caption

```text
media_caption  id, media_id, origin (FILE|EMBEDDED), language, label, is_default,
               vtt_file_id, source_file_id, source_stream_id → av_stream,
               source_urls, source_key, status, last_error, error_kind, error_source_urls
               partial unique (media_id) WHERE is_default
```

- `FILE`: an external caption file. `source_file_id` keeps the original file (SRT, ASS and so on) as an original; `vtt_file_id` holds the WebVTT conversion.
- `EMBEDDED`: a text subtitle stream extracted from an original, pointing at its `av_stream`; inserted only once extracted. A failed extraction is `UNREADABLE` with no addresses.
- Image subtitles (PGS, VobSub) are not extracted; they stay as rows in `av_stream`.

### media_lyrics

```text
media_lyrics  id, media_id, origin (FILE|EMBEDDED), language, label, is_default,
              timing (NONE|LINE|WORD), lrc_file_id, source_file_id, original_id → media_original,
              source_url, source_key, status, last_error
              partial unique (media_id) WHERE is_default
```

- The same shape as captions, with `original_id` in place of `source_stream_id` (lyrics live in tags, not streams) and `lrc_file_id` in place of `vtt_file_id`. All lyrics are stored as LRC.
- Today only embedded plain lyrics exist: read from ID3 USLT (`lyrics-<lang>` or `lyrics-<description>-<lang>`; `XXX`, `und` and `zxx` mean no language), M4A `©lyr` (`lyrics`) and Vorbis comments (`LYRICS` or `UNSYNCEDLYRICS`, in stream tags for Ogg). They are stored with `timing = NONE`; the first becomes the default. The playback DTO carries `lyrics[]`, but no client shows them yet.
- Not built: timed lyrics (ffmpeg does not read ID3 SYLT; tag text that is already timed LRC is stored as `NONE`), external lyrics files, and lyrics in the import payload.

## Composition

| Type       | Originals                                                           | Cover   |
| ---------- | ------------------------------------------------------------------- | ------- |
| VIDEO      | Exactly one with a video stream, plus any number of audio-only ones | Allowed |
| AUDIO      | One                                                                 | Allowed |
| LIVE_PHOTO | One image and one with a video stream                               | No      |
| IMAGE      | One                                                                 | No      |
| PDF        | One                                                                 | Allowed |

- One write entry point checks these rules (`composition.ts`). Uploads and edits check the probed kind; imports check the declared `kind` at the API and each original again at download, so imports need no check after downloading.
- A media's audio tracks are all `AUDIO` streams of all its originals. Several audio streams in one file and separate audio files are handled the same way.
- There is one video original. If it holds several video streams, only the first counts; alternate versions and camera angles are not supported.

## Previews

| Type              | Preview source                       |
| ----------------- | ------------------------------------ |
| VIDEO             | The cover, else a frame of the video |
| AUDIO             | The cover, else no preview           |
| PDF               | The cover, else the first page       |
| IMAGE, LIVE_PHOTO | The image original                   |

- Media are one subject kind of the `preview` pipeline; inline images and post covers are two more: inline images have their own size and recipe version, post covers use the media sizes and recipe ([job_queue.md](job_queue.md) "Subject kinds", [content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图"). Opening a source, rendering and recording failures are shared; this section covers what is particular to media.
- The frame, scaling and encoding are written in the recipe code and versioned by `MEDIA_RECIPE_VERSION`, not stored. Each size is a profile in `lib/utils/preview_profiles.ts` that bounds either the long edge (the media sizes) or the width alone (an inline image's READING size, with its own `INLINE_IMAGE_RECIPE_VERSION`); a profile never upscales. An animated image renders its first frame.
- Previews strip metadata (`-map_metadata -1`), so EXIF and GPS never reach them.
- **Web image viewing.** The web stage and lightbox load the `LARGE` preview by default for images and Live Photos rather than fetching the original automatically (reducing bandwidth and avoiding client-side HEIC WASM decoding). In preview mode, a bottom-right "View Original" pill (showing a spinner while fetching and fading out smoothly once loaded), intentionally zooming (at least `1.1×`) past the preview's pixel dimensions, or setting the device-local "Image display" preference to "Original" loads the original and fades it in over the preview; when no preview exists, the viewer falls back to the original directly.
- **Memory.** The `preview` pipeline runs at most two renders per process (`concurrency: 2`), counting the renders of every kind, media and inline images alike. A 2 GiB container was once killed by several `magick` processes at once. Decoders and SVT-AV1 size their threads by the host's cores, not the container's CPU limit, and each thread has its own frame buffers, so FFmpeg runs with `-threads 2` and `-svtav1-params lp=1`. Measured with 2 CPUs: an 8K HEVC frame went from 1917 to 679 MiB, 4K HEVC 10-bit from 1046 to 398, 4K H.264 from 816 to 267, with the same time. ImageMagick decodes JPEG at twice the preview size (`-define jpeg:size=…`; a 48 MP JPEG from about 700 to about 200 MiB with near-identical output) and runs with `-limit memory 256MiB -limit map 512MiB`, since Alpine's Q16-HDRI build sizes its limit by host memory and would otherwise never spill to disk. In a 2 GiB, 2 CPU container, mixed formats peaked at 572, 864 and 918 MiB with one, two and three renders; three 8K HEVC renders at once reach 1977 MiB, and more than two renders do not add throughput on two CPUs.
- **`.vvic` images.** Douyin's VVC (H.266) still images are HEIF files whose primary item is a VVC intra frame. Neither ImageMagick nor FFmpeg opens the container (Alpine's libheif has no VVC plugin and rejects Douyin's draft-style `vvcC`; FFmpeg's MP4 demuxer does not know `vvc1` items), but FFmpeg decodes a raw VVC stream. `lib/utils/vvic.ts` therefore reads the container itself: the size from `ispe` for probing, and the parameter sets from `vvcC` plus the image data from `iloc` written as an Annex B stream for FFmpeg to scale and encode. Limits, all accepted for now:
    - Only a single image: `grid`, `irot`, `imir` and `clap` are rejected (the original fails); auxiliary images such as alpha are ignored.
    - `vvcC` is read heuristically, finding the start that makes the parameter set arrays end exactly at the box end with matching NAL types; another encoder version may not parse.
    - Probing reads `ispe` only and does not decode, so a corrupt stream fails only when rendering.
    - The stream carries no colour information and previews carry no ICC profile, so wide-gamut images may look washed out.
    - Quality is set by SVT-AV1 `crf` rather than ImageMagick `quality`, and sizes are rounded to even numbers.
    - The renderer picks the path by file extension; a file typed `image/vvic` with another extension takes the wrong path.
    - Browsers and Flutter cannot show the original, so the full image is only seen at preview size until a transcode exists.

## Probing

Each original is probed in the same `download` run that fetched it, and everything is written in one transaction:

- **Audio and video**: ffprobe plus `sidx` parsing fill `av_file` and `av_stream` (with `codec_string` and `rotation`); `attached_pic` becomes an `EMBEDDED` cover; text subtitles are extracted to WebVTT as `EMBEDDED` captions; tag lyrics become `EMBEDDED` lyrics; display size and duration are written to `media`.
- **Images**: the EXIF-rotated size is written to `media`.
- **Live Photo**: size from the image original, duration from the video original; replacing one original reprobes only that one.
- **External captions** are converted as soon as they are downloaded.

A file ffprobe cannot read is rejected input: the original is `FAILED` and `UNREADABLE`. An imported original whose probed kind differs from its declaration is `KIND_MISMATCH` and nothing of it is kept ([ingest.md](ingest.md) "Error kinds").

Originals uploaded by the user skip `download`: the request probes them outside the transaction, checks the composition, and writes everything in one transaction as `COMPLETED`, or returns 400 and writes nothing. When editing, imported originals not yet downloaded count by their declared kind, so failed ones can still be replaced or deleted.

Descriptive tags (ID3, EXIF) are not extracted. The capture time is not `published_time`, which means the time the item was published on its platform; a separate `captured_time` can be backfilled from originals later. GPS is never stored.

## Playback assembly

One module (`features/playback/assembly.ts`) does every playback read. The detail DTO and both manifests go through it; no other code joins these tables.

1. Loads originals, `av_file`, `av_stream`, captions, lyrics, cover and previews by media id, one `WHERE media_id IN (…)` query per table, joined in memory.
2. Picks the video stream: the first video stream of the video original.
3. Lists all audio tracks and marks the default.
4. Decides whether a manifest is needed ("When to offer a manifest"). If so, finds a source for every stream that goes into it, in order: a single-stream fragmented MP4 with a `sidx` is referenced by byte range; a plain MP4, MOV or M4A is packaged at request time; anything else stays out of the manifest. If the video stream cannot go in, the media gets no manifest and plays directly only.
5. Attaches captions.

The server does not judge codec support. Every stream goes out with its `codec_string` and the client decides.

```text
playback
  direct_url        the original, always present
  hls_url, dash_url only when a manifest is needed and the video stream can go in
  video             { codec, codec_string, width, height, rotation, frame_rate }
  audio_tracks[]    { id, codec, codec_string, language, label, is_default, channels, in_direct, in_manifest }
  captions[]        { id, language, label, is_default, vtt_url }
  lyrics[]          { id, language, label, is_default, timing, lrc_url }
```

## Playback

### When to offer a manifest

**Play the original whenever it gives the viewer what they need; use a manifest only otherwise.** Packaging happens only when a manifest is used and the original is not a fragmented MP4, so most playback reads the original straight from S3.

`direct_url` is always present. `hls_url` and `dash_url` are added, when the video stream can go into a manifest, if any of these holds:

- several originals (external audio, or video and audio stored apart);
- several audio tracks, in one file or not;
- captions. Our players attach WebVTT directly, but an external player takes one URL, so captions must be in the manifest for it.

| Media                              | Web                                                                                                                                                                                                 | Flutter                         | External player                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------- |
| One original, one audio track      | Direct; the player attaches captions                                                                                                                                                                | Same                            | The original without captions; the manifest with them |
| One original, several audio tracks | Direct with the default track. Safari switches in place (`audioTracks`); other browsers play only the first track, so picking another switches to the manifest, and picking the first switches back | Direct, switching in the player | The original; the player switches                     |
| Several originals                  | Direct while the picked track is in the original; the manifest for an external track; the manifest from the start if the default is external                                                        | Manifest                        | The manifest                                          |

Clients only ask whether direct playback gives them what they need; whether to package is the server's decision.

### Two manifests

Both are built per request, never stored, and reference the same bytes.

**DASH**

- Fragmented originals use `SegmentBase` with `init_range` and `index_range`; the player reads the `sidx` itself.
- Packaged streams use `SegmentTemplate` with `SegmentTimeline`, pointing at the packaging URLs.
- The whole Period shares one `presentationTimeOffset`: the smallest earliest presentation time of the chosen streams, converted to each stream's timescale. Zeroing each file separately would erase the offset that already exists between video and audio (B-frames, AAC priming) and break lip sync.
- One AdaptationSet per audio language, with `lang` and `Label`; the default has `Role` main. Captions are a `text/vtt` AdaptationSet.

**HLS**

- The master playlist has one `EXT-X-STREAM-INF` for the single video rendition, with `CODECS`, `RESOLUTION`, `BANDWIDTH` and an `AUDIO` group; one `EXT-X-MEDIA TYPE=AUDIO` per track with `LANGUAGE`, `NAME` and `DEFAULT`; captions as `EXT-X-MEDIA TYPE=SUBTITLES` for external players.
- Each stream's media playlist is built per request. Fragmented originals use `EXT-X-MAP` for the init segment and `EXT-X-BYTERANGE` per segment, from the `sidx` read and cached per file. Packaged streams point `EXT-X-MAP` and every segment at the packaging URLs.

### Protocol per client

| Client                                | Protocol                                                                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Web                                   | HLS when a manifest is used. DASH is an advanced option in the player's "Playback" settings, with no automatic fallback |
| iOS and macOS (Flutter)               | HLS; AVPlayer has no DASH                                                                                               |
| Android (Flutter)                     | Either                                                                                                                  |
| External players (VidHub, SenPlayer…) | Both offered                                                                                                            |

No automatic fallback: silently switching to DASH after an HLS error would hide HLS problems and make it unclear which protocol a playback used.

### Web player

The web uses only our wrapped player, never the browser's native controls. Only the media element changes with the source (a plain `<video>` for the original, `hlsjs-video` or `dash-video` for manifests); the audio menu, captions and support checks above it are shared:

- The audio menu lists `playback.audio_tracks`; the selection is the user's pick, not the engine's list.
- Captions are added as text tracks from WebVTT, not taken from the manifest.
- Support is checked per stream with `MediaSource.isTypeSupported(codec_string)`. Unsupported audio tracks are not listed; an unsupported video stream suggests downloading the original.

**The picked audio track decides the source.** A track comes from the original if it is in the original and the browser can switch tracks in a file (`'audioTracks' in HTMLMediaElement.prototype`, only Safari today) or it is the file's first track, and the original's container plays in the browser (not MKV). Otherwise it comes from the manifest if there is one. A track neither can give (an external MP3, say) is listed but disabled, with the reason. Every pick decides again, in both directions, so segments stop passing through the server as soon as the original will do. When the source does not change, the switch happens in place: `audioTracks[i].enabled` on the original (tracks map to `stream_index` order; Safari may not enable the picked one on open, so it is set again on `loadedmetadata`), or the engine's track list on a manifest.

**Switching sources does not interrupt.** The player remembers position, duration, play state and rate, draws the current frame to a canvas over the video and shows a spinner; time, progress bar and play button stay frozen until the new element plays at the same position. hls.js starts there directly with `startPosition` and `audioPreference`; the original and DASH seek on `loadedmetadata`, and DASH selects its track once the engine lists it. A paused player stays paused. Measured locally: original to HLS starts in about one second (before, about 1.5 s with a black frame and the clock at 0:00); back to the original takes tens of milliseconds.

- **HLS uses hls.js in every browser**, on MSE (Chrome, Edge, Firefox, desktop Safari) or ManagedMediaSource (iOS 17.1 and later), so track lists and quality data are the same everywhere. Before iOS 17.1 only direct playback works.
- **DASH needs an audio track bridge.** Video.js's `dash-video` does not fill `media.audioTracks`, so the player maps dash.js `getTracksFor('audio')` into it and calls `setCurrentTrack()` on a switch. Remove the bridge when Video.js does this itself.
- "Playback" in the player settings always shows whether the current source is the original, HLS or DASH; the manifest protocol choice is stored locally.

### External players

An external player takes one URL, sends no cookie and does not refresh the manifest mid-playback. So the manifest URL carries a revocable playback token, and manifests reference our own stable addresses, never expiring presigned URLs: fragmented original segments redirect (302) to a presigned S3 URL; packaged segments are served by the server. The rest of the authentication design is settled when an external player is integrated.

### Quality labels

Quality is labelled by the short edge, `min(width, height)`, which rotation does not change.

### Just-in-time packaging

A plain MP4 cannot go into a manifest as is: HLS segments must be MPEG-TS or fragmented MP4, and DASH `SegmentBase` needs a fragmented MP4 with a `sidx`. Yet a plain MP4 holds the same samples, only indexed in `moov` and interleaved in `mdat`. Packaging builds fragmented MP4 segments of one stream at request time, without touching the original or storing a copy, as nginx-vod-module, Unified Origin and AWS MediaPackage do.

- **Input**: unfragmented ISO BMFF (MP4, MOV, M4A), `moov` at the start or the end.
- **Segment index**: `moov` is read with Range requests and each stream's segments are computed from its sample tables (`stsz`, `stco`/`co64`, `stsc`, `stts`, `ctts`, `stss`): video cut at keyframes near 6 seconds, each audio stream cut on its own near 6 seconds (neither protocol requires aligned boundaries, so each file's index is independent). The index is cached per file in Redis and can be recomputed at any time; originals never change, so it never needs invalidating.
- **Init segment**: a single-stream `moov` built from the original's `trak`, sample entry copied as is, plus `mvex`.
- **Segments**: a `moof` (`tfdt` and `trun` with durations, sizes, sync flags and composition offsets) followed by an `mdat` whose bytes are read from the original by range. No decoding, no ffmpeg.
- **Timing**: the `elst` is folded into signed composition offsets in `trun` (version 1); the init segment has no `edts`, and `tfdt` uses the original's decode time. Segment time is the original's presentation time, no stream is zeroed alone, and packaged streams start at offset 0 in manifests.
- **Addresses**: `/api/internal/media/:id/packaged/:streamId/init.mp4` and `…/:segment.m4s`, signed like the manifest.
- **Reading the original**: ffmpeg interleaves audio and video sample by sample, so one 6-second segment is scattered over about 180 byte runs, and one Range request each made a segment take seconds. Runs less than 32 KiB apart are merged into one read (the other stream's bytes are dropped), each read at most 1 MiB, streamed as it arrives, with reads running ahead up to 32 reads or 4 MiB. A segment now takes a few requests and 0.2 to 0.4 seconds instead of about 6.
- **Cost**: these bytes pass through the server, which cannot redirect to S3. CPU cost is small, and it only happens when a manifest is used for a non-fragmented original.
- **Dependency**: mp4box.js parses `moov` and builds the init segment. `moof` is written by hand, because mp4box.js `createFragment` needs samples already in memory.

## Live Photo

- One image original and one video original, told apart by content.
- The video original plays; if the client cannot decode it, only the still is shown.
- Originals are never modified, which keeps Apple's content identifier that pairs the image and video.
- Android Motion Photos (a JPEG with an MP4 appended) are treated as plain images for now.

## Lifecycle

Every record owns its own File; none is shared.

- **Deleting an original** (replacing included) deletes, in the same transaction, its `av_file`, `av_stream` and the `EMBEDDED` captions, lyrics and cover extracted from it, marks their Files `DELETED`, and reports the change so previews and AI follow.
- **Deleting or replacing a cover** deletes the cover row and marks its File `DELETED`; previews follow because their source changed.
- Deleting or replacing an imported original, caption or cover adds its key to `media.excluded_source_keys`, so the next sync does not bring it back.
- **Copying a media** into another library, as when a context post is copied ([content_model.zh-Hans.md](content_model.zh-Hans.md) "4.5 跨库移动"), gives the copy files of its own: its originals, file captions and cover are inserted `PENDING` with the file to copy in `copy_file_id`, and the `download` pipeline copies each inside S3 ([ingest.md](ingest.md) "Source row state"). Probes, previews and what is extracted from an original are derived again from the copies.
- **Deleting a media** keeps the media row as history and releases its asset rows and files ([architecture.md](architecture.md) "The recycle bin and deletion").
- S3 objects of `DELETED` files are removed by the daily cleanup after 30 days.

## Support boundaries

Support has edges; outside them the UI states the reason instead of treating it as a fault.

| Original                                                                | Web                                                                              | Flutter                           | External player                                     |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------- |
| MP4, one audio track                                                    | ✓ Direct                                                                         | ✓ Direct                          | ✓ The original                                      |
| MP4, several embedded audio tracks                                      | ✓ Direct first; Safari switches in place, others switch to the packaged manifest | ✓ Direct, switching in the player | ✓ The original                                      |
| MP4 plus external audio (MP4, M4A or fragmented MP4)                    | ✓ Direct while the track is in the original, else the manifest                   | ✓ Manifest                        | ✓ The manifest                                      |
| Fragmented video plus fragmented audio (as on Bilibili)                 | ✓ Manifest                                                                       | ✓ Manifest                        | ✓ The manifest                                      |
| External captions                                                       | ✓ Attached by the player                                                         | ✓ Attached by the player          | ✓ In the manifest when the video can go in          |
| Embedded text subtitles (SRT, ASS, mov_text)                            | ✓ Extracted to WebVTT (ASS loses styling)                                        | ✓ Same                            | ✓ Read by the player                                |
| Embedded image subtitles (PGS, VobSub)                                  | ✗                                                                                | ✗                                 | ✓ Read by the player                                |
| MKV video                                                               | ✗                                                                                | Android ✓ direct; iOS ✗           | ✓ The original, without external tracks or captions |
| External audio as MP3, FLAC, ADTS AAC, Opus/Ogg, WebM, MKA              | Track unavailable                                                                | Track unavailable                 | Track unavailable                                   |
| External fragmented MP4 audio without a `sidx`, or with several streams | Track unavailable                                                                | Track unavailable                 | Track unavailable                                   |
| A codec the client cannot decode (AC3 in Chrome)                        | Track not listed; video suggests downloading the original                        | Same                              | Up to the player                                    |

The last rows can be closed step by step: separate audio formats can be added to packaging one by one (each is "parse frames, wrap in fragmented MP4"), and codec support needs transcoding (see "Later options").

Still unverified on devices: whether AVPlayer actually changes the heard language after switching an embedded MP4 track (the simulator switches state but has no sound); whether AVPlayer plays a moment of the system-language track before the default one with external audio over HLS; which external players read WebVTT from an HLS manifest.

## Later options

None of these is planned; they set directions the current code must not block.

- **Tidying originals** (a per-library switch, off by default, user uploads only): merge external tracks and captions into the main file with `-c copy`, and move `moov` to the front. No transcoding and no splitting into single-stream files, which would leave a video without sound when downloaded. It fits "originals are only added": insert the tidied original, delete the old one, probe again. Imported media are excluded because syncs match originals by `source_key`. **Keep now**: no code may assume an original's bytes never change after upload, such as deduplicating by original hash.
- **Renditions (`av_rendition`)**, mainly for sharing, where the viewer's device and network are unknown and many viewers should read from S3 or a CDN directly:

    ```text
    av_rendition  id, media_id, source_stream_id → av_stream, recipe, recipe_version, file_id, last_error
                  unique(source_stream_id, recipe); CHECK ((file_id IS NOT NULL) <> (last_error IS NOT NULL))
    ```

    Recipes such as `video-1080`, `video-720`, `audio-aac`, or `remux`. Generated only when the user asks (say, "make a compatible version" when sharing), with the space shown and deletable. Like previews, a row is a result or a final failure, with its own `av_file` and `av_stream`. The assembly would prefer a rendition over packaging.

- **A WebDAV folder per media** for external players (`movie.mp4`, `movie.zh.vtt`), filling the gap where an external player cannot get captions because the video cannot go into a manifest.

## Why it is this way

| Practice                                                                               | Seen in                                             |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A media object carries summaries (duration, quality); per-stream detail one level down | YouTube Data API `contentDetails` and `fileDetails` |
| Rotation stored per stream                                                             | Jellyfin `MediaStream`                              |
| The same CMAF segments served as DASH to web and Android, HLS to Apple                 | YouTube                                             |
| Only originals stored; HLS and DASH segments packaged from MP4 per request             | nginx-vod-module, Unified Origin, AWS MediaPackage  |
| Play the original when possible; remux or transcode only when not                      | Jellyfin, Plex                                      |
| Capture time as its own field, separate from publish time                              | Immich, Apple Photos                                |

- **Most playback never touches the server.** The original streams from storage with Range requests; only media that needs a manifest and is not fragmented pays for packaging through the server.
- **Nothing to keep in sync.** With no stored copies there are no renditions to migrate when a recipe changes, and the packaging index can be rebuilt at any time.
- **The client decides codecs.** Support differs by browser and even by hardware (HEVC in Chrome depends on a hardware decoder; AC3 plays in Safari but usually not in Chrome), which the server cannot know.
- **Clear support boundaries** instead of endless workarounds: formats outside them are listed as unavailable, with the reason.

## Rejected alternatives

| Alternative                                                                         | Why not                                                                                                                          |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| A `Track` table for every file role                                                 | Meaning inferred from column combinations, metadata in three places, hard-coded codec strings, no multi-language audio           |
| Storing remuxed copies as a precondition for playback                               | Doubles storage, which most users would not accept                                                                               |
| Converting containers in each player (mp4box.js into MSE, native muxing, media_kit) | Complexity spread over every client, and external players still left out                                                         |
| Remuxing with ffmpeg on the server in real time                                     | A long-lived process proxying bytes per session conflicts with reading originals from S3; packaging does the same without ffmpeg |
| Letting users upload their own low-quality versions                                 | Quality is the system's judgement; every upload is an original                                                                   |
| Importing the platform's low-quality versions                                       | Duplicate files with no use once the highest quality is kept                                                                     |
| Automatic fallback from HLS to DASH                                                 | Hides HLS errors and makes playback hard to diagnose                                                                             |
| Filling `published_time` from EXIF or ID3 capture time                              | A different fact; it gets its own `captured_time` when needed                                                                    |
| Decoding `.vvic` through libheif (with vvdec)                                       | Alpine has no `vvdec` package, and libheif rejects Douyin's `vvcC` before decoding (`ptl_present_flag=0 is not supported`)       |
