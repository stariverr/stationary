# 架构

> 本文译自英文原文 [architecture.md](./architecture.md)，内容以英文为准。

Stationary 由哪些部分组成：进程、存储、数据模型、内容的生命周期，以及谁能看到什么。每一部分都链接到详细说明它的文档。

- **管辖范围**：整个系统的形态。`apps/server/src/db/schema`、`relations.ts`、回收站和清理代码（`features/trash`、`features/cleanup`）、库的访问控制（`features/library/access.ts`）。
- **什么时候读**：新增表、进程、存储或客户端之前；修改内容的删除、恢复或共享方式之前。
- **不包括**：媒体相关的表和播放（[media.md](media.zh-Hans.md)）、导入的保存和下载（[ingest.md](ingest.zh-Hans.md)）、任务队列（[job_queue.md](job_queue.zh-Hans.md)）、搜索（[search.md](search.zh-Hans.md)）、帖子之间的关系、备注、评分和规划中的访问模型（[content_model.zh-Hans.md](content_model.zh-Hans.md)）、所有权和团队（[ownership_and_teams.md](ownership_and_teams.zh-Hans.md)）、部署（[deployment.md](deployment.zh-Hans.md)）。

## 组成部分

```mermaid
flowchart LR
    subgraph 客户端
        W[网页浏览器]
        F[Flutter 应用]
        S[同步脚本 / API token]
    end
    subgraph Stationary
        C[Caddy :4000]
        N[Nuxt 网页 :3000]
        A[Hono 服务端 :9400]
        Q[队列 worker]
    end
    P[(PostgreSQL<br/>pgvector、pg_trgm、unaccent)]
    R[(Redis)]
    O[(S3 兼容存储)]
    W --> C
    F --> C
    S --> C
    C -->|/api| A
    C -->|其余请求| N
    N -->|SSR 请求| A
    A --> P
    Q --> P
    A --> R
    Q --> R
    A --> O
    Q --> O
    W -.->|文件，签名 URL| O
    F -.->|文件，签名 URL| O
```

| 部分                | 作用                                                                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`       | Bun + Hono + Drizzle。给客户端用的内部 API（`/api/internal`）、给同步程序用的公开 API（`/api/v1`，见 [external_api.contract.md](external_api.contract.zh-Hans.md)）、登录（Better Auth） |
| 队列 worker         | 下载、头像、预览图、AI 描述、搜索文档和向量，以及每日清理。运行在服务端进程里（`SERVER_ROLE=all`），或者单独运行（`src/worker.ts`）                                                      |
| `apps/web`          | Nuxt（服务端渲染）、Vue 3、Tailwind CSS v4。设计系统见 [DESIGN.md](../DESIGN.md)                                                                                                         |
| `apps/flutter`      | iOS、Android、macOS、Windows 和 Linux。功能跟随网页端；通过系统浏览器登录                                                                                                                |
| `apps/apple`        | 原生 SwiftUI 客户端。已暂停：不跟随服务端的变化                                                                                                                                          |
| `packages/markdown` | `@stationary/markdown`：Markdown 正文的 comark 选项、公式插件和 `inline:` 规则，服务端和网页共用，两边对同一段文字的解读一致                                                             |
| PostgreSQL          | 唯一的持久存储：所有记录、任务队列、搜索文档和向量                                                                                                                                       |
| Redis               | 丢了也没关系的状态：AI 供应商的限流和熔断、登录限流、短期缓存（查询向量、rerank 分数、打包索引）                                                                                         |
| S3                  | 所有文件。客户端通过签名 URL 直接从存储或 CDN 读取文件；只有即时打包的视频分片经过服务端（[media.md](media.zh-Hans.md) "即时打包"）                                                      |

单镜像在一个容器里运行 Caddy、Nuxt 和服务端（含 worker）；Helm chart 把 web、server、worker 拆成独立的 Deployment。两种方式见 [deployment.md](deployment.zh-Hans.md)。

## 数据模型

```mermaid
erDiagram
    User ||--o{ Library : "拥有"
    User ||--o{ UserGroupMember : "属于"
    UserGroup ||--o{ UserGroupMember : "包含"
    Library ||--o{ Post : "包含"
    Library ||--o{ Media : "包含"
    Author ||--o{ Post : "发布"
    Post ||--o{ Media : "包含"
    Media ||--o{ MediaOriginal : "有"
    Media ||--o| MediaCover : "有"
    Media ||--o{ MediaPreview : "有"
    Media ||--o{ MediaCaption : "有"
    Media ||--o{ MediaLyrics : "有"
    MediaOriginal ||--o| AvFile : "描述"
    AvFile ||--o{ AvStream : "包含"
    User ||--o{ Rating : "评分"
    Post ||--o{ Note : "有"
    Media ||--o{ Note : "有"
```

**内容**

- **Library**：内容和访问的边界。每个帖子、媒体、作者和标签都只属于一个库。
- **Author**：平台上的一个账号，按 `(library_id, platform, eid)` 唯一，带昵称、签名和头像。
- **Post**：从平台保存下来的一条内容：`source`（平台）、`eid`（在平台上的 ID）、`kind`（帖子、问题、回答或文章）、标题、描述及其 `format`（纯文本或 Markdown）、标签、`published_time` 和原始页面的 URL。
- **Media**：一张图片、一个视频、一张 Live Photo、一个音频或一个 PDF。它属于一个帖子，或者独立存在（`post_id` 为空），这是正常状态，不是孤儿数据。它记录类型、标题、描述、在帖子里的位置（`sort_order`），以及从原件探测出的显示尺寸和时长。它不存文件地址：文件挂在各资产表上。
- **Tag**：按库区分，有别名；帖子或媒体链接到标签时，记录这条链接的来源（用户或采集端）。
- **Rating** 和 **Note**：用户自己的 1–5 星评分，以及可编辑的成员写在帖子或媒体上的纯文本备注。帖子之间的关系（引用、回复、串推、问答）、合集、标注和规划中的访问模型见 [content_model.zh-Hans.md](content_model.zh-Hans.md)。

**资产。** 一行 `File` 指向 S3 里的一个对象（`bucket`、`path`、`size`、`mime_type`、可选的哈希）。File 从不共享：每个原件、封面、预览图、字幕、歌词、头像、库封面和草稿上传都有自己的 File。媒体的文件按用途分表挂载（`media_original`、`media_cover`、`media_preview`、`media_caption`、`media_lyrics`，以及描述音视频原件的 `av_file` 和 `av_stream`），定义见 [media.md](media.zh-Hans.md)。帖子 Markdown 正文的插图不是媒体，存在 `inline_image` 里，预览存在 `inline_image_preview` 里（[content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图"）。

**身份**

| 记录         | 身份                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------- |
| Post         | `(library_id, source, eid)`，未删除的最多一行（`post_library_source_eid_active_unique`） |
| 帖子里的媒体 | 在未删除的行里按 `(post_id, source, eid)` 唯一                                           |
| 独立媒体     | 在未删除的行里按 `(library_id, source, eid)` 唯一                                        |
| Author       | `(library_id, platform, eid)`                                                            |
| 正文插图     | `(post_id, eid)`                                                                         |

`eid` 存进去之后永远不为空。同步程序给每个帖子和媒体发一个稳定的 ID；没有 ID 的请求会被拒绝，而不是给它一个随机 ID，否则下次同步就会重复。手动上传的媒体用自己的 UUIDv7 作为 `eid`。`sort_order` 只是展示顺序，从不用来识别媒体。

## 数据库规则

- 表名和列名用 snake_case。Better Auth 自己建的表（`better_user`、`better_session` 等）沿用 Better Auth 的命名。
- 不建物理外键，不用数据库级联。关系用 `relations.ts` 里 Drizzle 的 `defineRelations` 声明，只用于带类型的查询。写入前由应用检查父记录和它所在的库，依赖记录由应用自己删除，漏掉的由后台扫描发现。
- 每张表都写明谁删除它的行、什么时候删、哪些相关的行一起删。规划中的统一删除引擎见 [delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)。
- 事务里从不调用 S3、HTTP 或数据库以外的队列。事务只提交状态，外部的工作交给后台任务，对象已经不存在算作成功。

## 生命周期

### 回收站和删除

帖子和媒体有三种状态，由两列决定：

| 状态     | `recycle_time` | `delete_status` | 用户看到什么           | 资产和文件     |
| -------- | -------------- | --------------- | ---------------------- | -------------- |
| 正常     | `NULL`         | `ACTIVE`        | 出现在列表里           | 保留           |
| 在回收站 | 有值           | `ACTIVE`        | 只在回收站里；可以恢复 | 全部保留，不动 |
| 已删除   | —              | `DELETED`       | 哪里都看不到；不能恢复 | 释放（见下文） |

- **移到回收站**：给帖子和它的媒体设上 `recycle_time`。标签、资产行、文件和 AI 数据都保留，所以**恢复**只需清空它。
- **删除**（单个删除、从回收站删除或清空回收站）：设 `delete_status = DELETED` 和 `delete_time`，帖子的媒体也一样。同一个事务里删除标签链接、评分、备注、AI 数据和媒体的资产行，并把它们拥有的 File 标为 `DELETED`。不需要先移到回收站。帖子和媒体的行本身作为历史保留。
- **文件清理**（`startDailyCleanup`）在 worker 进程启动时运行一次，之后每 24 小时运行一次。它删除 `DELETED` 超过 30 天的 File（先删 S3 对象，再删行）、`PENDING` 超过 2 小时的上传，以及没有任何东西链接的候选标签。失败的文件记日志，下次再试。多个副本可以同时运行：每一步只删除仍然满足条件的行，所以重复运行没有副作用。

### 再次导入

同步程序可能再次发送同一条内容（完整流程见 [ingest.md](ingest.zh-Hans.md)）：

- **正常的帖子**：更新。用户改过的字段保留用户的值。
- **在回收站里的帖子**：先恢复再更新；导入仍然列出的媒体一起恢复。
- **已删除的帖子**：作为历史保留；导入会新建一个帖子，重新下载它的媒体。
- **媒体**规则相同。来源不再列出的媒体会被删除。

所以删除只是暂时移除内容：来源还有的话，下次同步会把它带回来。把帖子移到一个已经有同一来源条目的库里，会被拒绝。

### 删除库

只有空的库才能删除，回收站里的帖子和媒体也算。这样一次点击不会删掉整个档案。

## 访问

- 用户可以创建库和用户组。库可以共享给用户（`LibraryUserAccess`）或用户组（`LibraryGroupAccess`），角色有三种：`VIEWER` 只读，`EDITOR` 还能添加、编辑和移动内容，`ADMIN` 还能管理共享和删除库。
- 每个请求在读取任何东西之前，先确定调用者能看到哪些库，搜索也一样（[search.md](search.zh-Hans.md) "先过滤权限，再排序"）。API token 可以限定在部分库。
- 谁拥有、谁付费的共享资源（比如 AI 供应商的 key）和谁能看库是两回事：见 [ownership_and_teams.md](ownership_and_teams.zh-Hans.md)。

## 后台工作

所有慢的、依赖外部的工作都在 PostgreSQL 里的 reconcile 队列上运行：写入方在写入的同一个事务里报告变化，流水线把衍生状态更新到最新。模型、流水线和代价见 [job_queue.md](job_queue.zh-Hans.md)。

## 客户端

网页端有帖子视图，以及媒体视图：可以把一个帖子的媒体叠成一张卡片（显示第一个媒体和 `+N` 角标），也可以逐个列出；帖子详情带媒体轮播；编辑、标签、评分、备注、回收站、任务页和设置。所有文案都提供 `apps/web/i18n/locales` 下的 12 种语言。Flutter 应用跟随网页端的功能；一端新增的功能，另一端也要加上。

## 为什么这样设计

**不建物理外键。** 级联和外键检查会锁父行，在导入和流水线的并发写入下互相争抢；它们还把删除的工作藏进数据库，请求无法控制它的规模。应用本来就负责租户检查，还要清理 S3 对象，这是数据库级联做不到的，所以关系也由应用负责。代价是完整性依赖代码路径和扫描，而不是数据库。

**PostgreSQL 是唯一的持久存储。** 记录、任务队列、搜索文档和向量都在同一个数据库里，所以入队和建索引能和业务写入共用事务，自托管也只需要一个数据库、一个 Redis 和一个存储桶。Redis 里没有不能重建的东西。

**原件从不修改，不存派生的音视频。** 播放直接读原件，或者在请求时把它打包成 fMP4 分片。没有需要同步或迁移的副本，存储也不会翻倍（[media.md](media.zh-Hans.md) "为什么这样设计"）。

**搜索以媒体为单位，不以帖子为单位。** 结果打开的是具体的图片或视频；帖子的标题、描述和标签已经写进它每个媒体的搜索文档，帖子不需要自己的向量（[search.md](search.zh-Hans.md)）。

**一种文件一张表。** 媒体文件以前都在一张 `Track` 表里，原件、平台的低清版本、生成的封面、字幕、DASH 分轨混在一起。一行是什么要看几列的组合，元数据散在三处，多语言音轨放不进去。它已经被 [media.md](media.zh-Hans.md) 里的资产表取代。

**单镜像和拆分部署。** 单镜像在一个端口后面运行全部进程，没有 CORS，适合自托管。Helm chart 拆开 web、server 和 worker，worker 重启时 API 不受影响，各自也能单独扩容。

## 否决的方案

| 方案                          | 为什么不用                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 带级联的物理外键              | 并发写入下锁争抢；请求内的删除规模不可控；删不了 S3 对象                                                          |
| 消息中间件或基于 Redis 的队列 | 入队不能和业务写入共用事务，自托管还要多运行一个有状态的服务（[job_queue.md](job_queue.zh-Hans.md) "否决的方案"） |
| 所有文件都放进一张 `Track` 表 | 语义靠列的组合推断，元数据重复，放不下多语言音轨                                                                  |
| 帖子和媒体都生成向量          | 重复的向量，帖子本身没有视觉内容；结果必须打开到媒体                                                              |
| 多条记录共用一个 File         | 删除一条记录时要检查文件的所有使用者；引用计数的设计见 [delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)       |
| 直接删除帖子和媒体的行        | 再次导入时分不清删过的和新的，删了什么的历史也丢了                                                                |
