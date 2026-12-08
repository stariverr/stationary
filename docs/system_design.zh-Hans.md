# 系统设计与数据库规范 (简体中文)

> [English](./system_design.md)

本篇文档主要阐述 Stationary 平台的业务模块关系、核心数据库设计原则、双轨制展示机制以及多租户权限隔离方案。

---

## 1. 数据库设计原则

为保证系统在高并发、海量资产导入与同步时的吞吐能力与横向扩展能力，项目在数据库层面遵循以下核心设计规范：

### 1.1 命名规范 (Snake Case)

- 数据库的所有表名、字段名必须**严格使用 `snake_case` (下划线命名法)**。例如：`avatar_file_id`, `create_time`, `sort_order`。
- 注：Better Auth 生成的底层系统表（如 `better_user`, `better_session`）由于依赖库底层映射，保留其默认命名格式，但业务拓展字段及所有新业务表必须遵守 `snake_case`。

### 1.2 无物理外键设计 (No Explicit Foreign Keys)

- **硬性要求**：在 Drizzle ORM 定义中，绝对不允许在列上声明物理外键 `.references()`（除注释说明外）。
- **设计 Rationale**：物理外键在分布式或大规模水平扩容时会造成严重的锁竞争与级联操作负担。
- **关联处理**：所有实体关联关系均为**逻辑关联**。关联的维护和业务完整性由应用层逻辑负责，并通过 Drizzle 的 `relations`（在 `relations.ts` 中通过 `defineRelations`）进行声明，以便在 API 层进行便捷的类型推导与 `with` 关联查询。

---

## 2. 核心数据模型关系

Stationary 的底层数据模型主要分为**内容层**、**资产层**、**用户与隔离层**。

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

### 2.1 内容层关系

- **Author (作者)**：跨平台唯一（通过 `library_id` + `platform` + `eid` 联合唯一）。保存多平台博主的昵称、签名、平台及头像文件引用（`avatar_file_id`）。
- **Post (帖子/文章)**：属于某一个 `Library`（媒体库）。是内容的逻辑载体，记录源站的 `eid`、标题、描述、标签及原始发布时间 (`published_time`)。
- **Media**：属于某个 `Post`，或作为独立媒体（`post_id` 为 null）。包含稳定外部身份 `eid`、排序、标题、描述、媒体类型（IMAGE、VIDEO、LIVE_PHOTO、AUDIO、PDF）和发布时间。还保存从原件探测出的显示尺寸和时长。Media 不保存文件 URL，文件通过 2.2 节的资产表获取。
- **Post 之间的关系**：引用、回复、借用媒体、知乎问答，以及只在其他 Post 里显示的 context Post，见 [content_model.zh-Hans.md](./content_model.zh-Hans.md)。
- **Rating（评分）**：用户自己给 Post 或 Media 打的 1–5 星，主键是 `(user_id, target_type, target_id)`。每个人只看得到自己的评分，见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) 5.4 节。
- **Note（备注）**：有编辑权的成员写在 Post 或 Media 上的纯文本，按 `(target_type, target_id)` 挂到对象上，一个对象可以有多条。能看到对象的人都能看到，文字算作对象的搜索文本。`created_by`、`updated_by` 在用户被删除后置空，备注保留。见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) 5.5 节。

### 2.2 资产与物理存储层（File 与媒体资产表）

媒体的文件按用途分在几张表里，完整定义见 [media_refactor.zh-Hans.md](./media_refactor.zh-Hans.md) 第 3 节。

- **File（物理资产表）**：对应 S3 中的真实文件。以 UUID 唯一标识，记录可选的审计 hash、大小 `size`、`mime_type`、全局唯一的 S3 对象路径 `path` 和存储桶 `bucket`。File 不在多个记录之间共用：每个原件、封面、预览图、字幕或歌词文件、作者头像、媒体库封面和 Draft 上传都有自己的 File。尺寸、时长和编码信息在 `media`、`av_file`、`av_stream` 上，不在 File 上。
- **media_original（原件）**：用户上传或导入抓取的文件，从不修改。导入的原件带 `source_urls`（按顺序尝试的下载地址）、稳定的 `source_key` 和导入声明的类型；下载并探测完成后 `status` 变为 `COMPLETED`。每种媒体类型需要哪些原件（一张图片、一个视频加若干音频文件等）由应用层校验。
- **media_cover（封面）**：每个媒体最多一个，只有 VIDEO、AUDIO、PDF 可以有：用户上传，或从 `source_urls` 下载的平台封面。
- **media_preview（预览图）**：`preview` 流水线生成的 AVIF 预览图，每个 `size`（`SMALL`、`MEDIUM`、`LARGE`）一行。一行记录生成它的文件（`source_file_id`）和 `recipe_version`，保存结果或者最终失败（`last_error`）。
- **av_file / av_stream**：音视频原件的容器信息和流，供播放组装（HLS、DASH）读取。
- **media_caption / media_lyrics**：音视频媒体的字幕（以 WebVTT 提供）和歌词（以 LRC 提供），来自文件（`FILE`）或从原件中提取（`EMBEDDED`）。
- **File 与删除规则**：资产被移除或替换时，这些行被硬删除，它们拥有的 File 在同一事务中标记为 `DELETED`；S3 物理对象由后续 purge 任务清理。

---

## 3. 生命周期与删除策略 (Lifecycle & Deletion Policies)

在无物理外键的数据库架构下，应用层必须显式维护引用完整性并规范删除流程。

### 3.1 回收站与删除是两件事

`Post` 和 `Media` 有三种状态，由两列决定：

| 状态     | `recycle_time` | `delete_status` | 用户看到的               | 资产与文件     |
| -------- | -------------- | --------------- | ------------------------ | -------------- |
| 正常     | `NULL`         | `ACTIVE`        | 出现在列表中             | 保留           |
| 在回收站 | 有值           | `ACTIVE`        | 只出现在回收站，可以恢复 | 全部保留，不动 |
| 已删除   | —              | `DELETED`       | 哪里都看不到，不能恢复   | 释放（见下）   |

- **移入回收站**（`trash`）：只写 `recycle_time`，帖子的媒体一并写上。标签、资产行、File、AI 数据都不动，所以恢复（`restore`）只需把 `recycle_time` 清空。
- **删除**（`delete`，单个删除，或在回收站里删除、清空回收站）：
    - 把 `delete_status` 设为 `DELETED` 并写 `delete_time`，帖子的媒体一并删除。
    - 同一事务里删除标签关联、评分、备注和 AI 数据，删除媒体的资产行（2.2 节），这些资产行拥有的 File 标记为 `DELETED`。
    - 删除不要求先进回收站。
    - `Post` 和 `Media` 行本身不做物理删除，留作历史记录。
- **清理 File**（`startDailyCleanup`）：
    1. worker 运行时内置每日清理，启动时运行一次，之后每 24 小时运行一次，所有部署方式都一样。除了过期文件，它还会删除超过 2 小时仍为 `PENDING` 的上传草稿，以及没有任何帖子、媒体或别名指向的 `CANDIDATE` 标签。它没有 HTTP 触发入口。
    2. 它找出标记为 `DELETED` 超过 30 天的 `File`，先删 S3 对象，再删数据库记录。失败的文件记日志，下次运行时重试。File 不会被其他业务记录复用。
    3. 多副本部署时，每个副本都运行这项清理，不加锁。每一步只删除符合条件的行，已经被别的副本删掉的行不会再被查到，所以重复执行没有副作用。

### 3.2 重新导入

同步程序可能反复推送同一条内容。帖子的身份是 `(library_id, source, eid)`：同一个来源条目在每个库里各自独立，在一个库里最多只有一个未删除的帖子（`post_library_source_eid_active_unique`，只约束 `ACTIVE` 的行）。重新导入一条帖子时：

- **正常的帖子**：更新元数据。用户改过的字段保持用户的值。
- **在回收站里的帖子**：恢复它，然后照常更新。导入时仍然列出的媒体也一并恢复。
- **已删除的帖子**：它只是历史记录。导入会新建一个帖子，重新下载全部媒体。
- **媒体**也是同样的规则：被删除的媒体，或者来源曾经去掉、后来又加回的媒体，只要导入时还列着，就会新建一条媒体。来源不再列出的媒体会被删除。

所以删除只对当前已有的内容生效。如果来源里还有这条内容，下一次同步会把它带回来。

在库之间移动帖子时，如果目标库已经有同一来源条目的帖子，移动会被拒绝。

### 3.3 资源库删除策略

为了防止意外删除，非空的媒体库（Library）不支持直接删除。

- **删除前置检查**：在尝试删除某个资源库 `Library` 之前，系统必须检查该库下是否存在任何 `Post` 或 `Media`，包括回收站中的记录。
- **判定规则**：只要库下仍存留任何内容，系统将拒绝删除请求并提示用户先清空资源库及其回收站。只有在内容完全清空后，才允许删除 `Library` 记录本身。

---

## 4. 双轨制展示机制 (Dual-View System)

在交互层面，平台提供以下两套主要视图：

### 4.1 看板视图 (Board View / Post List)

- 展示是以 `Post` 为主体的流。每个 Card 对应一篇帖子，卡片封面上展示该帖子下 `sort_order` 为 0 的 `Media` 缩略图。
- 能够显示作者信息、帖子标题、发布时间与帖子包含的媒体总数。

### 4.2 资产视图 (All Pins / Media List)

资产视图允许用户越过 Post 维度，直接在图片/视频层面进行铺展。在此视图下支持**两种布局切换**：

| 布局模式               | 业务筛选逻辑 (SQL Filter)                            | 展现效果                                                                                                                                                                       |
| :--------------------- | :--------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **平铺模式 (Flat)**    | 无特殊限制，查询并排列所有 `Media` 记录              | 每一个独立的图片或视频都作为一个单独的 Card 渲染，用户可以高频检索细节资产。                                                                                                   |
| **堆叠模式 (Stacked)** | `or(isNull(Media.post_id), eq(Media.sort_order, 0))` | 将属于同一帖子的多张媒体卡片“折叠”起来。只显示无 Post 的独立媒体，以及每个帖子中的**首个媒体（`sort_order` 为 0）**。卡片上会显示角标（如 `+5`）提示该合辑下还有其他多张图片。 |

---

## 5. 多租户隔离与共享机制 (User Group & Library)

为支持多用户团队协作，系统引入了多级权限控制。所有权（谁持有并承担 AI 供应商等资源的费用）与访问权相互独立，详见 [ownership_and_teams.zh-Hans.md](ownership_and_teams.zh-Hans.md)，其中包括团队的规划方案。

### 5.1 访问资源实体

- **Library (媒体库)**：资产的物理隔离单位。每一个 Post 和 Media（如果关联）在创建时都必须指定所属的 `library_id`。

### 5.2 协作与权限

- 用户拥有独立的 `Library` 实例，亦可建立 `UserGroup` (用户组)。
- 系统支持两个维度的分享授权：
    1. **用户级别分享 (`LibraryUserAccess`)**：将 Library 的查看/编辑权限赋予特定 `User`。
    2. **用户组级别分享 (`LibraryGroupAccess`)**：将 Library 授权给整个 `UserGroup`（组内成员拥有 `LibraryGroupAccess` 定义的相应权限）。
- **权限角色 (AccessRole)**：
    - `VIEWER`：只读权限，可以浏览、搜索和检索资产。
    - `EDITOR`：编辑权限，可以创建/更新 Post、Media 并进行资产移动归档。
    - `ADMIN`：管理权限，除编辑外还可以执行媒体库删除、授权分享管理等高风险操作。

---

## 6. 后台任务队列 (Background Job Queue)

下载、封面、头像、AI 描述、搜索文档和向量这些后台工作，都跑在 PostgreSQL 里的调和队列（`job_queue`）和进程内的 `QueueWorker` 上。不依赖消息中间件；Redis 只用来在进程之间共享 AI provider 的限流。代码在 `apps/server/src/infra/queue`，完整设计、取舍和未做的部分见 [job_queue.zh-Hans.md](./job_queue.zh-Hans.md)。

```mermaid
flowchart TD
    A[API / 采集 / 设置] -->|同一事务内 markChanged| B[(job_queue)]
    P[每小时巡检 / 库扫描] -->|补入缺的工作| B
    W[QueueWorker] -->|claim FOR NO KEY UPDATE SKIP LOCKED| B
    W -->|调和对象| H[流水线 handler]
    H -->|先写结果，再 fence 并结算| B
```

### 6.1 数据模型

- **每个（队列, 对象）一行**：队列是一条流水线（`download`、`avatar`、`cover`、`ai.describe`、`ai.index`、`ai.text`、`ai.image`），向量流水线按空间分队列；每个库还有 `scan:` 队列。重复入队会合并到已有的行；行正在运行时只标记 `dirty`，这次运行结束后再跑一次。
- **流水线做调和，不重放命令**：handler 读对象的当前状态，把产出补到最新。写入方只报告对象的哪个方面变了（`markChanged`），`infra/queue/pipelines.ts` 负责把方面映射到读它的流水线。
- **结果记在结果行上**：失败和失败时的输入哈希写在产出旁边（如 `track.last_error`、`asset_embedding.last_error` 和 `error_input_hash`）。运行结束后队列行就删除。

### 6.2 执行与安全

1. **认领**：按优先级（变化先于回填）认领到期的行，用 `FOR NO KEY UPDATE SKIP LOCKED` 加租约，跳过用户暂停的库。worker 每秒轮询一次；过期租约由认领本身回收，没有单独的 sweeper。
2. **租约与 fencing**：租约 60 秒，每 20 秒续一次。先写结果，再 fence 队列行，丢了租约的 worker 提交不了。所有写入方都先锁结果行、后锁队列行。
3. **重试**：失败后带抖动指数退避（5 秒 × 4ⁿ，最多 300 秒），默认最多 5 次，之后把失败记到结果行上。被限流的运行只推迟，不计次数。provider 拒绝的输入在变化之前不再重试。
4. **至少一次**：崩溃后同一次运行可能重复，所以 handler 必须幂等。
5. **巡检与扫描**：启动时和之后每小时，给每个库的每条流水线入队一次 scan，按页扫描媒体，把缺的或过期的补进队列。

### 6.3 预览图生成

媒体的预览图由 `preview` 流水线生成，细节见 [media_refactor.zh-Hans.md](./media_refactor.zh-Hans.md) 第 5 节：

- **来源**：VIDEO 有封面用封面，否则截一帧；AUDIO 有封面用封面，否则不生成；PDF 有封面用封面，否则取第一页；IMAGE、LIVE_PHOTO 用图片原件。
- **已是最新的不重新生成**：`media_preview` 行的 `source_file_id` 是媒体当前的预览图来源、`recipe_version` 是当前配方时，这一行就是最新的。封面或原件变化时删除这个媒体的预览图并排入流水线；提高配方版本会让所有行过期。
- **失败**：在当前来源和配方上的失败记在 `last_error`。媒体库扫描跳过它；变化或显式重新排队时会重试。
- **整库重新生成**：`POST /api/internal/library/:id/preview-jobs` 把媒体库排入流水线；带 `force` 时先删掉这个库的所有预览图，全部重新生成。
