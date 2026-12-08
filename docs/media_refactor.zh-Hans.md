# 媒体存储与播放重构方案

状态：第 1、2 阶段已实施（2026-11-10）。第 3 阶段已实施（2026-11-12）：不存储重封装产物，改为即时打包，并写明支持边界（第 8.7、16 节）。2026-11-13 网页播放器改为按选中的音轨决定用原件还是清单、切换时不打断，协议选择改为高级选项（第 8.3、8.4 节），即时打包改为合并读取原件（第 8.7 节）；真机和外部播放器的验证还没做（第 14 节）。第 4 阶段只实施了内嵌的纯文本歌词（2026-11-13），只在服务端；外挂歌词、带时间的歌词和客户端显示暂缓（第 13 节）。

本文取代 [media_track_improvement_tasks.zh-Hans.md](./media_track_improvement_tasks.zh-Hans.md) 中和 Track 相关的部分：Track 字段边界、Track 元数据重复，以及 Media / Track 组合约束。那份任务书里身份、`eid`、独立媒体和 File 生命周期的约束继续有效，本文沿用。

范围：原件、封面、预览图（取代现在的"低清晰度封面"）、音视频的流信息、字幕、歌词、HLS 和 DASH 播放（含即时打包）、Live Photo，以及从 Track 迁移过来的步骤。支持边界和远期选项见第 16、17 节。

怎么读：

- 想了解整体：读第 1、2、3 节。
- 实施某个阶段：读第 13 节，找到对应的表（第 3 节）和流程（第 5 到 8 节）。
- 只关心播放：读第 7、8 节，支持边界看第 16 节。
- 以后可能做、现在不做的：读第 17 节。

## 1. 为什么要重构

Track 一张表要同时表示五类东西：原件、平台给的低画质版本、系统生成的封面、字幕，以及 DASH 的音视频分轨。结果是：

- **语义靠组合列推断。** 一行到底是什么，要看 `type`、`purpose`、`is_original`、`is_generated`、`quality`、`stream_layout` 这几列的组合才知道，需要专门的组合校验（`media-composition.ts`）和推导代码（`media-playback.ts`、`track-format.ts`）。
- **元数据散在三处。** 同一个信息可能在独立列里，也可能在 `metadata` JSONB 或 `streams` JSONB 里，读的时候要层层回退。`queries.ts` 拿不到真实的编码字符串时，只能硬编码一个，比如把所有 H.264 都写成 `avc1.640028`。
- **播放能力受限。**
    - Video.js 10.3 的 `dash-video` 不把音轨交给播放器，网页上的音轨菜单一直是空的；
    - AVPlayer 不支持 DASH，iOS 和 macOS 上带分轨的媒体播不了；
    - 现在的 DASH 清单给每个文件单独设 `presentationTimeOffset`，音画可能不同步。
- **不支持多语言音轨。** "日语原声 + 中文配音 + 英文配音"这种常见情况放不进去。

## 2. 原则

1. **原件只增不改。** 替换原件就是删掉旧行、插入新行，探测结果因此永远不会过期。
2. **一张表只放一类东西。** 不用 JSONB 杂物箱，不靠"某列为 null 表示什么"这种隐含约定；只属于某些类型的列，用 CHECK 约束。
3. **只有音视频需要特殊处理。** 图片、PDF，以及以后的 SVG、Markdown、txt，都只有一个原件，不需要流信息。
4. **原件随时都能播放或查看。** 派生文件只是为了让播放更好，没有派生文件也能用。
5. **派生结果表只记录结果：成功或最终失败。** 每一行要么有文件，要么有 `last_error`，二者恰有其一；进度留在任务队列里。这和任务队列"失败看结果行"的约定一致（[job_queue.zh-Hans.md](./job_queue.zh-Hans.md) 6.1）。
6. **质量由系统判断，不由用户判断。** 用户上传的文件一律是原件，不支持手动上传低清晰度版本；平台导入只取最高画质。
7. **元数据只分两层。** 媒体层面的元数据只放在 `media` 表；播放打包信息只放在 `av_file` 和 `av_stream`，而且只有播放组装模块读取（第 7 节）。
8. **不多存副本。** 播放不依赖任何派生的音视频文件：能直接播放就直接播放原件，需要清单时由服务端即时打包（第 8.7 节）。转码和存储派生文件是远期选项（第 17 节）。

关系一律是逻辑关联，不建物理外键，沿用任务书 2.1：写入前由应用层校验，后台用完整性扫描兜底。下文的 `→` 表示逻辑引用。

## 3. 表结构

### 3.1 总览

```text
media ─┬─ media_original ── file
       │       └─(音视频)── av_file ── av_stream ── media_caption（EMBEDDED）
       ├─ media_cover ── file
       ├─ media_preview ── file
       ├─ media_caption ── file
       └─ media_lyrics ── file
```

所有类型都用：`media`、`media_original`、`media_cover`、`media_preview`。只有音视频用：`av_file`、`av_stream`、`media_caption`、`media_lyrics`。

### 3.2 media（新增三列）

```text
media  （现有列）+ display_width, display_height, duration
```

| 列                                | IMAGE                        | VIDEO                  | LIVE_PHOTO     | AUDIO      | PDF      |
| --------------------------------- | ---------------------------- | ---------------------- | -------------- | ---------- | -------- |
| `display_width`、`display_height` | 图片按 EXIF 方向旋转后的宽高 | 视频流的宽高再套上旋转 | 图片原件的宽高 | 必须为空   | 必须为空 |
| `duration`                        | 必须为空                     | 音视频原件里最长的时长 | 视频原件的时长 | 原件的时长 | 必须为空 |

- CHECK：`display_width` 和 `display_height` 同时为空或同时有值；表中"必须为空"的组合，用按 `type` 区分的 CHECK 约束。
- 适用的类型下为空，只表示还没探测完。
- 由探测步骤写入（第 6 节）。每一列都由某个确定的原件探测得到，没有"保留旧值"的情况。
- 用途：列表、排序、筛选只读 `media` 表，再按 `(media_id, size)` 连一次 `media_preview` 取缩略图。
- 用户改了类型时（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 9.1 节），新类型"必须为空"的列在同一条语句里清空，其余的按剩下的原件重算。
- `media` 和 `post` 还各有一列 `user_edited_fields`，`media` 另有 `excluded_source_keys`，记录用户改过的字段和删掉、替换掉的导入来源，再次导入不撤销它们（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 8 节）。

### 3.3 media_original

```text
media_original  id, media_id, file_id, source_urls, source_key, declared_kind, status, last_error, error_kind, error_source_urls
                index(media_id)
                CHECK ((status = 'COMPLETED') = (file_id IS NOT NULL))
                CHECK ((source_key IS NULL) = (declared_kind IS NULL))
```

- 没有 role 列。一个原件是什么，看它的文件内容：探测出视频流，就是含视频的原件；只有音频流，就是只有音频的原件；是图片，就是图片原件。
- `declared_kind` 是导入时声明的类型（第 6.3 节），只有导入的原件有。下载时探测结果必须和它一致才能完成（第 6.2 节），所以完成的导入原件，声明和内容总是一致的。
- `source_urls`（按优先顺序排列的下载地址）和 `source_key` 用于导入：`source_key` 是同步时用来匹配同一资源的稳定键。手动上传的原件这两列为空，插入时 `status` 就是 `COMPLETED`。
- `status` 沿用 `SyncStatus`。它表示"下载并探测完成"，探测失败也记为 `FAILED`。
- `last_error`、`error_kind`、`error_source_urls` 是当前地址上最近一次的错误，原件、字幕、封面都一样，约束见 [failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 4.2 节。

### 3.4 media_cover

```text
media_cover  id, media_id (unique), origin (FILE|EMBEDDED), file_id, original_id → media_original,
             source_urls, source_key, status, last_error, error_kind, error_source_urls
             CHECK ((origin = 'EMBEDDED') = (original_id IS NOT NULL))
             CHECK ((status = 'COMPLETED') = (file_id IS NOT NULL))
```

- `FILE`：用户上传，或者导入时带的封面。
- `EMBEDDED`：从原件里提取的封面，比如音频的专辑封面。只在提取完成后才插入。
- 一个媒体最多一个封面。两种来源都有时，用 `FILE` 的那个，`EMBEDDED` 的那行不保留。
- 只有 VIDEO、AUDIO、PDF 能有封面，图片和 Live Photo 不能有。这条在应用层校验。
- 用户上传的封面优先：有它时，导入的封面既不覆盖它，也不插入（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 8.3 节）。

### 3.5 media_preview

```text
media_preview  id, media_id, size (SMALL|MEDIUM|LARGE), source_file_id, recipe_version,
               file_id, width, height, last_error
               unique(media_id, size)
               CHECK ((file_id IS NOT NULL) <> (last_error IS NOT NULL))
               CHECK ((file_id IS NULL) = (width IS NULL AND height IS NULL))
```

- 系统生成。尺寸沿用现在 `COVER_PROFILES` 的最长边：SMALL 360、MEDIUM 720、LARGE 1440，输出格式为 AVIF。
- 每个媒体固定生成三个档位，取代 `Library.cover_qualities` 的按库配置。
- 一行要么是成功的结果（有 `file_id`、宽高），要么是最终失败（有 `last_error`）。
- **`source_file_id` 记录这一行由哪个文件生成（封面或原件）。** 一个档位只有在 `source_file_id` 等于当前来源、`recipe_version` 等于当前版本时才算最新，所以写入方改封面或原件时不必删除预览图行，preview pipeline 按当前状态对齐即可（level-triggered）。失败行同理：scan 跳过来源和版本都是当前的失败行；配方升级、来源变化、用户重新生成或重试，都会让它重新生成。
- AI 读取 LARGE 预览图（缺失时退到 MEDIUM、SMALL），输入哈希取 `source_file_id` 对应文件的哈希，因此配方升级不会触发重新描述和重新嵌入。

### 3.6 av_file

```text
av_file  id, file_id (unique), container, duration, bitrate, fragmented,
         init_size, index_offset, index_size, timescale, earliest_presentation_time
         CHECK：后五列同时为空或同时有值；有 sidx 时 fragmented 必须为真
```

- 每个音视频原件一行。
- `fragmented`：探测时看 moov 里有没有 `mvex`。分片的文件只能靠 sidx 进清单，不能即时打包；不带 sidx 的 fMP4 因此不进清单（第 16 节）。
- 后五列来自 sidx，只有带 sidx 的 fMP4 才有。有这五列的文件，清单直接按字节范围引用；普通 MP4 走即时打包（第 8.7 节），打包用的分片索引不存进这张表。
- 字节位置存成整数：init 段是 `[0, init_size)`，sidx 是 `[index_offset, index_offset + index_size)`。DASH 的 `init_range`、`index_range` 在生成清单时由它们拼出来。

### 3.7 av_stream

```text
av_stream  id, av_file_id, stream_index, type (VIDEO|AUDIO|SUBTITLE),
           codec, codec_string, bitrate, language, label, is_default,
           width, height, rotation, frame_rate,
           channels, sample_rate
           unique(av_file_id, stream_index)
```

CHECK 约束：

- `(type = 'VIDEO') = (width IS NOT NULL AND height IS NOT NULL)`
- `type = 'VIDEO' OR (rotation IS NULL AND frame_rate IS NULL)`
- `rotation IS NULL OR rotation IN (0, 90, 180, 270)`
- `(type = 'AUDIO') = (channels IS NOT NULL)`
- `type = 'AUDIO' OR sample_rate IS NULL`
- `type <> 'SUBTITLE' OR codec_string IS NULL`

各列说明：

- **`codec`**：ffprobe 的 `codec_name`，必填，比如 `h264`、`hevc`、`av1`、`vp9`、`aac`、`opus`、`flac`、`ac3`、`eac3`、`dts`、`truehd`、`webvtt`、`subrip`、`ass`、`hdmv_pgs_subtitle`。
    - 原样存储，不维护映射表。新出的编码也不用改枚举。
    - 界面上显示的 "HEVC"、"AAC" 这类名称，由前端映射。
- **`codec_string`**：RFC 6381 字符串，比如 `avc1.640028`、`hvc1.2.4.L153.B0`、`av01.0.08M.10`、`mp4a.40.2`、`mp4a.40.5`、`opus`、`ec-3`。
    - 探测时从 init 段里的 sample entry 配置盒（avcC、hvcC、av1C、esds、dOps 等）解析出来，不靠猜。
    - RFC 6381 由 MP4 的 sample entry 定义，所以只有 MP4 或 fMP4 文件里的视频流和音频流才有。MKV 等其他容器里的流没有，这条由探测代码保证，并写在列注释里。
    - 进清单的流只来自 MP4 或 fMP4（直接引用或即时打包），所以一定有 `codec_string`。
    - 用途：HLS 的 `CODECS`、DASH 的 `codecs`，以及客户端调用 `MediaSource.isTypeSupported()`。
- **`width`、`height`**：编码尺寸，HLS、DASH 和解码能力判断都要用它。显示尺寸由宽高和 `rotation` 推出。
- **`rotation`**：取自视频的 display matrix。手机竖拍的视频通常编码为 1920×1080，旋转 90°。
- **专辑封面不写入本表。** 它在 ffprobe 里是一条带 `attached_pic` 的视频流，提取到 `media_cover`，记为 `EMBEDDED`。
- **`language`、`label`、`is_default`** 按这个顺序确定：先用探测结果；导入时有声明的，用声明覆盖；之后用户可以修改。同一个文件只探测一次，用户改过的值不会被覆盖。
- **默认音轨**：一个媒体的所有音轨（跨所有原件）里，只能有一条 `is_default`，在应用层校验。

### 3.8 media_caption

```text
media_caption  id, media_id, origin (FILE|EMBEDDED), language, label, is_default,
               vtt_file_id, source_file_id, source_stream_id → av_stream,
               source_urls, source_key, status, last_error, error_kind, error_source_urls
               index(media_id)；部分唯一索引 (media_id) WHERE is_default
```

CHECK 约束：

- `(origin = 'EMBEDDED') = (source_stream_id IS NOT NULL)`
- `origin = 'FILE' OR source_file_id IS NULL`
- `(status = 'COMPLETED') = (vtt_file_id IS NOT NULL)`
- `origin = 'EMBEDDED' OR status <> 'COMPLETED' OR source_file_id IS NOT NULL`
- 错误列的四条约束和原件相同。内嵌字幕没有 `source_urls`，提取失败时 `error_kind` 是 `UNREADABLE`，`error_source_urls` 为空。

说明：

- **`FILE`**：外挂的字幕文件。`source_file_id` 保存原始文件（SRT、ASS 等，作为原件保留），`vtt_file_id` 保存转换后的 WebVTT。
- **`EMBEDDED`**：从原件里提取的文字字幕，引用它在 `av_stream` 里对应的那条流。只在提取完成后才插入。
- PGS、VobSub 这类图片字幕不提取，它们只留在 `av_stream` 里作为记录。

### 3.9 media_lyrics

```text
media_lyrics  id, media_id, origin (FILE|EMBEDDED), language, label, is_default,
              timing (NONE|LINE|WORD), lrc_file_id, source_file_id, original_id → media_original,
              source_url, source_key, status, last_error
              index(media_id)；部分唯一索引 (media_id) WHERE is_default
```

- CHECK 约束和 `media_caption` 相同，只是把 `source_stream_id` 换成 `original_id`，把 `vtt_file_id` 换成 `lrc_file_id`。
- **`EMBEDDED`**：歌词存在标签里，不是流，所以引用原件。来源有 ID3 的 USLT 和 SYLT、FLAC 的 LYRICS、M4A 的 ©lyr。
- **`timing`**：`NONE` 是纯文本，`LINE` 是逐行时间，`WORD` 是逐字时间（enhanced LRC）。
- 统一转成 LRC 存入 `lrc_file_id`。

派生的音视频文件（`av_rendition`）不在这次的表结构里，是远期选项，见第 17.2 节。

## 4. 组合规则

| 类型       | 原件                                                  | 封面   |
| ---------- | ----------------------------------------------------- | ------ |
| VIDEO      | 恰好 1 个含视频流的原件，加上 0 到 N 个只有音频的原件 | 可以有 |
| AUDIO      | 1 个                                                  | 可以有 |
| LIVE_PHOTO | 1 个图片原件 + 1 个含视频流的原件                     | 不能有 |
| IMAGE      | 1 个                                                  | 不能有 |
| PDF        | 1 个                                                  | 可以有 |

- 这些规则由应用层的统一写入入口校验，取代 `media-composition.ts` 里按 Track 组合的规则。上传和编辑按探测出的类型校验；导入按声明的 `kind` 在入口校验，下载时再逐个原件核对（第 6.2 节），所以导入不需要在下载完成后再校验一次组合。
- 媒体的音轨列表，就是它所有原件里所有 AUDIO 类型的 `av_stream` 合在一起。混流文件里的多条音频流，和单独的音频文件，处理方式完全相同。
- 视频原件只有一个。如果它里面有多条视频流，只取第一条。"不同版本"和"多机位"都不支持。

## 5. 封面与预览图

预览图来源：

| 类型              | 预览图来源                 |
| ----------------- | -------------------------- |
| VIDEO             | 有封面用封面，否则截一帧   |
| AUDIO             | 有封面用封面，否则不生成   |
| PDF               | 有封面用封面，否则取第一页 |
| IMAGE、LIVE_PHOTO | 图片原件                   |

- 封面或原件发生变化时，删除这个媒体的所有预览图，由 `preview` 流水线重新生成。
- 截哪一帧、怎么缩放，都写在配方代码里，由 `recipe_version` 管理，不存进数据库。
- 生成时显式加上 `-map_metadata -1`，避免把原图的 EXIF（包括 GPS）带进预览图。
- **每个进程同一时间最多生成两张预览图**（`preview` 流水线的 `concurrency: 2`，见 [job_queue.zh-Hans.md](./job_queue.zh-Hans.md) 4.2 节）。2026-11-14 线上 2 GiB 的容器因为同时跑好几个 `magick` 被 OOM 杀掉，之后先降到 1。
    - FFmpeg 加 `-threads 2`（解码）和 `-svtav1-params lp=1`（编码）。解码器和 SVT-AV1 按宿主机的核数开线程，不看容器的 CPU 限制，每个线程都带自己的帧缓冲。实测（Alpine、FFmpeg 8.1.3、SVT-AV1 4.1.0、可见 10 核、限 2 CPU，生成大图）：8K HEVC 从 1917 MiB 降到 679 MiB，4K HEVC 10-bit 从 1046 降到 398，4K H.264 从 816 降到 267，48 MP 图片走 FFmpeg 回退时从约 650 降到 240～380。耗时基本不变，因为 CPU 本来就只有 2 个。
    - ImageMagick 加了下面的限制后，48 MP 的 JPEG、PNG、WebP、JXL、AVIF 和单图 HEIC 峰值都在 400 MiB 以内。iPhone 那种 512×512 分块的 HEIC 没测过，以前估计 libheif 解码要约 750 MiB。
    - 在 2 GiB、2 CPU 的容器里按匿名内存（不算页缓存）测：各种格式混在一起，并发 1、2、3 的峰值是 572、864、918 MiB；最坏情况是同时渲染 8K HEVC，两个 1360 MiB，三个 1977 MiB，再加上服务进程就超了。CPU 只有 2 个，并发超过 2 吞吐也上不去。不限线程时并发 2 就被 OOM 杀了 5 次。
- ImageMagick 读 JPEG 时加 `-define jpeg:size=<预览边长的两倍>`，按缩小的尺寸解码：48 MP 的 JPEG 生成大图从约 700 MiB 降到约 200 MiB，输出几乎不变（PSNR 58 dB）。另外加 `-limit memory 256MiB -limit map 512MiB`，其他格式的大图超出后像素缓存落到磁盘。Alpine 的 ImageMagick 是 Q16-HDRI（每个通道 4 字节浮点），默认内存上限按宿主机内存算，不看容器的限制，所以不加的话永远不会落盘。
- **`.vvic`（`image/vvic`，抖音的 VVC/H.266 静态图）可以作为图片原件。** 它是一个 HEIF 文件，主图是一张 VVC 帧内图（`vvc1` 条目）。ImageMagick 和 FFmpeg 都打不开这个容器：Alpine 的 libheif 没有 VVC 解码插件，而且抖音的 `vvcC` 是按标准草案写的（没有 version/flags，profile-tier-level 的布局也不同），libheif 直接拒绝；FFmpeg 的 MP4 解复用器不认 `vvc1` 条目。但 FFmpeg 自带的 VVC 解码器能解裸码流，所以 `lib/utils/vvic.ts` 自己读容器：从 `ispe` 取宽高（探测用），把 `vvcC` 里的参数集和 `iloc` 指向的图像数据拼成 Annex B 码流，写成临时的 `.vvc` 文件交给 FFmpeg 缩放并编码成 AVIF。不需要新增软件包。
    - 实测（Alpine 3.24、FFmpeg 8.1.3、1 GiB 内存上限的容器，1440×1920、44 KB 的样本）：三档预览图是 270×360（6 KB）、540×720（22 KB）、1080×1440（75 KB），每张 0.15～0.25 秒；FFmpeg 的内存峰值分别约 160、270、460 MiB，其中解码本身约 140 MiB。
    - 没有用 libheif：libheif 能通过 vvdec 插件解 VVC，但 Alpine 没有 `vvdec` 包，要自己编译 vvdec 和带插件的 libheif；而且抖音的 `vvcC` 在读容器这一步就被拒绝（`ptl_present_flag=0 is not supported`），装了解码器也得先改写文件。libvips 读 HEIF 同样经过 libheif，也不行。
    - 局限，目前都没处理：
        - **只支持单张图。** 主图必须是一个 `vvc1` 条目。`grid` 拼图、带 `irot`、`imir`、`clap` 变换的图都会被拒绝（原件 FAILED）；alpha 等辅助图直接忽略。线上 `.vvic` 里有没有这些情况还没统计过，只验证过一个样本。
        - **`vvcC` 是猜着读的。** 抖音的布局不符合正式标准，代码没有逐字段解析，而是找一个起点，使参数集数组恰好读到盒子末尾、并且每个 NAL 的类型都对得上。换一版抖音编码器写法不同就可能读不出来。
        - **探测不解码。** 探测只读 `ispe` 里的宽高，不解码，也不和码流里的尺寸核对；码流损坏的文件能通过探测，到生成预览时才失败。
        - **颜色。** 码流里没有色彩信息，色彩只在 ICC 里（样本是 Display P3）。预览图不带 ICC，也没有色彩标记，广色域的图可能偏淡。
        - **画质档位和其他图片不同。** 走的是 FFmpeg + SVT-AV1 的 `crf`，不是 ImageMagick 的 `quality`；宽高会取偶数，可能和其他图片差 1 像素。
        - **类型只看扩展名。** 渲染器按文件的扩展名选 `VVIC_IMAGE`，探测按 mime 或扩展名。mime 是 `image/vvic` 而扩展名不是 `.vvic` 的文件能通过探测，但渲染会走错路径。
        - **原图本身没法直接看。** 浏览器和 Flutter 都不能显示 `.vvic`，所以 `.vvic` 的画质优势目前只体现在预览图上（最大长边 1440）；要给客户端看原图，需要另外转码。
        - **测试只覆盖容器解析。** 单元测试用的是合成的字节；真实解码只在 Alpine 容器里手动测过 arm64，没测过 x86_64 和更大的图。

## 6. 导入与探测

### 6.1 导入

- 拉取最高画质。最简单的情况是只推一个普通 MP4，直接播放就够了。
- 外接音轨、字幕、封面和歌词都是可选的，采集端能拿到就推。推外接音轨时，每条都带上 `language`、`label` 和 `is_default`。
- 平台同一条音轨有多种格式时，优先选带 sidx 的 fMP4（m4a）。这样清单可以直接引用原件，不需要即时打包。不带 sidx 的 fMP4 和 WebM 都不能进清单，也不在即时打包的输入范围内（第 8.7、16 节）。
- 平台的低画质版本不导入。

### 6.2 探测

每个原件下载完成后，由 `download` 流水线在同一步里探测，所有结果在同一个事务里写入：

- **音视频原件**
    - ffprobe 加上 sidx 解析，写入 `av_file` 和 `av_stream`，包括 `codec_string` 和 `rotation`。
    - 带 `attached_pic` 的流提取为 `EMBEDDED` 封面。
    - 内嵌的文字字幕提取为 VTT，写入 `media_caption`，记为 `EMBEDDED`。
    - 标签里的歌词提取为 LRC，写入 `media_lyrics`，记为 `EMBEDDED`。
    - 把显示尺寸和时长写入 `media`。
- **图片原件**：把按 EXIF 方向旋转后的宽高写入 `media`。
- **Live Photo**：宽高来自图片原件，时长来自视频原件。换掉哪个原件，就探测哪个、写哪几列。
- **外挂文件**：字幕和歌词下载完成后马上转换格式。

ffprobe 解不开文件时，按"输入被拒"处理（见 [job_queue.zh-Hans.md](./job_queue.zh-Hans.md) 6.1）：原件记为 `FAILED`，写入 `last_error`。

导入的原件探测完还要过准入校验：探测出的类型必须等于 `declared_kind`。不一致时软删除刚上传的文件，什么都不写，原件记为 `FAILED`、`KIND_MISMATCH`（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 7 节）。

用户手动上传的原件不经过 `download` 流水线：提交草稿或添加原件时，先在事务之外探测，再按探测结果校验组合规则（第 4 节），通过后在一个事务里写入，所以插入时 `status` 就是 `COMPLETED`。探测失败或组合不对，请求直接返回 400，什么都不写。编辑时，还没下载完的导入原件按声明的 `kind` 计入组合，所以失败的原件也能替换、删除。

### 6.3 导入数据格式

采集端（stationary-script）推送给 `POST /api/v1/post/sync` 的每个媒体，不再带 `tracks` 数组，改为：

```text
media item
  external_id, title, description, type, tags, create_time, published_time   （和现在一样）
  originals[]   至少 1 个  { url, source_key, kind, language?, label?, is_default? }
  cover         可选       { url, source_key }
  captions[]    可选       { url, source_key, language?, label?, is_default? }
```

- **`url`** 是一个地址，或者按优先顺序排列的地址数组：平台给了同一个文件的多个地址（镜像、不同 CDN 线路）时都推送过来，下载时一个取不到就换下一个（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 4.5 节）。服务端存为 `source_urls`。
- **只给地址和声明，不给流信息。** 编码、宽高、时长、sidx、`segment_base` 都由服务端探测（第 6.2 节），采集端不再推断，`duration`、`quality`、`stream_layout`、`metadata` 等字段一律删除。
- **只给最高画质。** 平台的低画质版本不推送。
- **`source_key`** 是这个资源在该媒体里的稳定键，比如 `video`、`audio:ja`、`caption:zh-CN`。同步时按它匹配：键相同就认为是同一个资源，即使 URL 变了（平台的签名 URL 每次都会变）也不重新下载；资源真的变了（比如平台有了更高画质），采集端要换一个键。同一个媒体里，同一类（原件、字幕）的键不能重复。
- **`kind`** 是原件的类型：`VIDEO`（含视频流）、`AUDIO`（只有音频）、`IMAGE` 或 `PDF`。原件按键和 `kind` 一起匹配：同一个键换了 `kind`，就当作新的原件，旧的删掉，新的重新下载、重新核对。
- **`language`、`label`、`is_default`** 是导入时的声明（第 3.7 节）：原件上的声明作用于它里面的音频流，字幕上的声明作用于这条字幕。
- 组合规则（第 4 节）在入口按声明的 `kind` 校验，比如 VIDEO 恰好一个 `VIDEO` 原件，加上任意个 `AUDIO` 原件。不通过的请求返回 400，错误里写明是哪个帖子、哪个媒体。
- **同步不撤销用户的修改**（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 8 节）：用户删除或替换过的来源键不再同步；用户改过的类型、标题、描述、发布时间不覆盖；来源按生效的类型取舍，用户上传的原件和封面占着的位置，导入的不再插入。

### 6.4 不在范围内的元数据

ID3、EXIF 这类描述性标签不提取：

- 不用拍摄时间填 `published_time`。schema 里 `published_time` 的定义是"在来源平台上的发布时间"，拍摄时间是另一回事。
- 以后要按拍摄时间排序时，再加一个单独的 `captured_time` 字段，从原件里回填。原件不会被修改，标签一直都在。
- GPS 不写入数据库。

## 7. 播放组装

一个与协议无关的模块，负责所有播放相关的读取。详情 DTO、HLS 清单、DASH 清单都通过它取数据，其他代码不直接连接这些表。它的工作：

1. 按媒体 ID 批量读取原件、`av_file`、`av_stream`、字幕、歌词、封面和预览图，每张表一次 `WHERE media_id IN (...)` 查询，在内存里拼起来。
2. 选出视频流：取含视频的原件里的第一条视频流。
3. 列出所有音轨，标出默认音轨。
4. 判断是否需要清单（第 8.1 节）。需要时，为每条要放进清单的流找来源，按顺序：
    - 原件本身就是带 sidx 的单流 fMP4：清单直接按字节范围引用原件；
    - 原件是普通 MP4、MOV 或 M4A（ISO BMFF，非分片）：即时打包（第 8.7 节）；
    - 其他格式：这条流不进清单（第 16 节）。视频流不能进清单时，整个媒体不给清单，只能直接播放。
    - 远期有了派生文件（第 17.2 节）时，派生文件排在即时打包之前。
5. 挂上字幕。

服务端不判断编码兼容性。所有流都带上 `codec_string` 下发，由客户端判断。

### 7.1 详情 DTO 里的播放信息（示意）

```text
playback
  direct_url        原件地址，任何形态都有
  hls_url, dash_url 只在需要清单、而且视频流能进清单时有（第 8.1 节）
  video             { codec, codec_string, width, height, rotation, frame_rate }
  audio_tracks[]    { id, codec, codec_string, language, label, is_default, channels, in_direct, in_manifest }
                    in_direct：direct_url 里有没有这条音轨；in_manifest：清单里有没有（第 16 节）
  captions[]        { id, language, label, is_default, vtt_url }
  lyrics[]          { id, language, label, is_default, timing, lrc_url }
```

字段的具体命名在实施时定。

## 8. 播放

### 8.1 播放方式

原则：**能直接播放就直接播放原件，直接播放拿不到需要的音轨或文件时，才用清单。** 即时打包只在用到清单、而且原件不是 fMP4 时发生，所以大部分播放仍然直接从 S3 读原件，不经过服务端。

**服务端什么时候给清单。** 服务端不替客户端选择，只给出能用的地址。`direct_url` 一直都有；满足下面任一条件，并且视频流能进清单时，才给 `hls_url`、`dash_url`：

- 有多个原件（外接音轨，或者视频和音频分开存放）；
- 有多条音轨（包括同一个文件里的多条）；
- 有字幕。我们自己的播放器直接挂 VTT，用不上清单；但外部播放器只能拿一个 URL，字幕只能写进清单。

**各端怎么选。**

| 媒体形态                               | 网页                                                                                                                                                                           | Flutter                                                                  | 外部播放器                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ---------------------------------------- |
| 1 个原件，1 条音轨（有没有字幕都一样） | 直接播放，字幕由播放器挂载                                                                                                                                                     | 同左                                                                     | 没有字幕时给原件地址；有字幕时给清单地址 |
| 1 个原件，多条音轨                     | 直接播放默认音轨；Safari 用 `audioTracks` 原地切换。其他浏览器只播文件里的第一条，切到别的音轨时从当前位置改用清单，切回第一条时回到原件（默认音轨不是第一条时一开始就用清单） | 直接播放，在播放器里切换（iOS 模拟器已通过，真机待验证；不行就改用清单） | 原件地址，播放器自己能切                 |
| 多个原件（外接音轨、音视频分开）       | 默认音轨在原件里时直接播放，选外接音轨时改用清单，选回原件里的音轨时回到原件；否则一开始就用清单                                                                               | 清单                                                                     | 清单地址                                 |

客户端只判断“直接播放能不能拿到需要的东西”，不判断原件格式；需要打包与否完全由服务端决定。

### 8.2 两种清单

两种清单都在请求时生成，不写入数据库，引用的是同一批文件里的同一段字节。

**DASH**

- fMP4 原件的流用 `SegmentBase`，写入 `init_range` 和 `index_range`。sidx 由播放器自己读取。
- 即时打包的流用 `SegmentTemplate` 加 `SegmentTimeline`，`initialization` 和 `media` 指向我们的打包地址（第 8.7 节）。
- 整个 Period 共用同一个 `presentationTimeOffset`：取所有选中流里最小的 EPT（按秒计），再换算成每条流各自的 timescale。不能给每个文件单独归零，那样会抹掉视频和音频之间本来就有的偏移（B 帧、AAC priming），造成音画不同步。
- 每种语言的音频一个 AdaptationSet，带 `lang`、`Label`，默认音轨带 `Role` main。
- 字幕作为 `text/vtt` 的 AdaptationSet。
- 继续使用 `dash-manifest.ts`，但要改成读组装模块，并改用共同的偏移。

**HLS**

- 主列表里，一条 `EXT-X-STREAM-INF` 对应唯一的视频档位，带 `CODECS`、`RESOLUTION`、`BANDWIDTH` 和 `AUDIO` 分组。
- 每条音轨一条 `EXT-X-MEDIA TYPE=AUDIO`，带 `LANGUAGE`、`NAME` 和 `DEFAULT`。
- 字幕写成 `EXT-X-MEDIA TYPE=SUBTITLES`，供外部播放器使用。
- 每条流一个分片列表，在请求时生成：
    - fMP4 原件：用 `EXT-X-MAP` 指向 init 段，再用 `EXT-X-BYTERANGE` 逐个列出分片。读 `index_range` 那一小段 sidx 展开，按文件缓存。`mp4-segment.ts` 已经能解析 sidx。
    - 即时打包：`EXT-X-MAP` 和每个分片都指向我们的打包地址，不带字节范围（第 8.7 节）。

### 8.3 各端使用的协议

| 端                                 | 协议                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| 网页                               | 用到清单时默认 HLS；DASH 是高级选项，放在播放器设置的“播放方式”页里，不做自动回退 |
| iOS、macOS（Flutter）              | HLS，AVPlayer 不支持 DASH                                                         |
| Android（Flutter）                 | 两种都可以                                                                        |
| 外部播放器（VidHub、SenPlayer 等） | 两种都提供                                                                        |

不做自动回退：HLS 出错就悄悄改用 DASH，会掩盖 HLS 的问题，也说不清某次播放用的是哪种协议。

### 8.4 网页播放器

网页只用我们封装的播放器，不用浏览器原生的播放和控件。

```text
播放器组件
  ├─ 媒体元素：普通 <video>（直接播放原件），或 hlsjs-video（HLS）/ dash-video（DASH）
  │            只有这一层随播放方式和协议变化
  └─ 媒体元素以上，各种方式共用
       音轨菜单   按 playback.audio_tracks 列出，选中的是用户选的音轨，不读引擎的列表
       字幕       把 VTT 直接加到 text track 上，不经过清单里的 SUBTITLES
       能否播放   对每条流的 codec_string 调用 MediaSource.isTypeSupported()
```

**用原件还是用清单，由选中的音轨决定。** 规则见第 8.1 节。播放器只记一个状态：用户选的音轨（没选时是默认音轨）。每条音轨的来源是：

- **原件**：音轨在原件里，并且浏览器能直接切换文件里的音轨（`'audioTracks' in HTMLMediaElement.prototype`，目前只有 Safari），或者它就是文件里的第一条音轨（其他浏览器只播第一条）。原件是浏览器打不开的容器（MKV）时不算。
- **清单**：不能从原件拿到，但在清单里，并且服务端给了清单。
- **都拿不到**（比如外接 MP3，或没有清单时原件外的音轨）：在音轨菜单里列出来但不能选，注明原因（第 16 节）。

选中音轨的来源是原件就直接播放原件，否则用清单。所以每次选音轨都重新决定，两个方向都会切换：选了原件给不了的音轨就换成清单，再选回原件里的音轨就回到原件，不让分片继续经过服务端。来源不变时不换媒体元素：原件上用 `audioTracks[i].enabled` 原地切换（原件里的音轨按文件顺序 `stream_index` 对应 `audioTracks` 的顺序；Safari 打开文件时不一定启用选中的音轨，所以 `loadedmetadata` 时也启用一次），清单上在引擎的音轨列表里按清单标签选中。

**切换来源时尽量不打断。** 换一个媒体元素（原件、HLS、DASH 之间，包括在设置里换协议）时：

- 记下当前位置、总时长、播放状态和倍速，把当前画面画到一个 canvas 上盖住视频，显示加载转圈。
- 新元素在原来的位置开始播放（暂停时是能显示那一帧）之前，画面、时间、进度条和播放按钮都停在切换那一刻，不会黑屏，也不会跳回 0:00。
- HLS 用 hls.js 的 `startPosition` 和 `audioPreference` 直接从原位置、用选中的音轨开始加载，不先拉第 0 段再跳转。原件和 DASH 在 `loadedmetadata` 时跳到原位置，DASH 的音轨在引擎列出后再选中。
- 原来暂停就保持暂停：恢复时调用 `pause()`，它同时取消元素的 autoplay。

实测（post 1，网页、本地开发环境）：原件切到 HLS 约 1 秒开始播放，之前约 1.5 秒，而且中间是黑屏、时间归零；切回原件几十毫秒。

**“播放方式”是状态，不是开关。** 设置里的“播放方式”一行一直显示当前是“原件”还是 HLS / DASH，点进去有一句说明。清单协议（HLS 或 DASH）作为高级选项放在这一页，只影响用到清单时用哪种，选择存在本地。

- **HLS 在所有浏览器上都用 hls.js。** Chrome、Edge、Firefox 和桌面版 Safari 基于 MSE；iOS 上的浏览器（底层都是 WebKit）基于 ManagedMediaSource，需要 iOS 17.1 以上。Safari 也不切换到原生 HLS，这样各浏览器的音轨列表和清晰度信息都来自 hls.js，行为一致。
- **DASH 需要一段音轨桥接。** Video.js 10.3 的 `dash-video` 不会填写 `media.audioTracks`，要自己补上：加载后把 dash.js 的 `getTracksFor('audio')` 转换成 `audioTracks`，用户切换时调用 `setCurrentTrack()`。以后 Video.js 官方补上这个功能，就删掉桥接。
- **兼容性由客户端判断。** 浏览器之间差别很大，有些还取决于硬件（Chrome 能否播放 HEVC 要看有没有硬件解码；AC3 和 EAC3 在 Safari 能播，在 Chrome 一般不能），服务端无法得知：
    - 不支持的音轨不列出；
    - 视频流不支持时，提示用户下载原件。
- **iOS 17.1 之前**没有 MSE，只能直接播放原件。

### 8.5 外部播放器的地址

外部播放器只拿到一个 URL，不会带上 cookie，也不会在播放中途刷新清单。所以：

- 清单的 URL 带一个可以撤销的播放 token；
- 清单里引用的分片地址指向我们自己的稳定地址，不直接写入会过期的预签名 URL。fMP4 原件的分片由服务端 302 跳转到 S3 预签名 URL；即时打包的分片由服务端直接返回（第 8.7 节）。

细节等真正对接外部播放器时再定。现在只要求：清单和分片的地址不依赖 cookie。

### 8.6 清晰度标签

按短边计算，即 `min(width, height)`。竖屏视频旋转前后短边不变，所以不受 `rotation` 影响。

### 8.7 即时打包

普通 MP4 不能直接进清单：HLS 的分片只能是 MPEG-TS 或 fMP4，DASH 的 `SegmentBase` 要求带 sidx 的 fMP4。而普通 MP4 的样本数据和 fMP4 一样，只是索引集中在 moov 里，样本在 mdat 里交错存放。即时打包就是在请求时，把普通 MP4 里的一条流现做成 fMP4 分片，原件不动，也不存副本。这是点播打包的常见做法，比如 nginx-vod-module、Unified Origin、AWS MediaPackage。

- **输入**：ISO BMFF 的非分片文件（MP4、MOV、M4A），moov 在头或在尾都可以。其他格式不打包（第 16 节）。
- **分片索引**：用 Range 请求读出 moov，从样本表（`stsz`、`stco`/`co64`、`stsc`、`stts`、`ctts`、`stss`）算出每条流的分片：视频在关键帧处切，目标时长约 6 秒；音频每条单独按约 6 秒切，不对齐视频的分片边界（HLS 和 DASH 都不要求对齐，这样每个文件的索引可以独立计算和缓存）。结果按文件缓存在 Redis，可以随时重算；原件只增不改（第 2 节），缓存不需要失效。不加表，也不存对象。
- **init 段**：由原件的 `trak` 生成单流的 `moov`，sample entry 原样搬过来，再加上 `mvex`。
- **分片**：生成 `moof`（`tfdt` 加 `trun`，带样本时长、大小、关键帧标记和 `ctts` 偏移），后面接 `mdat`。`mdat` 的内容就是从原件按字节范围读出来的样本数据。不解码，也不调用 ffmpeg。
- **时间对齐**：`elst` 换算进 `trun`（version 1）的有符号合成偏移，init 段不带 `edts`，`tfdt` 用原件的解码时间。这样分片的时间轴就是原件的呈现时间轴，各条流不单独归零；清单里即时打包的流起始偏移为 0。
- **地址**：`/api/internal/media/:id/packaged/:streamId/init.mp4` 和 `.../:segment.m4s`，带和清单相同的播放签名（第 8.5 节）。具体路径在实施时定。
- **读取原件**：ffmpeg 写出的文件通常逐个样本交错存放音视频，一个 6 秒的分片在原件里散成上百段。每段一个 Range 请求会让分片慢到几秒（S3 每次请求有固定延迟），播放卡顿。所以相邻的段只要间隔不超过 32 KiB，就合并成一次读取，多读的别条流的字节直接丢掉；每次读取最多 1 MiB，先读到的先发出去。读取向前并发，最多领先 32 次读取或 4 MiB。这样一个分片通常只要几次请求，耗时从约 6 秒降到 0.2 到 0.4 秒。
- **代价**：这些分片的字节要经过服务端转发，不能 302 到 S3。CPU 开销很小，只在需要清单、而且原件不是 fMP4 时才发生（第 8.1 节）。
- **依赖**：用 mp4box.js 解析 moov 和生成 init 段。moov 先按 Range 读出来，不必把整个文件读进内存。moof 自己写，因为它的 `createFragment` 只能处理已在内存里的样本。

## 9. Live Photo

- 由一个图片原件和一个视频原件组成，按文件内容区分哪个是图片、哪个是视频。
- 播放视频原件；客户端判断视频编码不支持时，只显示静态图片。
- 原件不做任何修改，Apple 用来配对图片和视频的 content identifier 因此得以保留。
- Android 的 Motion Photo（JPEG 后面附加 MP4）暂时不处理，当作普通图片。

## 10. 生命周期

沿用任务书里 File 一对一的生命周期：每个业务记录拥有自己的 File，不复用。

- **删除原件**（包括替换）：在同一个事务里删除它的 `av_file`、`av_stream`、`EMBEDDED` 字幕、`EMBEDDED` 歌词、`EMBEDDED` 封面，以及这个媒体的所有预览图（包括失败行）；这些行引用的 `file` 全部标为 DELETED。然后用 `markChanged` 报告原件变化，触发重新生成。
- **删除或替换封面**：删除封面行和所有预览图，对应的 `file` 标为 DELETED。
- 用户删除或替换的是导入的原件、字幕或封面时，它的键记入 `media.excluded_source_keys`，下次导入不会再加回来（[failure_handling.zh-Hans.md](./failure_handling.zh-Hans.md) 第 8.1 节）。
- **删除媒体**：沿用现有的软删除，各表的行不动。
- **清理 S3**：由 DELETED 推进到 PURGED 的清理任务负责，目前还没有实现。

## 11. 任务队列的改动

| 流水线                           | 改动                                                                                                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `download`                       | 产出改为写入 `media_original`、`media_cover`、`media_caption`、`media_lyrics`，下载后在同一步里探测（第 6.2 节）                                                                                         |
| `cover`                          | 改名为 `preview`，读 `media.content` 和 `media.cover`，产出 `media.preview`。`recordFailure` 写入预览图的失败行。延续 `cover` 的例外：最终失败或无事可做时，也报告 `media.preview`，避免下游永远等不到它 |
| `ai.describe`、`ai.image:<空间>` | 读的方面从 `media.cover` 改为 `media.preview`，图片来源改用 LARGE 预览图                                                                                                                                 |

- 库级的方面 `library.cover_config` 随 `Library.cover_qualities` 一起删除。
- 即时打包在请求时进行（第 8.7 节），不新增流水线。以后要加流水线（比如第 17 节的派生文件），按 [job_queue.zh-Hans.md](./job_queue.zh-Hans.md) 9.4 节的步骤加入。

## 12. 迁移

1. Track 里属于原件的内容轨（CONTENT）写入 `media_original`。所有音视频文件重新探测，写入 `av_file` 和 `av_stream`；图片也重新探测，把宽高写入 `media`。
2. 非系统生成的封面（COVER）写入 `media_cover`，记为 `FILE`。系统生成的封面不迁移，对应的 `file` 标为 DELETED，由 `preview` 流水线重新生成预览图。
3. 外挂字幕写入 `media_caption`，记为 `FILE`，必要时转成 VTT。
4. 平台导入的低画质版本：Track 行不迁移，对应的 `file` 标为 DELETED，并写入 `delete_time`，S3 上的对象不动。
5. 删除 Track 表。

迁移时不保留旧结构，也不双写（任务书 2.4）。

第 1 阶段没有单独上线，封面的迁移并入这一步。上线顺序（`src/scripts/migrate_media_originals.ts`）：

1. 停掉 worker，运行 `stash`：把 `public.track` 里有效的行复制到 `legacy.track`（枚举列存成文本）。`db:migrate` 只管 public schema，这份副本不会被删掉。
2. 运行 `bun run db:migrate`，建新表、删掉 `track`。
3. 运行 `apply`（默认只统计，加 `--apply` 才写入）。它逐个媒体读 `legacy.track`，探测已完成的文件，写入原件、封面和字幕，把不迁移的文件标为 DELETED，删掉旧的 `cover` 队列，并请求每个库扫描 `download` 和 `preview`。已经有原件的媒体会跳过，中断后可以重跑。
4. 确认无误后运行 `drop`，删掉 `legacy` schema。

导入的原件迁移后 `source_key` 是 `legacy:<类型>:<variant_key>`，采集端不会发这种键，所以下次同步这个帖子时，旧原件会被换成平台当前的最高画质。导入的封面迁移后键是 `cover`，和采集端一致，不会重新下载。

## 13. 分阶段

每个阶段结束时，产品都能完整运行。

**第 1 阶段：封面与预览图**

- 新建 `media_cover` 和 `media_preview`，`cover` 流水线改为 `preview`。这一阶段原件还在 Track 里，预览图从 Track 的内容轨读取原件。
- 迁移封面，删除 `Library.cover_qualities`。

**第 2 阶段：原件、流信息和播放**

- 新建 `media_original`、`av_file`、`av_stream`、`media_caption`，给 `media` 加摘要列。
- 实现播放组装模块，改写 DASH 清单，新增 HLS 清单。
- 网页播放器默认改用 hls.js，在设置里可以切到 DASH。
- 修改客户端用到的 DTO，完成迁移，删除 Track。
- 这一阶段已经能播放现有的两种形态：直接播放，以及视频和音频分开存放的 fMP4（如 B 站）。

**第 3 阶段：多音轨与即时打包**

- 先做原型验证：一个普通 MP4 加一个外接 M4A，即时打包成 HLS 和 DASH，在 hls.js、dash.js、AVPlayer 和一款外部播放器（如 Infuse）上验证切换音轨、跳转、音画同步。原型能跑通再正式实施。
- 实现即时打包（第 8.7 节），接入播放组装第 4 步，按第 8.1 节决定什么时候给清单。
- 各端按第 8.1 节选择直接播放或清单。
- 导入时可以推送外接音轨，优先选带 sidx 的 fMP4（第 6.1 节）。只推一个普通 MP4 也照常播放。
- 探测时把内嵌的文字字幕提取为 VTT，写入 `media_caption`（第 6.2 节，第 2 阶段尚未实现）。
- 界面上标出第 16 节里不支持的情况，说明原因，不当作故障。
- 网页播放器的 DASH 音轨桥接已经在第 2 阶段完成。

**第 4 阶段：歌词**

已实施内嵌的纯文本歌词，只在服务端：

- 新建 `media_lyrics`（第 3.9 节）。列和 CHECK 约束一次建全，以后加外挂歌词、带时间的歌词都不用改表；现在只会产生 `EMBEDDED` + `NONE`。
- 探测时读取标签里的歌词（第 6.2 节），和内嵌字幕在同一步、同一个事务里写入。每条存成一个 UTF-8 的 LRC 文件，只有歌词行、没有时间戳（`timing = NONE`），记为 `EMBEDDED`，引用原件。媒体还没有默认歌词时，第一条设为默认。
- ffprobe 报出的标签名（用 ffmpeg 现场生成的文件核实过）：
    - MP3 的 USLT：`lyrics-<语言>`，有内容描述时是 `lyrics-<描述>-<语言>`。描述记为 `label`；`XXX`、`und`、`zxx` 当作没有语言。ffmpeg 自己写歌词时用的是 TXXX 帧，读出来的名字相同。
    - M4A 的 ©lyr：`lyrics`。
    - FLAC 和 Ogg 的 Vorbis 注释：`LYRICS` 或 `UNSYNCEDLYRICS`。Ogg 的注释在流标签里，不在格式标签里。
- 删除或替换原件时，在同一个事务里删除它的 `EMBEDDED` 歌词，LRC 文件标为 DELETED（第 10 节）。
- 详情 DTO 的播放信息加上 `lyrics[]`（第 7.1 节），网页和 Flutter 的类型同步加上，界面暂不显示。

暂缓：

- 客户端显示歌词。
- 带时间的歌词（`LINE`、`WORD`）：ffmpeg 不读 ID3 的 SYLT。标签里的文字本身就是带时间戳的 LRC 时，现在也记为 `NONE`。
- 外挂歌词（`FILE`）：采集端推送、用户上传，以及草稿和导入数据格式（第 6.3 节）里的歌词字段。

转码不在计划内，见第 17 节。

## 14. 待定

- **外部播放器鉴权的细节**：等真正对接时再定（第 8.5 节）。
- **预览图生成会不会带上元数据**：需要核实现在的 ffmpeg 命令（第 5 节）。
- **AVPlayer 切换 MP4 内嵌音轨后，听到的语言有没有变**：iOS 模拟器上已经确认音轨状态会切换，所以 iOS 先按直接播放实现（第 8.1 节）。模拟器没有声音，还要在真机上听一下。
- **外接音轨走 HLS 时，开头会不会先响一下英语**：AVPlayer 会先按系统语言请求几个分片，随后才切到默认音轨。要在真机上听。
- **外部播放器能否读出 HLS 清单里的 VTT 字幕**：决定第 8.1 节“有字幕就给清单”这一条对外部播放器是否有效，要逐款实测。

已解决：

- **mp4box.js 能否在服务端只靠 Range 请求工作**：能。moov 先按 Range 读出来，再交给 mp4box.js 解析样本表、生成 init 段。它的 `createFragment` 只能处理已经读进内存的样本，所以 moof 是自己写的，mdat 按字节范围从原件读（第 8.7 节）。

## 15. 删除清单

- Track 表，以及 TrackType、TrackPurpose、TrackStreamLayout、TrackQuality 四个枚举。
- `TrackMetadata`、`MediaStream` 类型，以及 `metadata`、`streams` 两个 JSONB 列。
- `Library.cover_qualities`。
- `media-playback.ts` 里的推导逻辑、`track-format.ts`、`features/ingest/track-metadata.ts`，以及 `queries.ts` 里硬编码的编码字符串。
- `backfill_track_formats` 和 `migrate_track_fields` 两个脚本。
- `media-composition.ts` 里按 Track 组合的规则，由第 4 节的规则取代。
- 客户端里管理 Track 和变体的界面（`ManageTracksDialog.vue`、`MediaVariantsManager.vue`）：改写或删除，实施时逐个确认。

## 16. 支持边界

支持有边界，不无限兜底。下表是我们自己的播放器（网页、Flutter）和外部播放器（SenPlayer、VidHub、Infuse 等）的正式支持范围。边界之外的情况在界面上说明原因，不当作故障处理。

| 原件情况                                               | 网页                                                                      | Flutter                            | 外部播放器                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------- |
| MP4，单音轨                                            | ✓ 直接播放                                                                | ✓ 直接播放                         | ✓ 原件地址                                |
| MP4，内嵌多音轨                                        | ✓ 先直接播放；Safari 原地切换音轨，其他浏览器切音轨时改用清单（即时打包） | ✓ 直接播放并切换（iOS 真机待验证） | ✓ 原件地址                                |
| MP4 + 外接音轨（MP4、M4A 或 fMP4）                     | ✓ 默认音轨在原件里时先直接播放，选外接音轨时改用清单                      | ✓ 清单                             | ✓ 清单地址                                |
| fMP4 视频 + fMP4 音频（如 B 站）                       | ✓ 清单                                                                    | ✓ 清单                             | ✓ 清单地址                                |
| 外挂字幕                                               | ✓ 播放器挂载                                                              | ✓ 播放器挂载                       | 视频能进清单时 ✓ 写进清单；VTT 支持待实测 |
| 内嵌文字字幕（SRT、ASS、mov_text）                     | ✓ 提取为 VTT（ASS 丢样式）                                                | ✓ 同左                             | ✓ 播放器自己读                            |
| 内嵌图形字幕（PGS、VobSub）                            | ✗                                                                         | ✗                                  | ✓ 播放器自己读                            |
| MKV 视频                                               | ✗ 不支持                                                                  | Android ✓ 直接播放；iOS ✗          | ✓ 原件地址；外接音轨、外挂字幕拿不到      |
| 外接音轨是 MP3、FLAC、AAC（ADTS）、Opus/Ogg、WebM、MKA | 这条音轨不可用                                                            | 这条音轨不可用                     | 这条音轨不可用                            |
| 外接音轨是 fMP4，但不带 sidx，或一个文件里有多条流     | 这条音轨不可用                                                            | 这条音轨不可用                     | 这条音轨不可用                            |
| 编码客户端解不了（如 Chrome 上的 AC3）                 | 不列出这条音轨；视频解不了时提示下载原件                                  | 同左                               | 由播放器决定                              |

后两类以后可以逐步补上：单独的音频格式可以按格式加进即时打包（都是“解析帧、套 fMP4 头”的同类工作），编码兼容需要转码（第 17.2 节）。

## 17. 远期选项

都不在当前计划内，只说明方向，并约束现在的实现不要把路堵死。

### 17.1 整理原件（按库开关，默认关闭）

- **只做两件事**：多流合一（把外接音轨、外挂字幕用 `-c copy` 并进主文件），以及 faststart（把 moov 移到文件头）。编码数据不变，不转码，不拆流。
- **不拆成单流 fMP4**：那样视频文件里没有声音，下载下来是一堆零散文件，原件就不完整了。
- **只用于用户上传的媒体**：平台导入的媒体同步时按 `source_key` 逐个替换原件，合并后就对不上了。
- **符合“原件只增不改”**（第 2 节）：整理就是插入新原件、删除旧原件，再重新探测，不需要新表。
- **现在要守住的**：代码里不要假设原件的字节永远和上传时一致，比如不要按原件哈希去重。

### 17.2 派生文件（`av_rendition`）

主要为分享准备：对方的设备和网络不确定，需要通用编码（H.264、AAC）和更低的码率，大量访问时也要能直接从 S3/CDN 读取，不经过服务端。

```text
av_rendition  id, media_id, source_stream_id → av_stream, recipe, recipe_version,
              file_id, last_error
              unique(source_stream_id, recipe)；index(media_id)
              CHECK ((file_id IS NOT NULL) <> (last_error IS NOT NULL))
```

- 配方以转码为主，比如 `video-1080`、`video-720`、`audio-aac`；`remux`（`-c copy` 成单流 fMP4）也可以是一种配方。
- **只在用户主动选择时生成**，比如创建分享链接时勾选“生成兼容版本”。界面显示占用的空间，可以随时删除。
- 和 `media_preview` 一样，一行要么是成功的结果，要么是最终失败。产物有自己的 `av_file` 和 `av_stream` 行。删除原件时，由它派生的行一并删除。
- 播放组装第 4 步里，派生文件排在即时打包之前（第 7 节）。
- 分享本身（权限、链接、有效期）是另一块功能，不在本文范围内。

### 17.3 WebDAV 虚拟目录

给外部播放器按媒体暴露一个目录（如 `movie.mp4`、`movie.zh.vtt`），由播放器按文件名加载外挂文件，补上“视频不能进清单时外部播放器拿不到外挂字幕”这一块。等对接外部播放器时再评估。

### 17.4 不做的

- **存储重封装副本作为播放前提**：存储翻倍，大部分用户不会接受。
- **在播放端转换容器**（mp4box.js 喂 MSE、原生合成、换 media_kit）：复杂度分散到每一端，外部播放器还是解决不了。
- **服务端用 ffmpeg 实时重封装**：要常驻进程按会话代理字节流，和原件直连 S3 的结构冲突；即时打包能做到同样的事，而且不需要 ffmpeg。

## 18. 参考

| 做法                                                   | 来源                                                  |
| ------------------------------------------------------ | ----------------------------------------------------- |
| 媒体对象带摘要（时长、清晰度），逐条流的细节放在下一层 | YouTube Data API 的 `contentDetails` 和 `fileDetails` |
| 每条流记录旋转角度                                     | Jellyfin 的 MediaStream                               |
| 同一批 CMAF 分片，Web 和 Android 用 DASH，Apple 用 HLS | YouTube                                               |
| 只存原件，HLS/DASH 分片在请求时从 MP4 打包             | nginx-vod-module、Unified Origin、AWS MediaPackage    |
| 原件能直接播放就直接播放，不能才重封装或转码           | Jellyfin、Plex                                        |
| 拍摄时间等 EXIF 信息作为单独字段，不和发布时间混用     | Immich、Apple Photos                                  |
| 上传时去掉 EXIF                                        | X、小红书。我们保留原件不动，所以改为在对外交付时处理 |
