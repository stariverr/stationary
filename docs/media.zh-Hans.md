# 媒体：文件、预览图和播放

> 本文译自英文原文 [media.md](./media.md)，内容以英文为准。

媒体的文件怎么存、预览图怎么生成、音视频怎么探测，以及怎么播放：直接播放原件，或者通过请求时打包的 HLS 和 DASH 清单。

- **管辖范围**：`apps/server/src/db/schema` 里的媒体资产表（`media_original`、`media_cover`、`media_preview`、`av_file`、`av_stream`、`media_caption`、`media_lyrics`）、`features/media`（`originals.ts`、`cover.ts`、`captions.ts`、`lyrics.ts`、`composition.ts`、`probe.ts`、`preview.ts`、`preview-pipeline.ts`、`release.ts`）、`features/playback`（`assembly.ts`、`manifests.ts`、`packaging.ts`）、`lib/utils`（`mp4-*.ts`、`hls-manifest.ts`、`dash-manifest.ts`、`preview_renderer.ts`、`preview_profiles.ts`、`vvic.ts`），以及 `apps/web` 和 `apps/flutter` 里的播放器。
- **什么时候读**：新增媒体类型或文件用途，修改探测、预览图、清单、打包或播放器之前。
- **不包括**：导入的来源怎么匹配、下载和失败（[ingest.md](ingest.zh-Hans.md)），运行 `download` 和 `preview` 的队列（[job_queue.md](job_queue.zh-Hans.md)）。

## 原则

1. **原件只增不改。** 替换原件就是删掉旧行、插入新行，所以探测结果永远不会过期。
2. **一张表只放一类东西。** 不用 JSONB 杂物箱，也不靠"这列为空表示什么"。只适用于部分类型的列，用 CHECK 约束。
3. **只有音视频需要特殊处理。** 图片和 PDF 只有一个原件，没有流。
4. **原件随时都能播放或查看。** 派生文件只是让它更好，没有东西依赖它们。
5. **结果表只记结果。** 派生的行要么有文件，要么有 `last_error`，不会两者都有。进度在任务队列里。
6. **质量由系统判断，不由用户判断。** 用户上传的文件一律是原件；导入只取平台提供的最高画质。
7. **元数据只分两层。** 媒体层面的事实在 `media` 上；打包用的事实在 `av_file` 和 `av_stream` 上，只有播放组装读取。
8. **不多存副本。** 播放不依赖任何派生的音视频：原件直接播放，需要清单时由服务端打包。

关系都是逻辑关联；下文的 `→` 表示逻辑引用。

## 表

```text
media ─┬─ media_original ── file
       │       └─(音视频)── av_file ── av_stream ── media_caption（EMBEDDED）
       ├─ media_cover ── file
       ├─ media_preview ── file
       ├─ media_caption ── file
       └─ media_lyrics ── file
```

所有类型都用 `media`、`media_original`、`media_cover`（允许时）和 `media_preview`。只有音视频用 `av_file`、`av_stream`、`media_caption` 和 `media_lyrics`。

### media

除了身份和描述类的列（[architecture.md](architecture.zh-Hans.md) "数据模型"），`media` 还有三个探测得到的摘要列：

| 列                                | IMAGE                | VIDEO                  | LIVE_PHOTO     | AUDIO      | PDF      |
| --------------------------------- | -------------------- | ---------------------- | -------------- | ---------- | -------- |
| `display_width`、`display_height` | 按 EXIF 旋转后的宽高 | 视频流旋转后的宽高     | 图片原件的宽高 | 必须为空   | 必须为空 |
| `duration`                        | 必须为空             | 音视频原件里最长的时长 | 视频原件的时长 | 原件的时长 | 必须为空 |

- 适用的类型下为空，表示还没探测完。每个值都来自一个确定的原件，没有"保留旧值"的情况。
- 列表、排序和筛选只读 `media`，再按 `(media_id, size)` 连一次 `media_preview` 取缩略图。
- 用户改类型时，新类型必须为空的列在同一条语句里清空，其余的按剩下的原件重算。
- `user_edited_fields` 和 `excluded_source_keys` 让同步不撤销用户的修改（[ingest.md](ingest.zh-Hans.md) "同步不撤销用户的修复"）。

### media_original

```text
media_original  id, media_id, file_id, source_urls, source_key, declared_kind, status, last_error, error_kind, error_source_urls
                CHECK ((status = 'COMPLETED') = (file_id IS NOT NULL))
                CHECK ((source_key IS NULL) = (declared_kind IS NULL))
```

- 没有 role 列。一个原件是什么，看它的内容：有视频流就是视频原件，只有音频流就是音频原件，是图片就是图片原件。
- `declared_kind`（`VIDEO`、`AUDIO`、`IMAGE`、`PDF`）只有导入的原件有，下载完成前必须和探测结果一致，所以已完成的导入原件，声明和内容总是一致的。
- `source_urls` 和 `source_key` 属于导入。上传的原件两者都没有，插入时就是 `COMPLETED`。
- `status` 表示下载并探测完成；探测失败记为 `FAILED`。错误列见 [ingest.md](ingest.zh-Hans.md) "来源行的状态"。

### media_cover

```text
media_cover  id, media_id (unique), origin (FILE|EMBEDDED), file_id, original_id → media_original,
             source_urls, source_key, status, last_error, error_kind, error_source_urls
             CHECK ((origin = 'EMBEDDED') = (original_id IS NOT NULL))
             CHECK ((status = 'COMPLETED') = (file_id IS NOT NULL))
```

- `FILE`：用户上传的，或者导入时带的。`EMBEDDED`：从原件里提取的，比如专辑封面；提取完成后才插入。
- 一个媒体最多一个封面。两种都有时用 `FILE`，不保留 `EMBEDDED` 的行。
- 只有 VIDEO、AUDIO 和 PDF 能有封面。用户上传的封面永远不会被导入的封面替换，导入的也不会再插进来。

### media_preview

```text
media_preview  id, media_id, size (SMALL|MEDIUM|LARGE), source_file_id, recipe_version,
               file_id, width, height, last_error
               unique(media_id, size)
               CHECK ((file_id IS NOT NULL) <> (last_error IS NOT NULL))
               CHECK ((file_id IS NULL) = (width IS NULL AND height IS NULL))
```

- 由系统生成，格式为 AVIF，长边分别为 360、720 和 1440 像素。每个媒体都生成三档。
- `source_file_id` 记录这一行由哪个文件（封面或原件）生成。只有 `source_file_id` 是媒体当前的预览图来源、`recipe_version` 是当前配方时，这一行才算最新，所以封面或原件变了时，写入方不删预览图：`preview` 流水线比较后重新生成。失败行同理：扫描跳过当前来源和配方上的失败；配方升级、来源变化、重新生成或重试都会让它重新生成。
- AI 读 LARGE 预览图（缺失时退到 MEDIUM、SMALL），哈希取 `source_file_id` 指向的文件，所以配方升级不会触发重新描述和重新计算向量。

### av_file

```text
av_file  id, file_id (unique), container, duration, bitrate, fragmented,
         init_size, index_offset, index_size, timescale, earliest_presentation_time
         CHECK：后五列同时为空或同时有值；有 sidx 时 fragmented 必须为真
```

- 每个音视频原件一行。
- `fragmented`：`moov` 里有没有 `mvex`。分片的文件只能靠 `sidx` 进清单，不能在请求时打包，所以不带 `sidx` 的分片文件不进清单。
- 后五列来自 `sidx`，只有带 `sidx` 的分片 MP4 才有。这类文件按字节范围引用：init 段是 `[0, init_size)`，索引是 `[index_offset, index_offset + index_size)`。普通 MP4 在请求时打包，它的分片索引不存在这里。

### av_stream

```text
av_stream  id, av_file_id, stream_index, type (VIDEO|AUDIO|SUBTITLE),
           codec, codec_string, bitrate, language, label, is_default,
           width, height, rotation, frame_rate, channels, sample_rate
           unique(av_file_id, stream_index)
```

CHECK 约束：视频流有宽高，并且只有视频流有旋转和帧率；旋转只能是 0、90、180 或 270；音频流有声道数，并且只有音频流有采样率；字幕流没有 `codec_string`。

- **`codec`** 是 ffprobe 的 `codec_name`（`h264`、`hevc`、`av1`、`aac`、`opus`、`ac3`、`webvtt`、`hdmv_pgs_subtitle` 等），原样存储。"HEVC"这类显示名称由客户端映射。
- **`codec_string`** 是 RFC 6381 字符串（`avc1.640028`、`hvc1.2.4.L153.B0`、`mp4a.40.2`、`ec-3`），从 init 段里 sample entry 的配置盒解析出来，从不靠猜。只有 MP4 或分片 MP4 里的流才有，而能进清单的流都是这种。它用于 HLS 的 `CODECS`、DASH 的 `codecs`，以及客户端的 `MediaSource.isTypeSupported()`。
- **`width`、`height`** 是编码尺寸；显示尺寸由它和 `rotation` 推出。`rotation` 取自 display matrix（手机竖拍的视频通常编码为 1920×1080，旋转 90°）。
- **专辑封面**不是这里的流：ffprobe 把它报成一条带 `attached_pic` 的视频流，它会成为 `EMBEDDED` 封面。
- **`language`、`label`、`is_default`** 先取探测结果，再由导入的声明覆盖，之后用户可以修改。一个文件只探测一次，所以用户的修改不会被覆盖。
- 一个媒体所有原件里最多一条默认音轨，由应用校验。

### media_caption

```text
media_caption  id, media_id, origin (FILE|EMBEDDED), language, label, is_default,
               vtt_file_id, source_file_id, source_stream_id → av_stream,
               source_urls, source_key, status, last_error, error_kind, error_source_urls
               部分唯一索引 (media_id) WHERE is_default
```

- `FILE`：外挂字幕文件。`source_file_id` 作为原件保留原始文件（SRT、ASS 等），`vtt_file_id` 是转换后的 WebVTT。
- `EMBEDDED`：从原件里提取的文字字幕流，指向它的 `av_stream`；提取完成后才插入。提取失败记为 `UNREADABLE`，没有地址。
- 图形字幕（PGS、VobSub）不提取，只作为 `av_stream` 里的行保留。

### media_lyrics

```text
media_lyrics  id, media_id, origin (FILE|EMBEDDED), language, label, is_default,
              timing (NONE|LINE|WORD), lrc_file_id, source_file_id, original_id → media_original,
              source_url, source_key, status, last_error
              部分唯一索引 (media_id) WHERE is_default
```

- 结构和字幕相同，只是 `source_stream_id` 换成 `original_id`（歌词在标签里，不是流），`vtt_file_id` 换成 `lrc_file_id`。歌词一律存成 LRC。
- 目前只有内嵌的纯文本歌词：来自 ID3 的 USLT（`lyrics-<语言>` 或 `lyrics-<描述>-<语言>`；`XXX`、`und` 和 `zxx` 表示没有语言）、M4A 的 `©lyr`（`lyrics`）和 Vorbis 注释（`LYRICS` 或 `UNSYNCEDLYRICS`，Ogg 的在流标签里）。存为 `timing = NONE`；第一条设为默认。播放 DTO 带着 `lyrics[]`，但还没有客户端显示。
- 还没做：带时间的歌词（ffmpeg 不读 ID3 的 SYLT；标签里本来就是带时间的 LRC 时也存为 `NONE`）、外挂歌词文件，以及导入数据格式里的歌词。

## 组合规则

| 类型       | 原件                                             | 封面 |
| ---------- | ------------------------------------------------ | ---- |
| VIDEO      | 恰好一个含视频流的原件，加上任意个只有音频的原件 | 可以 |
| AUDIO      | 一个                                             | 可以 |
| LIVE_PHOTO | 一个图片原件和一个含视频流的原件                 | 不能 |
| IMAGE      | 一个                                             | 不能 |
| PDF        | 一个                                             | 可以 |

- 由一个写入入口校验这些规则（`composition.ts`）。上传和编辑按探测出的类型校验；导入在 API 入口按声明的 `kind` 校验，下载时再逐个核对原件，所以导入下载完不用再校验。
- 媒体的音轨就是它所有原件里所有 `AUDIO` 流。一个文件里的多条音频流和单独的音频文件，处理方式相同。
- 只有一个视频原件。它里面有多条视频流时只取第一条；不支持多版本和多机位。

## 预览图

| 类型              | 预览图来源                 |
| ----------------- | -------------------------- |
| VIDEO             | 有封面用封面，否则截一帧   |
| AUDIO             | 有封面用封面，否则不生成   |
| PDF               | 有封面用封面，否则取第一页 |
| IMAGE、LIVE_PHOTO | 图片原件                   |

- 媒体是 `preview` 流水线的一种对象类型；正文插图和帖子封面是另外两种：插图有自己的尺寸和配方版本，帖子封面用媒体的尺寸和配方（[job_queue.md](job_queue.zh-Hans.md) "对象类型"、[content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图"）。打开源文件、渲染和记录失败是共用的；本节只讲媒体特有的部分。
- 截哪一帧、怎么缩放和编码，写在配方代码里，由 `MEDIA_RECIPE_VERSION` 管理，不存进数据库。每档尺寸是 `lib/utils/preview_profiles.ts` 里的一个参数组，要么限制长边（媒体的各档），要么只限制宽度（正文插图的 READING，有自己的 `INLINE_IMAGE_RECIPE_VERSION`）；都不放大。动图渲染第一帧。
- 预览图去掉元数据（`-map_metadata -1`），EXIF 和 GPS 不会带进去。
- **网页端看图。** 网页端的详情舞台和全屏查看器对图片和 Live Photo 默认只加载 `LARGE` 预览图，不再自动请求原图（省流量，也避免非 Safari 浏览器在看图时触发 HEIC WASM 解码）。在预览模式下，查看器右下角提供“查看原图”胶囊按钮（加载时原地旋转提示，原图加载就绪后平滑淡出），明显放大（至少 `1.1×`）且超过预览图实际像素时也会自动切换原图，并将原图渐入替换到预览图之上；也可以在当前设备的设置里把“图片显示”改为“原图”。还没有预览图时直接回退到原图。
- **内存。** `preview` 流水线每个进程最多同时渲染两张（`concurrency: 2`），所有类型合计，媒体和正文插图都算在内。曾经有一个 2 GiB 的容器因为同时跑好几个 `magick` 被杀掉。解码器和 SVT-AV1 按宿主机的核数开线程，不看容器的 CPU 限制，每个线程都有自己的帧缓冲，所以 FFmpeg 加了 `-threads 2` 和 `-svtav1-params lp=1`。在 2 个 CPU 下实测：8K HEVC 一帧从 1917 降到 679 MiB，4K HEVC 10-bit 从 1046 降到 398，4K H.264 从 816 降到 267，耗时不变。ImageMagick 按预览尺寸的两倍解码 JPEG（`-define jpeg:size=…`；48 MP 的 JPEG 从约 700 降到约 200 MiB，输出几乎一样），并加上 `-limit memory 256MiB -limit map 512MiB`，因为 Alpine 的 Q16-HDRI 版本按宿主机内存设上限，不加的话永远不会落盘。在 2 GiB、2 CPU 的容器里，各种格式混合，同时渲染一、二、三张的峰值是 572、864 和 918 MiB；同时渲染三张 8K HEVC 达到 1977 MiB，而在两个 CPU 上超过两张也不会提高吞吐。
- **`.vvic` 图片。** 抖音的 VVC（H.266）静态图是 HEIF 文件，主图是一帧 VVC 帧内图。ImageMagick 和 FFmpeg 都打不开这个容器（Alpine 的 libheif 没有 VVC 插件，而且拒绝抖音按草案写的 `vvcC`；FFmpeg 的 MP4 解复用器不认 `vvc1` 条目），但 FFmpeg 能解裸 VVC 码流。所以 `lib/utils/vvic.ts` 自己读容器：探测时从 `ispe` 取宽高，渲染时把 `vvcC` 里的参数集和 `iloc` 指向的图像数据拼成 Annex B 码流，交给 FFmpeg 缩放和编码。下面这些局限目前都接受：
    - 只支持单张图：`grid`、`irot`、`imir` 和 `clap` 会被拒绝（原件失败）；alpha 等辅助图忽略。
    - `vvcC` 是启发式读取的：找一个起点，使参数集数组恰好读到盒子末尾、NAL 类型都对得上；换一个编码器版本可能读不出来。
    - 探测只读 `ispe`，不解码，所以码流损坏的文件到渲染时才失败。
    - 码流里没有色彩信息，预览图也不带 ICC，广色域的图可能偏淡。
    - 画质由 SVT-AV1 的 `crf` 而不是 ImageMagick 的 `quality` 决定，宽高取偶数。
    - 渲染器按扩展名选路径；类型是 `image/vvic` 但扩展名不同的文件会走错路径。
    - 浏览器和 Flutter 都不能显示原图，所以在有转码之前，完整的图只能以预览图的尺寸看到。

## 探测

每个原件在下载它的那次 `download` 运行里探测，所有结果在一个事务里写入：

- **音视频**：ffprobe 加上 `sidx` 解析，写入 `av_file` 和 `av_stream`（含 `codec_string` 和 `rotation`）；`attached_pic` 成为 `EMBEDDED` 封面；文字字幕提取为 WebVTT，作为 `EMBEDDED` 字幕；标签里的歌词作为 `EMBEDDED` 歌词；显示尺寸和时长写入 `media`。
- **图片**：按 EXIF 旋转后的宽高写入 `media`。
- **Live Photo**：宽高来自图片原件，时长来自视频原件；换掉哪个原件就只重新探测哪个。
- **外挂字幕**下载完立刻转换格式。

ffprobe 读不了的文件算输入被拒：原件记为 `FAILED`、`UNREADABLE`。导入的原件探测出的类型和声明不符，记为 `KIND_MISMATCH`，什么都不保留（[ingest.md](ingest.zh-Hans.md) "错误类别"）。

用户上传的原件不经过 `download`：请求在事务之外探测，校验组合，然后在一个事务里写入全部内容，状态为 `COMPLETED`；否则返回 400，什么都不写。编辑时，还没下载完的导入原件按声明的类型计入组合，所以失败的原件也能替换或删除。

ID3、EXIF 这类描述性标签不提取。拍摄时间不是 `published_time`，后者指在平台上发布的时间；以后可以另加 `captured_time`，从原件里回填。GPS 从不存储。

## 播放组装

所有播放相关的读取都由一个模块（`features/playback/assembly.ts`）完成。详情 DTO 和两种清单都通过它取数据，其他代码不连接这些表。

1. 按媒体 ID 读取原件、`av_file`、`av_stream`、字幕、歌词、封面和预览图，每张表一次 `WHERE media_id IN (…)` 查询，在内存里拼起来。
2. 选出视频流：视频原件里的第一条视频流。
3. 列出所有音轨，标出默认音轨。
4. 判断是否需要清单（"什么时候给清单"）。需要时，为每条要进清单的流找来源，按顺序：带 `sidx` 的单流分片 MP4 按字节范围引用；普通 MP4、MOV 或 M4A 在请求时打包；其他格式不进清单。视频流进不了清单的话，这个媒体不给清单，只能直接播放。
5. 挂上字幕。

服务端不判断编码兼容性。每条流都带上 `codec_string` 下发，由客户端判断。

```text
playback
  direct_url        原件，一直都有
  hls_url, dash_url 只在需要清单、并且视频流能进清单时有
  video             { codec, codec_string, width, height, rotation, frame_rate }
  audio_tracks[]    { id, codec, codec_string, language, label, is_default, channels, in_direct, in_manifest }
  captions[]        { id, language, label, is_default, vtt_url }
  lyrics[]          { id, language, label, is_default, timing, lrc_url }
```

## 播放

### 什么时候给清单

**原件能给观看者需要的东西，就直接播放原件；不能时才用清单。** 只有用到清单、而且原件不是分片 MP4 时才打包，所以大部分播放直接从 S3 读原件。

`direct_url` 一直都有。视频流能进清单时，满足下面任一条件，再给出 `hls_url` 和 `dash_url`：

- 有多个原件（外接音轨，或者视频和音频分开存放）；
- 有多条音轨，不管在不在同一个文件里；
- 有字幕。我们的播放器直接挂 WebVTT，但外部播放器只拿一个 URL，字幕只能写进清单。

| 媒体形态           | 网页                                                                                                                 | Flutter                  | 外部播放器                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------ | ---------------------------- |
| 一个原件，一条音轨 | 直接播放；字幕由播放器挂载                                                                                           | 同左                     | 没有字幕给原件；有字幕给清单 |
| 一个原件，多条音轨 | 直接播放默认音轨。Safari 原地切换（`audioTracks`）；其他浏览器只播第一条，选别的音轨时切到清单，选回第一条时切回原件 | 直接播放，在播放器里切换 | 原件；播放器自己切换         |
| 多个原件           | 选中的音轨在原件里时直接播放；外接音轨用清单；默认音轨是外接的就一开始用清单                                         | 清单                     | 清单                         |

客户端只判断直接播放能不能拿到需要的东西；要不要打包由服务端决定。

### 两种清单

两种都在请求时生成，不存储，引用同一批字节。

**DASH**

- 分片原件用 `SegmentBase`，带 `init_range` 和 `index_range`；`sidx` 由播放器自己读。
- 打包的流用 `SegmentTemplate` 加 `SegmentTimeline`，指向打包地址。
- 整个 Period 共用一个 `presentationTimeOffset`：所选流里最小的最早呈现时间，换算成每条流各自的 timescale。每个文件单独归零，会抹掉视频和音频之间本来就有的偏移（B 帧、AAC priming），造成音画不同步。
- 每种语言的音频一个 AdaptationSet，带 `lang` 和 `Label`；默认音轨带 `Role` main。字幕是 `text/vtt` 的 AdaptationSet。

**HLS**

- 主列表里，唯一的视频档位一条 `EXT-X-STREAM-INF`，带 `CODECS`、`RESOLUTION`、`BANDWIDTH` 和 `AUDIO` 分组；每条音轨一条 `EXT-X-MEDIA TYPE=AUDIO`，带 `LANGUAGE`、`NAME` 和 `DEFAULT`；字幕写成 `EXT-X-MEDIA TYPE=SUBTITLES`，供外部播放器使用。
- 每条流的分片列表在请求时生成。分片原件用 `EXT-X-MAP` 指向 init 段，每个分片用 `EXT-X-BYTERANGE`，来自读出并按文件缓存的 `sidx`。打包的流的 `EXT-X-MAP` 和每个分片都指向打包地址。

### 各端用的协议

| 端                                 | 协议                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------- |
| 网页                               | 用到清单时用 HLS。DASH 是播放器"播放方式"设置里的高级选项，不做自动回退 |
| iOS 和 macOS（Flutter）            | HLS；AVPlayer 不支持 DASH                                               |
| Android（Flutter）                 | 都可以                                                                  |
| 外部播放器（VidHub、SenPlayer 等） | 两种都提供                                                              |

不做自动回退：HLS 出错后悄悄改用 DASH，会掩盖 HLS 的问题，也说不清某次播放用的是哪种协议。

### 网页播放器

网页只用我们封装的播放器，从不用浏览器原生的控件。随来源变化的只有媒体元素（原件用普通 `<video>`，清单用 `hlsjs-video` 或 `dash-video`）；它上面的音轨菜单、字幕和兼容性判断是共用的：

- 音轨菜单按 `playback.audio_tracks` 列出；选中的是用户选的，不读引擎的列表。
- 字幕从 WebVTT 直接加成 text track，不取清单里的。
- 对每条流调用 `MediaSource.isTypeSupported(codec_string)` 判断能否播放。不支持的音轨不列出；视频流不支持时，提示下载原件。

**选中的音轨决定来源。** 一条音轨来自原件的条件是：它在原件里，并且浏览器能切换文件里的音轨（`'audioTracks' in HTMLMediaElement.prototype`，目前只有 Safari）或者它是文件里的第一条，同时原件的容器能在浏览器里播放（不是 MKV）。否则，有清单时来自清单。两者都给不了的音轨（比如外接 MP3）列出来但不能选，注明原因。每次选择都重新决定，两个方向都会切换，所以只要原件够用，分片就不再经过服务端。来源不变时原地切换：原件上用 `audioTracks[i].enabled`（音轨按 `stream_index` 的顺序对应；Safari 打开文件时不一定启用选中的那条，所以 `loadedmetadata` 时再设一次），清单上用引擎的音轨列表。

**切换来源不打断播放。** 播放器记下位置、总时长、播放状态和倍速，把当前画面画到 canvas 上盖住视频，显示加载转圈；新元素在原位置开始播放之前，时间、进度条和播放按钮都停在切换那一刻。hls.js 用 `startPosition` 和 `audioPreference` 直接从原位置开始；原件和 DASH 在 `loadedmetadata` 时跳转，DASH 在引擎列出音轨后再选中。暂停的播放器保持暂停。本地实测：原件切到 HLS 约 1 秒开始播放（之前约 1.5 秒，中间黑屏、时间归零）；切回原件几十毫秒。

- **HLS 在所有浏览器上都用 hls.js**，基于 MSE（Chrome、Edge、Firefox、桌面 Safari）或 ManagedMediaSource（iOS 17.1 及以上），所以各处的音轨列表和清晰度信息都一样。iOS 17.1 之前只能直接播放。
- **DASH 需要一段音轨桥接。** Video.js 的 `dash-video` 不填 `media.audioTracks`，所以播放器把 dash.js 的 `getTracksFor('audio')` 映射过去，切换时调用 `setCurrentTrack()`。Video.js 自己做到之后删掉桥接。
- 播放器设置里的"播放方式"一直显示当前来源是原件、HLS 还是 DASH；清单协议的选择存在本地。

### 外部播放器

外部播放器只拿一个 URL，不带 cookie，播放中途也不刷新清单。所以清单 URL 带一个可以撤销的播放 token，清单里引用的是我们自己的稳定地址，从不写入会过期的预签名 URL：分片原件的分片 302 到 S3 预签名 URL；打包的分片由服务端直接返回。其余的鉴权设计等对接外部播放器时再定。

### 清晰度标签

按短边 `min(width, height)` 标注，旋转不影响它。

### 即时打包

普通 MP4 不能直接进清单：HLS 的分片只能是 MPEG-TS 或分片 MP4，DASH 的 `SegmentBase` 需要带 `sidx` 的分片 MP4。但普通 MP4 里的样本是一样的，只是索引集中在 `moov` 里、样本在 `mdat` 里交错存放。打包就是在请求时生成一条流的分片 MP4，不动原件，也不存副本，nginx-vod-module、Unified Origin 和 AWS MediaPackage 都是这样做的。

- **输入**：非分片的 ISO BMFF（MP4、MOV、M4A），`moov` 在头或在尾都可以。
- **分片索引**：用 Range 请求读出 `moov`，从样本表（`stsz`、`stco`/`co64`、`stsc`、`stts`、`ctts`、`stss`）算出每条流的分片：视频在关键帧处切，目标约 6 秒；每条音频各自按约 6 秒切（两种协议都不要求对齐边界，这样每个文件的索引都是独立的）。索引按文件缓存在 Redis，随时可以重算；原件从不改变，所以永远不需要失效。
- **init 段**：由原件的 `trak` 生成单流的 `moov`，sample entry 原样复制，加上 `mvex`。
- **分片**：一个 `moof`（`tfdt` 和 `trun`，带时长、大小、同步标记和合成偏移），后面接按字节范围从原件读出的 `mdat`。不解码，不调用 ffmpeg。
- **时间**：`elst` 换算进 `trun`（version 1）的有符号合成偏移；init 段不带 `edts`，`tfdt` 用原件的解码时间。分片的时间就是原件的呈现时间，没有哪条流单独归零，打包的流在清单里起始偏移为 0。
- **地址**：`/api/internal/media/:id/packaged/:streamId/init.mp4` 和 `…/:segment.m4s`，和清单一样带签名。
- **读取原件**：ffmpeg 逐个样本交错存放音视频，一个 6 秒的分片散成约 180 段，每段一个 Range 请求会让一个分片要好几秒。所以间隔小于 32 KiB 的段合并成一次读取（另一条流的字节丢掉），每次最多 1 MiB，读到就发，最多提前 32 次读取或 4 MiB。现在一个分片只要几次请求，耗时 0.2 到 0.4 秒，原来约 6 秒。
- **代价**：这些字节要经过服务端，不能 302 到 S3。CPU 开销很小，只在用到清单、并且原件不是分片 MP4 时发生。
- **依赖**：mp4box.js 解析 `moov` 并生成 init 段。`moof` 自己写，因为 mp4box.js 的 `createFragment` 需要样本已经在内存里。

## Live Photo

- 一个图片原件和一个视频原件，按内容区分。
- 播放视频原件；客户端解不了时只显示静态图片。
- 原件从不修改，Apple 用来配对图片和视频的 content identifier 因此得以保留。
- Android 的 Motion Photo（JPEG 后面附加 MP4）暂时当作普通图片。

## 生命周期

每条记录拥有自己的 File，从不共享。

- **删除原件**（包括替换）：在同一个事务里删除它的 `av_file`、`av_stream`，以及从它提取出来的 `EMBEDDED` 字幕、歌词和封面，把它们的 File 标为 `DELETED`，并报告变化，让预览图和 AI 跟进。
- **删除或替换封面**：删除封面行，把它的 File 标为 `DELETED`；预览图因为来源变了而跟进。
- 删除或替换导入的原件、字幕或封面时，把它的键加入 `media.excluded_source_keys`，下次同步不会再加回来。
- **复制媒体**到另一个库（例如复制 context Post，见 [content_model.zh-Hans.md](content_model.zh-Hans.md) "4.5 跨库移动"）时，副本有自己的文件：原件、文件字幕和封面插入为 `PENDING`，要复制的文件写在 `copy_file_id`，由 `download` 流水线在 S3 内逐个复制（[ingest.md](ingest.zh-Hans.md) "来源行的状态"）。探测结果、预览图和从原件里提取的内容，从副本重新生成。
- **删除媒体**：媒体行作为历史保留，释放它的资产行和文件（[architecture.md](architecture.zh-Hans.md) "回收站和删除"）。
- `DELETED` 文件的 S3 对象在 30 天后由每日清理删除。

## 支持边界

支持有边界；边界之外的情况，界面说明原因，不当作故障。

| 原件情况                                            | 网页                                                    | Flutter                    | 外部播放器                   |
| --------------------------------------------------- | ------------------------------------------------------- | -------------------------- | ---------------------------- |
| MP4，单音轨                                         | ✓ 直接播放                                              | ✓ 直接播放                 | ✓ 原件                       |
| MP4，内嵌多音轨                                     | ✓ 先直接播放；Safari 原地切换，其他浏览器切到打包的清单 | ✓ 直接播放，在播放器里切换 | ✓ 原件                       |
| MP4 加外接音轨（MP4、M4A 或分片 MP4）               | ✓ 音轨在原件里时直接播放，否则用清单                    | ✓ 清单                     | ✓ 清单                       |
| 分片视频加分片音频（如 B 站）                       | ✓ 清单                                                  | ✓ 清单                     | ✓ 清单                       |
| 外挂字幕                                            | ✓ 播放器挂载                                            | ✓ 播放器挂载               | ✓ 视频能进清单时写进清单     |
| 内嵌文字字幕（SRT、ASS、mov_text）                  | ✓ 提取为 WebVTT（ASS 丢样式）                           | ✓ 同左                     | ✓ 播放器自己读               |
| 内嵌图形字幕（PGS、VobSub）                         | ✗                                                       | ✗                          | ✓ 播放器自己读               |
| MKV 视频                                            | ✗                                                       | Android ✓ 直接播放；iOS ✗  | ✓ 原件，拿不到外接音轨和字幕 |
| 外接音轨是 MP3、FLAC、ADTS AAC、Opus/Ogg、WebM、MKA | 这条音轨不可用                                          | 这条音轨不可用             | 这条音轨不可用               |
| 外接的分片 MP4 音频不带 `sidx`，或含多条流          | 这条音轨不可用                                          | 这条音轨不可用             | 这条音轨不可用               |
| 客户端解不了的编码（如 Chrome 上的 AC3）            | 不列出这条音轨；视频解不了时提示下载原件                | 同左                       | 由播放器决定                 |

最后几行可以逐步补上：单独的音频格式可以逐个加进打包（都是"解析帧，套上分片 MP4"），编码兼容需要转码（见"远期选项"）。

还没在真机上验证的：AVPlayer 切换 MP4 内嵌音轨后，听到的语言有没有变（模拟器上状态会切换，但没有声音）；外接音轨走 HLS 时，AVPlayer 会不会先播一下系统语言的音轨；哪些外部播放器能读 HLS 清单里的 WebVTT。

## 远期选项

都不在计划内，只说明方向，约束现在的代码不要把路堵死。

- **整理原件**（按库开关，默认关闭，只用于用户上传的）：用 `-c copy` 把外接音轨和字幕并进主文件，把 `moov` 移到文件头。不转码，也不拆成单流文件，否则下载下来的视频没有声音。它符合"原件只增不改"：插入整理后的原件，删除旧的，重新探测。导入的媒体不适用，因为同步按 `source_key` 匹配原件。**现在要守住的**：代码不能假设原件的字节在上传后永远不变，比如不能按原件哈希去重。
- **派生文件（`av_rendition`）**，主要为分享准备：观看者的设备和网络未知，大量观看者应该直接从 S3 或 CDN 读取：

    ```text
    av_rendition  id, media_id, source_stream_id → av_stream, recipe, recipe_version, file_id, last_error
                  unique(source_stream_id, recipe); CHECK ((file_id IS NOT NULL) <> (last_error IS NOT NULL))
    ```

    配方比如 `video-1080`、`video-720`、`audio-aac`，或 `remux`。只在用户要求时生成（比如分享时勾选"生成兼容版本"），显示占用的空间，可以删除。和预览图一样，一行是结果或最终失败，有自己的 `av_file` 和 `av_stream`。播放组装会把派生文件排在打包之前。

- **每个媒体一个 WebDAV 目录**给外部播放器（`movie.mp4`、`movie.zh.vtt`），补上视频进不了清单时外部播放器拿不到字幕这一块。

## 为什么这样设计

| 做法                                                   | 出处                                                  |
| ------------------------------------------------------ | ----------------------------------------------------- |
| 媒体对象带摘要（时长、清晰度），逐条流的细节放在下一层 | YouTube Data API 的 `contentDetails` 和 `fileDetails` |
| 每条流记录旋转角度                                     | Jellyfin 的 `MediaStream`                             |
| 同一批 CMAF 分片，网页和 Android 用 DASH，Apple 用 HLS | YouTube                                               |
| 只存原件，HLS 和 DASH 分片在请求时从 MP4 打包          | nginx-vod-module、Unified Origin、AWS MediaPackage    |
| 能直接播放原件就直接播放，不能才重封装或转码           | Jellyfin、Plex                                        |
| 拍摄时间作为单独字段，和发布时间分开                   | Immich、Apple Photos                                  |

- **大部分播放不经过服务端。** 原件用 Range 请求从存储直接读取；只有需要清单而且不是分片文件的媒体，才为打包付出经过服务端的代价。
- **没有需要同步的东西。** 不存副本，配方变了也没有派生文件要迁移，打包索引随时可以重建。
- **编码兼容由客户端判断。** 各浏览器差别很大，有的还取决于硬件（Chrome 能否播放 HEVC 要看有没有硬件解码；AC3 在 Safari 能播，在 Chrome 一般不能），服务端无从得知。
- **明确的支持边界**，不无限兜底：边界之外的格式列为不可用，并说明原因。

## 否决的方案

| 方案                                                          | 为什么不用                                                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 所有文件用途放进一张 `Track` 表                               | 语义靠列的组合推断，元数据散在三处，编码字符串硬编码，放不下多语言音轨                                        |
| 把重封装的副本作为播放的前提                                  | 存储翻倍，大部分用户不会接受                                                                                  |
| 在每个播放端转换容器（mp4box.js 喂 MSE、原生合成、media_kit） | 复杂度分散到每个客户端，外部播放器还是解决不了                                                                |
| 服务端用 ffmpeg 实时重封装                                    | 要常驻进程按会话代理字节流，和从 S3 读原件的结构冲突；打包能做到同样的事，而且不需要 ffmpeg                   |
| 让用户上传自己的低清版本                                      | 质量由系统判断；上传的一律是原件                                                                              |
| 导入平台的低清版本                                            | 有了最高画质，这些重复文件就没有用                                                                            |
| HLS 自动回退到 DASH                                           | 掩盖 HLS 的错误，播放问题难以排查                                                                             |
| 用 EXIF 或 ID3 的拍摄时间填 `published_time`                  | 这是另一件事；需要时另加 `captured_time`                                                                      |
| 通过 libheif（加 vvdec）解码 `.vvic`                          | Alpine 没有 `vvdec` 包，而且 libheif 在解码之前就拒绝了抖音的 `vvcC`（`ptl_present_flag=0 is not supported`） |
