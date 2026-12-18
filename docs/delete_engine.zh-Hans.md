# 统一删除引擎与文件引用计数设计

本文定义 Stationary 在无物理外键的 PostgreSQL 架构下的统一删除引擎、生命周期状态机、事务与后台清理边界、分块清理机制、`file_usage` 文件引用计数模型，以及与现有 `infra/queue` 队列的集成方案。

---

## 1. 背景与要解决的问题

Stationary 数据库不声明物理外键（见 [architecture.zh-Hans.md](./architecture.zh-Hans.md) "数据库规则"），实体间的关联与级联清理完全由应用层保证。现有删除逻辑分散在各个模块中：

- **媒体库删除**（`features/library/delete-library.ts`）：在单个 HTTP 请求事务中直接删除标签、授权、向量与元数据等关联表，缺乏集中式依赖元数据，新增表时容易遗漏清理（如曾遗漏 `draft_file`、`external_api_token`、`asset_search_document`、`asset_ai_metadata`）。
- **帖子与媒体永久删除**（`features/post/lifecycle.ts`、`features/media/lifecycle.ts`）：在请求内同步循环多个分块事务，若回收站积压大量条目，单次清空请求会长时间阻塞甚至超时。
- **标签清理与合并**（`features/tag/tag-service.ts`）：`mergeTags` 与 `deleteTag` 在单事务内全量加载或更新 `post_tag`、`media_tag` 并一次性传递 ID 数组，大标签下易遇到 `inArray` 绑定参数上限（65,535）与长行锁。
- **预览图整库清空**（`features/media/preview.ts`）：`clearLibraryPreviews` 在单条 SQL 内删除全库 `media_preview` 并一次性调用 `softDeleteFiles`，大库下存在语句超时与参数上限风险。
- **向量空间与 AI 资源清理**（`features/ai/embedding-spaces.ts`、`api/ai.ts`）：`dropSpace` 与 `dropSpacesOfModels` 在用户请求事务中用单条 `DELETE` 清理整个空间的 `asset_embedding`，数据量大时会逼近数据库 `statement_timeout`。
- **物理文件 1:1 绑定**：当前 `File` 与业务行一一对应（例如移动作者需要拷贝头像文件），无法支持跨实体共享同一物理对象或安全去重。

统一删除引擎的目标是：**所有删除入口收口到一套声明式引擎，小步在事务内隔离可见性并投递任务，大规模清理、引用解除与物理文件回收由后台队列幂等、分块完成。**

---

## 2. 实体依赖图与元数据声明

### 2.1 集中式依赖注册表

所有支持删除或级联清理的实体，均在唯一元数据文件 `apps/server/src/infra/delete/registry.ts` 中声明，禁止在业务代码中散落手写级联 `DELETE`。

**现状**：`registry.ts` 已经登记了 schema 里的每张表，以及每张表每个 `*_id` 列对删除意味着什么，取值有七种：

- `cascade`：它指向的行删除时，这一行跟着删。多态引用（`rating`、`note` 的 `target_id`，AI 衍生表的 `entity_id`）列出可能的几张父表。
- `follows`：所有者某一列的冗余副本，例如帖子拥有的行上的 `library_id`。所有者移库时一起改，不单独决定删除。
- `nullify`：它指向的行删除时置空，这一行保留，例如 `post.author_id`、`tag.canonical_tag_id`。
- `owns_file`：这一行独占的文件，行删除或不再使用时软删。
- `reads_file`：别的行拥有、这一行只读不释放的文件，例如复制来源 `copy_file_id`、预览的 `source_file_id`。
- `describes_file`：以文件为键、描述别的行所拥有文件的事实（`av_file`），随那个文件的所有者删除。
- `external`：不是本库的行，例如外部账号 ID、内置列表的键、队列的对象键。

注册表目前只声明关系。真正的删除仍由各表所属的生命周期完成（帖子、媒体、库、作者、标签）；下面的 `guard`、`immediate`、`steps` 随删除引擎一起实现。

每个注册节点描述以下属性：

- **`entity`**：实体标识（如 `library`、`post`、`media`、`author`、`tag`、`embedding_space`、`ai_provider`、`ai_model`）。
- **`table` & `ownerColumn`**：对应的 Drizzle 表定义与归属父实体的关联列（例如 `library_id`、`post_id`、`media_id`、`author_id`、`provider_id`）。
- **`guard`**：进入删除流程前必须在事务内通过的加锁前置校验（例如 `library` 必须先加 `FOR UPDATE` 确认无活跃 `post`/`media`；`post` 和独立 `media` 必须满足永久删除前置条件）。
- **`immediate`**：同步短事务内必须完成的控制面与隔离操作（见第 4 节）。
- **`steps`**：由 Worker 幂等、分块推进的清理步骤列表，按依赖顺序（先子后父、先关联后主表）排列，每步声明清理动作（`soft_delete`、`hard_delete`、`nullify`、`release_file_usage`、`reconcile_hook`）与单批上限 `batchSize`。

### 2.2 全库实体依赖拓扑

```mermaid
flowchart TD
    User["User / Account"] --> Library
    User --> AiProvider["AiProvider"]
    User --> UserGroup["UserGroup / UserGroupMember"]
    User --> ExternalApiToken["ExternalApiToken (account-wide or library-scoped)"]

    AiProvider --> AiModel["AiModel"]
    AiModel --> LibraryEmbeddingSpace["LibraryEmbeddingSpace"]

    Library --> LibraryAccess["LibraryUserAccess / LibraryGroupAccess"]
    Library --> DraftFile["DraftFile"]
    Library --> Tag
    Library --> Author
    Library --> Post
    Library --> LibraryEmbeddingSpace
    LibraryEmbeddingSpace --> AssetEmbedding["AssetEmbedding"]

    Author -. "weak ref (nullify post.author_id)" .-> Post
    Author --> FileUsage["file_usage (avatar / thumb)"]

    Tag --> PostTag["PostTag"]
    Tag --> MediaTag["MediaTag"]
    Tag -. "alias canonical_tag_id" .-> Tag

    Post --> PostTag
    Post --> Rating
    Post --> Note
    Post --> Media
    Post --> InlineImage["InlineImage"]
    InlineImage --> InlineImagePreview["InlineImagePreview"]
    Post --> PostCover["PostCover"]
    PostCover --> PostCoverPreview["PostCoverPreview"]

    Media --> MediaTag
    Media --> Rating
    Media --> Note
    Media --> MediaOriginal["MediaOriginal"]
    Media --> MediaCover["MediaCover"]
    Media --> MediaPreview["MediaPreview"]
    Media --> MediaCaption["MediaCaption"]
    Media --> MediaLyrics["MediaLyrics"]
    Media --> AiDerived["AssetSearchDocument / AssetAiMetadata / AssetEmbedding"]

    MediaOriginal --> AvFile["AvFile"]
    AvFile --> AvStream["AvStream"]
    AvStream --> EmbeddedCaption["MediaCaption (EMBEDDED)"]
    MediaOriginal --> EmbeddedLyrics["MediaLyrics (EMBEDDED)"]

    MediaOriginal --> FileUsage
    MediaCover --> FileUsage
    MediaPreview --> FileUsage
    MediaCaption --> FileUsage
    MediaLyrics --> FileUsage
    InlineImage --> FileUsage
    InlineImagePreview --> FileUsage
    PostCover --> FileUsage
    PostCoverPreview --> FileUsage
    DraftFile --> FileUsage
    Library --> FileUsage

    FileUsage --> File["File (S3 Object)"]
```

各根实体的依赖清理策略汇总如下：

| 根实体                          | 前置保护（事务内）                                                                                                                                           | 同步立即处理（事务内）                                                                                                                                                      | 异步清理策略（Worker 分块）                                                                                                                                                                                                                                                                                                                                  |
| :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`library`**                   | 对 `library` 行加 `FOR UPDATE` 排他锁（与写入方的 `library` 行 `FOR SHARE` 互斥），再以普通查询检查无 `ACTIVE` / `DELETING` 的 `post` 与 `media`（含回收站） | 置 `library.delete_status = 'DELETING'`、`jobs_paused = false`；删除 `library_user_access`、`library_group_access`、`external_api_token`（`library_id` 匹配）；入队删除任务 | 分块硬删 `asset_embedding`、`asset_search_document`、`asset_ai_metadata`、`library_embedding_space`、`post_tag`/`media_tag`、`tag`、`draft_file`（仅 `DRAFT` 状态释放文件）；软删 `author` 并释放头像文件；释放 `library.cover_file_id` 的 `file_usage`；清理队列残留                                                                                        |
| **`post`**                      | 锁 `post` 行；校验 `delete_status = 'ACTIVE'` 且符合删除入口（回收站永久删除）                                                                               | 置 `post.delete_status = 'DELETING'`；入队删除任务                                                                                                                          | 分块将子 `media` 标为 `DELETING` 并触发其子清理；分块硬删 `post_tag`，以及 `target_type = 'POST'` 的 `rating` 和 `note`；分块硬删 `inline_image_preview`，再硬删 `inline_image`；硬删 `post_cover_preview`，再硬删 `post_cover`；同时解除对应 `file_usage`；清理 `entity_type = 'POST'` 的 AI 衍生表；全部子 `media` 达到 `DELETED` 后置 `post` 为 `DELETED` |
| **`media`**                     | 独立删除时校验 `delete_status = 'ACTIVE'`、`recycle_time IS NOT NULL`、`post_id IS NULL`                                                                     | 置 `media.delete_status = 'DELETING'`；入队删除任务                                                                                                                         | 分块硬删 `media_tag`、`target_type = 'MEDIA'` 的 `rating` 和 `note`、`asset_embedding`、`asset_search_document`、`asset_ai_metadata`、`media_caption`、`media_lyrics`、`av_stream`、`av_file`、`media_original`、`media_cover`、`media_preview`，同时解除对应 `file_usage`；完成后置 `media` 为 `DELETED`                                                    |
| **`author`**                    | 锁 `author` 行；校验 `delete_status = 'ACTIVE'`                                                                                                              | 置 `author.delete_status = 'DELETING'`；入队删除任务                                                                                                                        | 分块置空 `post.author_id = NULL`（保留 `author_name` 与 `author_external_id` 快照）；解除 `avatar_file_id`、`avatar_thumb_file_id` 的 `file_usage`；置 `author` 为 `DELETED`                                                                                                                                                                                 |
| **`library_embedding_space`**   | 锁对应 `library_embedding_space` 行                                                                                                                          | 置空间为 `DELETING`（从搜索与写入集合中剔除）；删除该空间在 `job_queue` 的排队与扫描行；入队空间清理任务                                                                    | 分块硬删对应 `(library_id, embedding_space_id, embedding_role)` 的 `asset_embedding`，全部清空后硬删空间行                                                                                                                                                                                                                                                   |
| **`tag`（删除与合并）**         | 锁源/目标 `tag` 行，校验同库与别名合法性                                                                                                                     | 删除：`status` 停用并禁止新绑定，记录关联变更并入队；合并：目标标签就绪，入队合并任务                                                                                       | 分块迁移/去重 `post_tag` 与 `media_tag`、更新子别名 `canonical_tag_id`、分批通知受影响媒体 `Aspect.MEDIA_META`、最后硬删源 `tag`                                                                                                                                                                                                                             |
| **`media_preview`（整库重绘）** | 锁 `library` 行                                                                                                                                              | 记录重绘代次或入队清理任务                                                                                                                                                  | 分批硬删该库 `media_preview` 并解除 `file_usage`，清理完成后再触发 `scan:preview`                                                                                                                                                                                                                                                                            |

**`inline_image` 与 `inline_image_preview` 的删除策略**（规则见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) "3.6 富文本正文与正文插图"）：

- 两张表都硬删，不走状态机，行没有 `delete_status`。删 `inline_image` 行时先删它的 `inline_image_preview` 行，原图和预览的文件在同一事务里软删，交给后台清理 S3。
- **随正文删除**：写入正文（导入或用户编辑）时，正文不再引用的行在写正文的同一个事务里删除。删除范围只是一条帖子的插图，边界明确，不进队列。
- **随帖子删除**：帖子进回收站时两张表都不动；帖子永久删除时，它的全部 `inline_image` 行和预览行随帖子分块删除（上表 `post` 一行）。
- **帖子图片的统一入口**：帖子自己拥有的图片表（`inline_image`、`post_cover`）只在 `features/post/post-images.ts` 的 `POST_IMAGES` 里列一次，每张表的删除、移库、复制和孤儿清理都由 `postImageKinds` 生成，帖子的各个生命周期遍历这份列表，不点表名。删除引擎接入前，`deletePostsTx` 在永久删除帖子的事务里经由它删这些行、软删文件，帖子和移库、清理孤儿 context 走的是同一个函数。
- **移库与复制**：帖子移到别的库时，行的 `library_id` 随帖子改，队列里的下载和预览行用 `relocate` 一起迁过去。共享的 context 帖子被复制时，行跟着复制，带上 `copy_file_id`，由下载流水线在 S3 内复制成副本自己的文件；预览不复制，从副本的原图重新渲染。两边各有各的文件，删掉一边不影响另一边。
- **每日清理**：`features/post/sweep-orphan-images.ts` 每天找出帖子已经不在或已永久删除的行、以及插图行已经不在的预览行，按批删除，文件照样软删。正常的生命周期不会留下这样的行；它清理的是漏掉的路径留下的，例如在永久删除处理插图之前就删掉的帖子的插图。没有任何行引用的 `ACTIVE` 文件要等 `file_usage`（"6. `file_usage` 映射表设计与文件生命周期"）才能一次查出，在那之前不做全库文件扫描。

**`post_cover` 与 `post_cover_preview` 的删除策略**（规则见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) "3.7 Post 封面"）：

- 两张表都硬删，不走状态机，行没有 `delete_status`。删 `post_cover` 行时先删它的 `post_cover_preview` 行，原图和预览的文件在同一事务里软删，交给后台清理 S3。谁删：导入（换封面、去掉封面）和帖子的永久删除，没有别的入口，用户暂时不能单独删封面。
- **随导入删除**：导入送来不同的 `external_id`（换一张）或 `null`（去掉）时，旧行在写入导入的同一个事务里删除；换封面是删旧行、插新行，不在原行上改，在途的下载发现原来那一行已经不在，就不会把旧图写回来。一条帖子最多一张封面，删除范围有上界，不进队列。残缺导入不删封面。
- **随帖子删除**：帖子进回收站时两张表都不动，恢复后封面照常显示；帖子永久删除时，它的 `post_cover` 行和预览行随帖子删除（上表 `post` 一行）。每条帖子最多四行（原图一行、预览三行），量有上界。
- **统一入口、移库、复制和每日清理**：和正文插图相同，都经过 `POST_IMAGES`（见上）。
- **和正文插图分开**：封面的 `eid` 和某张插图相同也是两行，正文不再引用那张插图时只删插图的行，封面不受影响。

### 2.3 防漏守卫（契约测试）

测试套件通过反射遍历 `apps/server/src/db/schema/index.ts` 中所有业务表，扫描包含外键语义的关联列（如 `library_id`、`owner_id`、`user_id`、`post_id`、`media_id`、`author_id`、`tag_id`、`file_id`、`provider_id`、`model_id`、`group_id`）。任何关联列若未在 `registry.ts` 中显式注册清理策略（级联删除、软删、置空或明确标为保留），测试直接失败，从源头上防止新表上线后遗漏删除逻辑。

测试在 `apps/server/tests/delete-registry.test.ts`，属于单元测试，不连数据库：

- schema 里的每张表都登记且只登记一次；
- 每张表名字以 `_id` 结尾的列都有关系，注册表里也没有不存在的列；
- 关系指向的父表和所有者都已登记；
- 随帖子级联删除、又自己拥有文件的表，必须正好是 `POST_IMAGES` 里的表，而随这些表级联删除的只有各自的预览表。新加一张帖子拥有的图片表却没放进 `POST_IMAGES`，生命周期就碰不到它，这一条会失败。

---

## 3. 生命周期状态机：`active → deleting → deleted → purged`

### 3.1 回收站与删除状态的边界

回收站是可逆的业务归档态，而删除引擎管理的是不可逆的资源销毁流程。两者保持正交分离：

| 业务阶段       | `recycle_time` | `delete_status`        | 用户可见性                         | 关联资产与 `file_usage`                                                          |
| :------------- | :------------- | :--------------------- | :--------------------------------- | :------------------------------------------------------------------------------- |
| **正常**       | `NULL`         | `ACTIVE`               | 正常出现在列表、搜索与后台流水线   | 完整保留                                                                         |
| **回收站**     | 非空           | `ACTIVE`               | 仅出现在回收站，可随时 `restore`   | 完整保留；后台流水线跳过或等待恢复                                               |
| **正在删除**   | —              | `DELETING`             | **立即不可见**，不可恢复、不可编辑 | Worker 分块清理子行与 `file_usage` 中                                            |
| **已逻辑删除** | —              | `DELETED`              | 不可见，不可恢复                   | 衍生行与 `file_usage` 已清空；`File` 进入 30 天保留期；主行作为历史/去重记录保留 |
| **已物理清除** | —              | `PURGED`（或物理移除） | 完全抹除                           | 核心主行物理删除（或脱敏归档）；`File` 与 S3 对象均已删除                        |

### 3.2 四态定义与转换规则

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: 创建实体
    ACTIVE --> DELETING: 删除请求事务提交（不可逆）
    DELETING --> DELETING: Worker 分块推进 / 失败退避重试 / 巡检续跑
    DELETING --> DELETED: 所有子依赖与 file_usage 清零
    DELETED --> PURGED: 超过历史保留期，物理清除主行
    PURGED --> [*]
```

各状态的精确含义与不变量：

1. **`ACTIVE`**：
    - 实体正常生效。所有业务查询、权限校验、AI 覆盖率统计、全文与向量检索、后台流水线写入均必须过滤 `delete_status = 'ACTIVE'`（部分业务表若支持回收站需同时过滤 `recycle_time IS NULL`）。
    - 唯一索引仅覆盖 `ACTIVE` 行（例如 `post_library_source_eid_active_unique` 仅约束 `WHERE delete_status = 'ACTIVE'`），使得已删除记录不妨碍后续重新导入同名外部条目。
2. **`DELETING`**：
    - **进入方式**：仅允许在持有行锁的事务中从 `ACTIVE` 原子切换至 `DELETING` 并写入 `delete_time`。
    - **对外等价于已删除**：所有读接口、鉴权接口、队列认领与流水线写入在校验 `delete_status = 'ACTIVE'` 时均自动屏蔽 `DELETING` 实体，防止并发请求向正在销毁的库/帖/媒体继续写入新记录。
    - **只进不退**：禁止从 `DELETING` 恢复回 `ACTIVE`。若清理中途进程崩溃或某步失败，行保持在 `DELETING`，由队列重试或巡检重入队继续完成剩余清理。
3. **`DELETED`**：
    - **完成条件**：所有强依赖子表、弱引用置空、`file_usage` 解除、`job_queue` 关联任务均已清空。
    - **保留目的**：`post`、`media`、`author`、`library` 主行在 `DELETED` 状态保留一段保留期，用于支持同步对账、操作审计与排障。
4. **`PURGED`**：
    - 超过历史保留期（与物理 `File` 宽限期协同或独立配置）后，由定期清理任务将不再需要审计保留的 `DELETED` 根记录及其残余审计占位物理清除（或先流转至 `PURGED` 再批删）。对于物理文件 `File`，`FileStatus.DELETED` 满保留期后经 `PURGING` 删 S3 对象并物理删除 `file` 行，等价于进入 `PURGED`。

---

## 4. 事务边界：事务内 vs 后台 Worker

删除引擎严格遵循“**不在事务内调用 S3/HTTP/MQ；不在单事务内执行无界大删除**”的原则，将单次删除拆为两阶段：

### 4.1 同步请求事务内（毫秒级短事务）

HTTP 请求或业务调用触发删除时，同步事务只完成最小闭环：

1. **权限与前置校验**：对根实体加排他行锁（`FOR UPDATE`），与所有会新增或移入活跃子实体的写入事务所持有的根实体共享锁（`FOR SHARE`）互斥（全局遵循 `Library → Post → Media` 加锁顺序），随后在持有锁的状态下校验操作者权限及业务前置条件（如删库时 `hasLibraryContent` 普通查询确认无活跃 `post` 与 `media`，防止并发写入绕过空库校验）。
2. **状态切换为 `DELETING`**：原子更新根实体 `delete_status = 'DELETING'`、`delete_time = now()`、`update_time = now()`。
3. **立即生效的安全与可见性切断**：
    - 删库时立即删除或吊销 `library_id` 作用域的 `external_api_token`、`library_user_access`、`library_group_access`，清除 `library.jobs_paused`。
    - 删空间时立即将 `library_embedding_space` 标为 `DELETING`（搜索仅读 `ACTIVE`）并删除该空间对应的 `job_queue` 队列行。
    - 若删除对象是单个或极少数边界明确的小记录（如单条 `DraftFile`），可直接在事务内完成。
4. **写入删除任务（Transactional Outbox）**：在同一事务内向 `job_queue` 插入删除任务行。事务提交后，即使 API 进程立刻重启，删除任务也不会丢失；事务回滚则什么都不发生。

### 4.2 后台 Worker 异步阶段

Worker 认领删除任务后，按依赖注册表逐项执行以下工作：

1. **大表分块级联清理**：`asset_embedding`、`asset_search_document`、`asset_ai_metadata`、`post_tag`、`media_tag`、`media_original`/`av_file`/`av_stream`/`media_caption`/`media_lyrics`/`media_cover`/`media_preview`、`inline_image`/`inline_image_preview`、`post_cover`/`post_cover_preview`、`tag`、`author`、`draft_file`。
2. **弱引用分块置空**：例如删除 `author` 时分块将 `post.author_id` 置空。
3. **文件引用解除**：分块删除 `file_usage` 记录，并对不再有任何存活 `file_usage` 的 `file` 原子标为 `FileStatus.DELETED`。
4. **状态收口**：所有依赖步骤均返回影响行数为 0 后，在同一事务内将根实体从 `DELETING` 更新为 `DELETED`，并通过 `fence` 结束队列行。
5. **独立周期清理（S3 与物理表 Purge）**：每日/周期巡检任务将超过 30 天保留期的 `FileStatus.DELETED`（以及卡在 `PENDING`/`UPLOADED` 超 24 小时的孤儿文件）标为 `PURGING`，在事务外并发删除 S3 对象（对 `NotFound`/`NoSuchKey` 幂等容错），最后按条件删除 `file` 行。

---

## 5. 分块处理与流控策略

### 5.1 统一分块模板

引擎禁止任何无 `LIMIT` 的批量 `DELETE` 或 `UPDATE`。所有表清理统一使用主键有界批处理（默认每批 `BATCH_SIZE = 500`～`1000`）：

```sql
WITH target_batch AS (
    SELECT id
    FROM asset_embedding
    WHERE library_id = $1
    ORDER BY id
    LIMIT 1000
)
DELETE FROM asset_embedding t
USING target_batch b
WHERE t.id = b.id;
```

对弱引用置空同样采用主键有界批处理：

```sql
WITH target_batch AS (
    SELECT id
    FROM post
    WHERE author_id = $1
    ORDER BY id
    LIMIT 1000
)
UPDATE post p
SET author_id = NULL, update_time = now()
FROM target_batch b
WHERE p.id = b.id;
```

按固定大小分块的原因：

- **事务可控**：每批为独立短事务，不会触及 `statement_timeout`（120s）与 `lock_timeout`（30s），也不会长时间阻塞 `autovacuum` 和日常读写。
- **参数上限安全**：单批最多 500～1000 个 ID，绝不会触发 PostgreSQL 65,535 绑定参数上限。
- **锁顺序确定**：`ORDER BY id` 保证多事务并发时按主键升序拿锁，降低死锁概率。

### 5.2 级联链条的有序推进

多层嵌套关系（如 `media_original → av_file → av_stream → media_caption`）严格按**“由外向内 / 先子后父”**或**“单批先删子再删父”**推进：

- 每次先按 `media_id` 取一批 `media_original.id`（如 `LIMIT 500`），在同一个小事务内依次清理这批 `original` 关联的 `media_lyrics`、`av_file`/`av_stream`、`media_caption`，再删除这批 `media_original` 并释放关联 `file_usage`。
- 这样即使在中途崩溃，下一批重启时依然能沿着尚未删除的父行找到全部残留子行，不会出现父行已删、子行变成无主孤儿的情况。

### 5.3 批间让出与时间预算

为避免删库或删百万级向量时长期占满 Worker 槽位与数据库连接池：

- 单次 `reconcile` 设时间预算（如 15 秒）或最大批数上限（如 20 批）。
- 每批事务提交后短暂让出事件循环（必要时可按数据库负载休眠 50～200ms），并检查 `ctx.signal.aborted`。
- 达到单轮批数/时间预算但仍有剩余数据时，主动放回队列立刻或短延迟续跑（不计失败次数），既保持租约健康，又让高优先级用户操作可随时插队。

---

## 6. `file_usage` 映射表设计与文件生命周期

### 6.1 引入 `file_usage` 替代 1:1 独占绑定

**决策：引入独立的 `file_usage` 映射表，废除“`File` 与业务行一一对应”的隐式约定，也不在 `file` 表上增加 `ref_count` 整型列。**

采用映射表而非 `ref_count` 整型列的原因：

- **天然幂等**：重复执行同一业务的插入或删除不会产生“多加 1”或“多减 1”的计数漂移。
- **可审计与可对账**：每条引用都知道自己属于哪张表、哪一行、哪个字段用途，巡检可以精确排查孤儿文件或悬空引用。
- **支持安全共享**：未来跨库复制 Post/Media 或内容去重时，多个业务行可以直接绑定同一条 `file` 记录，无需物理拷贝 S3 对象；删除其中一个副本时只移除它的 `file_usage`，另一副本的文件不受影响。

### 6.2 表结构定义

遵循 `snake_case` 与无物理外键规范：

```sql
CREATE TABLE file_usage (
    id          uuid PRIMARY KEY,
    file_id     uuid NOT NULL,
    entity_type text NOT NULL, -- 'media_original' | 'media_cover' | 'media_preview' | 'media_caption' | 'media_lyrics' | 'inline_image' | 'inline_image_preview' | 'post_cover' | 'post_cover_preview' | 'author' | 'library' | 'draft_file'
    entity_id   uuid NOT NULL,
    usage_role  text NOT NULL, -- 'file' | 'source_file' | 'vtt_file' | 'lrc_file' | 'avatar' | 'avatar_thumb' | 'cover'
    create_time timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX file_usage_entity_role_unique
    ON file_usage (entity_type, entity_id, usage_role);

CREATE INDEX file_usage_file_idx
    ON file_usage (file_id);
```

使用 `(entity_type, entity_id, usage_role)` 作为联合唯一键：同一实体如果持有多个文件字段（如 `media_caption` 的 `source_file_id` 与 `vtt_file_id`，`author` 的 `avatar_file_id` 与 `avatar_thumb_file_id`），通过 `usage_role` 精确区分每条引用。

### 6.3 引用绑定、替换与释放流程

所有与 `File` 状态和 `file_usage` 相关的操作，遵循统一的加锁顺序：**先业务表与 `file_usage`，后按 `file.id` 升序锁 `file` 行**。

1. **创建与激活绑定（事务内）**：
    - 上传阶段保持不变：`PENDING` → 上传 S3 → `UPLOADED`。
    - 业务事务激活文件时：`activateFile` 将 `file.status` 从 `UPLOADED` 转为 `ACTIVE`（若复用已有 `ACTIVE` 文件，则 `SELECT id FROM file WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE` 锁定，防止并发释放误杀）。
    - 同时写入 `file_usage`：`INSERT INTO file_usage (...) ON CONFLICT (entity_type, entity_id, usage_role) DO UPDATE SET file_id = EXCLUDED.file_id`。
    - 若替换了原有的 `old_file_id`，将 `old_file_id` 纳入本事务待检查释放列表。
2. **草稿交接（`DraftFile` → `Media*`）**：
    - 确认草稿时写入 `(entity_type='draft_file', entity_id=draft.id, usage_role='file')`。
    - 消费草稿（`consumeDraftFile`）在同一事务内删除 `draft_file` 的 `file_usage` 并写入目标资产（如 `media_original`）的 `file_usage`。因两者同处一事务，中间不存在引用为 0 的窗口；即使该媒体随后移库导致 `draft_file.library_id` 与当前所在库不一致，删除原库时仅针对仍为 `DRAFT` 状态的草稿释放 `file_usage`，绝不会影响已移库的活跃文件。
3. **释放与归零软删（`releaseFileUsage`）**：
    - 删除实体或清除某项用法时，在事务内删除对应的 `file_usage` 行，收集受影响的去重 `file_id` 集合 `affectedFileIds`。
    - 按 `file.id` 升序锁定 `file` 行：
        ```sql
        SELECT id FROM file
        WHERE id = ANY($1::uuid[]) AND status = 'ACTIVE'
        ORDER BY id
        FOR UPDATE;
        ```
    - 在同一个事务中仅对确实无任何存活引用的文件执行软删：
        ```sql
        UPDATE file f
        SET status = 'DELETED', delete_time = now()
        WHERE f.id = ANY($1::uuid[])
          AND f.status = 'ACTIVE'
          AND NOT EXISTS (
              SELECT 1 FROM file_usage u WHERE u.file_id = f.id
          );
        ```
4. **物理清理最后一道防线**：
    - `purgeExpiredFiles` 在将到期 `DELETED` 文件转为 `PURGING` 前，再次校验 `NOT EXISTS (SELECT 1 FROM file_usage WHERE file_id = file.id)`，防止任何异常绕过导致误删仍有引用的 S3 对象。
    - 巡检定期扫描：存在 `file_usage` 但源业务行已不存在/已 `DELETED` 的悬空引用，以及超过宽限期仍为 `ACTIVE` 却没有任何 `file_usage` 的孤儿文件，自动修复并纳入回收。

---

## 7. 接入现有队列（`infra/queue`）

删除引擎直接复用 `apps/server/src/infra/queue` 的 PostgreSQL 队列（`job_queue`）与 `QueueWorker`，不引入第二套队列系统或外部 MQ。

### 7.1 新增流水线声明

在 `apps/server/src/infra/queue/pipelines.ts` 的 `PIPELINES` 中新增删除流水线（以根实体类型或统一 `delete` 流水线声明）：

- 队列命名：`delete:<entityType>`（如 `delete:library`、`delete:post`、`delete:media`、`delete:author`、`delete:space`、`delete:tag_merge`、`delete:library_previews`），`subject_id` 为对应根实体 ID（标签合并等复合任务使用确定性组合键，如 `${targetId}:${sourceId}` 或专用任务 ID）。
- **`job_queue.library_id` 处理**：库内实体的删除任务填所属 `library_id`；若未来新增跨库账户级资源（如 `user` 或跨库 `ai_provider`）且不归属单一媒体库，将 `job_queue.library_id` 放宽为可空，或在按库分派时为每个受影响库生成一条队列行。
- **`KNOWN_QUEUE_PATTERNS` 兼容**：按现有模式自动纳入已知队列匹配列表，保证滚动发布期间旧版本 Worker 不会误认领新删除流水线。

### 7.2 认领隔离、优先级与暂停库豁免

1. **豁免 `jobs_paused`**：
    - 当前 `store.ts` 的 `claimable` 过滤了 `library_id NOT IN (SELECT id FROM library WHERE jobs_paused)`。
    - 删除流水线（`delete:*`）**必须豁免 `jobs_paused` 检查**：用户暂停了某个库的 AI/预览图生成后，仍需能够正常清空该库回收站、更换/删除向量空间或删除该媒体库。
2. **并发上限（`concurrency`）**：
    - 参照 `download`（4）和 `preview`（2），为删除流水线设置独立的进程内并发上限（如 `concurrency: 2`），防止大批量清理占满全部 8 个 Worker 槽位，保证正常的导入、预览与搜索照常运转。
3. **优先级定位（`Priority`）**：
    - 在 `infra/queue/policy.ts` 中为删除任务设置独立优先级（低于交互式写入 `Priority.CHANGE`，高于全库回填 `Priority.BACKFILL`），使常规编辑/导入优先响应，同时删除任务不会被漫长的全库 AI 回填饿死。

### 7.3 与衍生流水线的并发交互与 Fence

1. **状态屏障**：`download`、`avatar`、`preview`、`ai.describe`、`ai.index`、`ai.text`、`ai.image` 在读取输入与写回结果前均检查实体是否仍为 `ACTIVE`（且未入回收站）。一旦根实体进入 `DELETING`，在途的衍生任务在写入事务内会发现目标已非 `ACTIVE`，直接放弃写回并以 `done` 退出。
2. **多轮分块续跑语义**：
    - 现有 `ReconcileResult` 仅包含 `done`、`rejected`、`retry`、`deferred`。删除任务在单轮时间/批数预算内清完一批但尚未全部清完时，不应记为失败（`retry` 会消耗 `attempts` 并触发指数退避），而应引入明确的续跑语义（如 `{ kind: "continue", delayMs?: number }`）：释放租约并将 `available_at` 置为立即可用（或短延迟），同时清零 `interruptions`、不增加 `attempts`。
    - 只有遇到真实的数据库/系统异常时才走 `retry` 指数退避。
3. **加锁顺序与队列尾行清理**：
    - 保持全系统统一的加锁顺序：**先业务表与 `file_usage` 行，最后 `fence` 队列行**。
    - 删除任务自身这一行的销毁由 `QueueWorker` 在 `reconcile` 返回 `done` 后调用 `finish(lease)` 完成。
    - 若需要清理同一库下已处于 `DELETING` 的其余残余衍生队列行（例如 `delete:library` 收尾阶段），在确认所有业务子行已清空后，于单独步骤按 `queueLockOrder` 顺序分批删除 `job_queue` 中属于该 `library_id` 且非当前删除任务本身的残余行。

### 7.4 巡检兜底（`patrol`）

复用 `QueueWorker.patrol()` 的周期钩子，由删除流水线的 `patrol` 承担全链路兜底：

1. **卡死 `DELETING` 扫描**：查找 `delete_status = 'DELETING'` 超过宽限阈值（如 10 分钟）且在 `job_queue` 中无对应活跃删除任务行的实体，重新入队，防止极端崩溃或异常导致的半删除状态永久滞留。
2. **孤儿队列行扫描**：清理属于已 `DELETED` 媒体库且残留的衍生流水线队列行。
3. **文件与标签定期清理协同**：继续执行 `purgeExpiredFiles`（含 `file_usage` 归零二次校验）与 `sweepOrphanTags`，并补充 `file_usage` 悬空引用与无引用 `ACTIVE` 文件对账扫描。
