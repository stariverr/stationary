# 导入：保存导入的内容，下载它的文件

> 本文译自英文原文 [ingest.md](./ingest.md)，内容以英文为准。

同步程序发来的帖子怎么保存，它的文件怎么下载，下载失败怎么分类、怎么显示，以及为什么同步不会撤销用户的修复。

- **管辖范围**：`apps/server/src/features/ingest`（`pipeline.ts`、`persistence.ts`、`media-sources.ts`、`download-pipeline.ts`、`download-kinds.ts`、`source-errors.ts`、`tag-sync.ts`）、`features/media/source-rows.ts`、`features/media/download-kinds.ts`、`features/media/ownership.ts`、`features/post/body-images.ts`、`features/post/cover.ts`、`features/post/post-image-kinds.ts`、`features/post/inline-image-kinds.ts`、`features/post/post-cover-kinds.ts`、`lib/markdown/body.ts`、`features/sync/retry-sync.ts`、`api/media.ts` 里媒体编辑器的修复接口，以及 `api/v1/post.ts`。
- **什么时候读**：修改同步数据格式、导入的帖子和媒体的匹配方式、`download` 流水线、来源行的状态，或者任何写入用户改过的字段的代码之前。
- **不包括**：数据格式本身（[external_api.contract.md](external_api.contract.zh-Hans.md)）、正文插图和封面是什么（[content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图"、"3.7 Post 封面"）、媒体的表和探测（[media.md](media.zh-Hans.md)）、队列机制（[job_queue.md](job_queue.zh-Hans.md)）、通过草稿手动上传（`features/import`，先探测再写入，从不经过 `download`）。

## 流程

1. 同步程序调用 `POST /api/v1/post/sync`，发来一个库的若干帖子。
2. `IngestPipeline.processPostIngest` 为每个帖子开一个事务，调用 `saveIngestMetadata(postData, targetLibraryId, tx)`：
    1. 锁住库准备写入，规范化每个 `external_id`；同一帖子里重复的媒体 ID 会被拒绝。
    2. 按 `(library_id, platform, eid)` upsert 作者。新的头像 URL 替换想要的头像来源；头像来源变了就报告 `author.avatar_source`。
    3. 按 `(library_id, source, eid)` 找未删除的帖子。找到就更新（`user_edited_fields` 里的字段保留，`recycle_time` 清空，也就是从回收站恢复；导入没标 `is_context` 时把它清掉）；没找到就插入一个 `PENDING` 的新帖子。已删除的帖子是历史，导入会新建一个。`kind` 按送来的写入；`format` 跟着正文走，用户改过正文时格式保持不变。
    4. 通过 `setPostBody`（`features/post/post-body.ts`）写正文，它是帖子 `description`、`format` 和 `excerpt` 唯一的写入口，并按写入后的正文对账插图（`reconcileBodyImages`）。用网页渲染所用的同一个 comark 解析器解析一次（`lib/markdown/body.ts`），同时得到卡片摘要和 `inline:<eid>` 引用（代码里的引用是代码）。对账时删掉正文不再引用的 `inline_image` 行，正文引用到的每张送来的插图建行或更新地址（"来源行的状态"）。正文没引用的插图忽略；引用了却没送地址的不建行。接着应用导入的 `cover`（`syncPostCover`）：不送，封面不变；送 `null`，删掉帖子的 `post_cover` 行；`external_id` 相同，这一行换上新地址；不同，删掉这一行再插入一行新的。删掉的行连同预览一起删，文件软删，交给后台清理。
    5. 把帖子的标签按采集端标签同步；导入带了 `refs` 就写入帖子的引用（`syncPostRefs`）。
    6. 删除导入不再列出的媒体（评分、备注和资产一起删）。
    7. 插入新媒体，或者更新列出的媒体（保留用户改过的字段，类型以用户的为准），同步它们的标签，再调用 `syncImportedSources`，按 `source_key` 插入、刷新或跳过每个原件、字幕和封面。
    8. 重新编号帖子里的媒体，刷新媒体和帖子的 `sync_status`。

    残缺导入（`partial: true`）碰到已有的帖子时，第 3–7 步换一条路：只补空字段，空正文连同格式和插图一起补上（否则三者都不动，送来的插图也忽略），封面只在帖子还没有时补上（送 `null` 也忽略）；`kind`、标签、`is_context` 和回收站状态都不动；已有的媒体原样保留，只在后面追加新媒体，引用也只追加（[external_api.contract.zh-Hans.md](external_api.contract.zh-Hans.md) "残缺数据"）。

    两次同步同时新建同一条帖子时，后一次插入会在前一次提交后撞上唯一索引；流水线把这条帖子的事务重跑一次，这次就变成更新。

3. 在同一个事务里，对每条新插入或换了地址的来源行报告 `<类型>.source`（`media_original.source`、`media_caption.source`、`media_cover.source`，帖子的正文插图是 `inline_image.source`，封面是 `post_cover.source`），对每个媒体报告 `media.meta`，排入 `download` 和搜索文档（[job_queue.md](job_queue.zh-Hans.md) "markChanged"）。
4. `download` 流水线为每条待处理的来源行单独运行一次：拉取、完成（原件要探测并和声明的类型核对，在写它的事务之外），然后标记 `COMPLETED`，或者把失败记在这一行上。媒体最后一个原件或封面落定后，它的预览图接着生成（[job_queue.md](job_queue.zh-Hans.md) "对象类型"、"所有者和同步状态"）。

## 来源行的状态

适用于 `download` 每种类型的表（[job_queue.md](job_queue.zh-Hans.md) "对象类型"）：`media_original`、`media_caption`、`media_cover`、`inline_image` 和 `post_cover`。`download` 的一次运行只处理一行，下面说的都只关于这一行。

| 列                  | 含义                                             |
| ------------------- | ------------------------------------------------ |
| `status`            | `PENDING`、`IN_PROGRESS`、`COMPLETED`、`FAILED`  |
| `source_urls`       | 按优先顺序排列的下载地址，至少一个；上传的行为空 |
| `copy_file_id`      | 复制 context Post 时，先要复制的文件             |
| `last_error`        | 当前地址上最近一次错误的详情，给人看             |
| `error_kind`        | 错误类别（"错误类别"）                           |
| `error_source_urls` | 出错时用的地址                                   |

约束：

- `COMPLETED` ⇔ 文件列有值，此时三个错误列都为空。
- `FAILED` ⇒ 错误列都有值。错误列要么都有值，要么都为空。
- 有错误 ⇒ `error_source_urls = source_urls`。所以错误永远属于当前的地址；导入换了地址就必须清掉错误，否则数据库拒绝写入。每条记失败的语句都带上它用的地址作为条件，期间被换掉的地址上的失败直接作废。

| 时机                                     | 写什么                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| 导入了新的键                             | 插入 `PENDING`，没有错误                                                         |
| 已有的键换了地址，还没完成               | 更新 `source_urls`，改为 `PENDING`，清空错误                                     |
| 已有的键，已经完成                       | 只更新 `source_urls`，不重新下载                                                 |
| 一次运行开始处理这个来源                 | `IN_PROGRESS`                                                                    |
| 可以重试的错误                           | `PENDING` 加错误列，由队列退避重试                                               |
| 要拒绝的错误                             | `FAILED` 加错误列                                                                |
| 重试次数用完（`recordFailure`）          | 这一行改为 `FAILED`，保留它自己记的错误，没有的话用运行级的错误，记为 `INTERNAL` |
| 拉取后由它的类型完成（原件已探测并核对） | `COMPLETED`，写入文件，清空错误                                                  |
| 用户重试                                 | `PENDING`，清空错误，`markChanged(<类型>.source)`                                |
| context Post 被复制到另一个库            | 插入 `PENDING`，带 `copy_file_id` 和原行的地址，没有错误                         |

`media.sync_status` 和 `post.sync_status` 是摘要，每次写来源行都在同一个事务里重算：有来源 `IN_PROGRESS` ⇒ `IN_PROGRESS`；否则有 `PENDING` ⇒ `PENDING`；否则有 `FAILED` ⇒ `FAILED`；否则 `COMPLETED`。媒体汇总它的原件、字幕和封面；帖子汇总它未删除的媒体、它的正文插图和封面。这个事务写来源行之前，先锁帖子、再锁媒体（[job_queue.md](job_queue.zh-Hans.md) "所有者和同步状态"）。失败的详情从来源行读，从不往上复制。

带 `copy_file_id` 的行先在 S3 内复制那个文件：它是存下来的内容，平台可能已经不再提供。文件已经不在（不再是 `ACTIVE`）时，改从 `source_urls` 下载；没有地址就记为 `SOURCE_UNAVAILABLE` 失败。行完成时清空 `copy_file_id`。一行只要有地址或要复制的文件就算来源，所以复制的上传文件在复制完成前也会让媒体保持未完成。复制来自跨库移动帖子（[content_model.zh-Hans.md](content_model.zh-Hans.md) "4.5 跨库移动"）。

一次下载按顺序试 `source_urls`，用第一个能用的。全部失败时，只要有地址的错误可以重试，就记那个错误，否则记最后一个地址的错误。文件取到之后的错误（探测、类型不符、存储）不再换地址。

## 错误类别

| `error_kind`         | 原因                                                                               | 处理                      | 用户能做什么                       |
| -------------------- | ---------------------------------------------------------------------------------- | ------------------------- | ---------------------------------- |
| `NETWORK`            | 超时、连接断开、5xx、429                                                           | 退避重试；用完后 `FAILED` | 重试                               |
| `SOURCE_UNAVAILABLE` | 400、404、410；403 在同一次运行里短重试一次后仍是 403                              | 直接 `FAILED`             | 在采集端重新分享这个帖子；单个重试 |
| `KIND_MISMATCH`      | 探测出的内容和声明的 `kind` 不符                                                   | `FAILED`，文件不保留      | 改类型或替换文件                   |
| `UNREADABLE`         | 探测失败、格式不支持、字幕转换失败、按内容判断不是位图的正文插图（SVG、HTML 页面） | 直接 `FAILED`             | 替换文件                           |
| `INTERNAL`           | 其他：存储、程序 bug、运行超时                                                     | 退避重试；用完后 `FAILED` | 重试；反复出现说明是 bug           |

拿不准的错误归为可以重试的类别。界面只按 `error_kind` 写文案；`last_error` 作为可展开的技术细节显示。

**准入校验。** 导入的原件探测完之后，探测出的类型必须等于声明的 `kind`。不一致时，软删除刚上传的 File，其他什么都不写，原件记为 `FAILED`、`KIND_MISMATCH`（"声明为 VIDEO，探测结果只有音频"）。坏内容因此永远不会成为已完成的原件；所有来源都完成时，媒体的组合必然成立。

## 同步不撤销用户的修复

- **被排除的来源键。** `media.excluded_source_keys` 存带前缀的键（`original:video`、`caption:zh-CN`、`cover:cover`）。删除一个导入的来源会删掉它的行并排除它的键；替换会排除旧键，插入一条上传的行，继承 `language`、`label` 和 `is_default`。同步跳过被排除的键。
- **用户改过的字段。** 媒体（`type`、`title`、`description`、`published_time`）和帖子（`title`、`description`、`published_time`）上的 `user_edited_fields` 记录用户改过什么，导入不碰这些字段。帖子的 `description` 也包括它的 `format`。标签改为按来源区分。
- **插图跟着用户改过的正文走。** 用户改正文时，不再引用的插图在同一个事务里删除，文件交给后台清理；这是用户有意删掉的。之后的导入照样刷新改过的正文仍在引用的插图地址，失效的图才修得好，其余的不会被带回来。
- **按生效的类型取舍来源。** `syncImportedSources` 用生效的类型（用户改过就用用户的）。导入的原件只有在它声明的 kind 在这个类型里还有空位时才会进来；用户上传的原件占着的位置，导入不再填。用户上传的封面永远不会被导入的封面替换。
- **按键和类型匹配。** 原件按 `source_key` 和 `kind` 一起匹配；同一个键换了 kind 就是新的原件，旧的连同从它提取出来的东西一起删掉。
- 用户删除的媒体保持删除；来源再次列出它时，作为新媒体回来。

## 修复和视图

媒体编辑器提供这些操作，每个都在一个事务里探测、校验，组合不成立就返回 400：替换来源（原件、字幕、封面）、删除来源、改类型（连同要删的原件，作为一次请求）、重试单个来源、移到回收站。不能手动填来源地址：签名 URL 很快就过期，上传文件能解决同样的问题。

| 视图                 | 读什么                                                   | 提供什么                                                                                                                      |
| -------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 媒体编辑器           | 每个来源的状态、`error_kind`、`last_error`               | 上面所有修复操作                                                                                                              |
| 媒体卡片、批量操作栏 | 媒体的摘要和主要的 `error_kind`                          | 一句原因；只有可以重试的失败才显示"重试"                                                                                      |
| 帖子详情             | 帖子的摘要、每个媒体的状态，以及正文插图和封面的状态     | `SOURCE_UNAVAILABLE` 时链接到平台页面；其他问题链接到对应的媒体；失败的插图或封面可以重试                                     |
| 任务页（`/jobs`）    | 当前的失败，按错误类别分组，一个文件一条，写明它的所有者 | `NETWORK`、`INTERNAL` 可以批量重试；`SOURCE_UNAVAILABLE` 逐条重试；其他类别链接到所有者：媒体编辑器，正文插图和封面链接到帖子 |

- 媒体或帖子的**主要错误类别**在读取时计算（`mainErrorKind`），只看它汇总的、带错误的来源行（"来源行的状态"），按 `SOURCE_UNAVAILABLE` > `KIND_MISMATCH` > `UNREADABLE` > `INTERNAL` > `NETWORK` 取一个：重试修不了的排在前面，所以主要类别可以重试，就说明它下面的每个失败都可以重试。
- **重试**只把可以重试的失败改回 `PENDING` 并重新入队。批量重试处理 `NETWORK` 和 `INTERNAL`；用户点名某一条的重试还处理 `SOURCE_UNAVAILABLE`，因为只有用户知道平台恢复了（`retryableKinds(targeted)`）。
- 仍在处理中但带着错误的来源显示"重试中"和原因，不放按钮。

## 头像

头像和下载一样是一次性落地的，但目前还由自己的 `avatar` 流水线拉取：导入写入 `avatar_source_url`，流水线记录 `avatar_error` 和它的来源，没有地址回退，没有 403 重试，也没有错误类别。头像将成为 `download` 的一种类型：`author_avatar` 表带上来源行的列，用一个稳定的键表示想要哪个头像，而不是 URL 本身，因为签名 URL 每次同步都变，会重新下载（[job_queue.md](job_queue.zh-Hans.md) "还没有实现"）。

## 为什么这样设计

- **下载是 reconcile。** 同一个导入发两次不会做两次（`source_key` 相同），采集端不再提供的来源会被删掉，取消就是删帖子或媒体，输入变了失败自动作废。它由状态驱动，所以放在 reconcile 队列上，属于"一次性落地"那一种：产出是源数据，不能重算，用户也会直接编辑它（[job_queue.md](job_queue.zh-Hans.md) "模型"）。
- **失败属于它的输入。** 失败只对出错时的地址成立。采集端给了新的签名 URL，失败自然作废，不用换键。
- **一份事实，多个视图。** 失败只存在来源行上；媒体、帖子、卡片、编辑器和任务页都是它的摘要，所以不会互相矛盾。
- **坏内容停在原件这一级。** 下载时核对声明的类型，把含糊的媒体级组合错误变成出问题的那个文件上的准确原因。
- **一个文件一次运行。** 一次运行只拉取一条来源行，所以慢的原件不会拖住封面，一个文件的网络错误只让这个文件退避，失败也只记在出错的那个文件上，不会摊到所有还在等的文件上。所有者的状态仍然正确，因为每次写入都锁住所有者并重新汇总它的行。
- **403 短重试一次。** CDN 有时会临时返回 403；但签名过期也不该白等五轮退避。

## 否决的方案

| 方案                                           | 为什么不用                                                                                               |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 403 和网络错误一样重试                         | 过期的签名 URL 永远不会成功；五轮退避浪费几个小时                                                        |
| 所有下载完成后才校验组合                       | 坏文件被记为已完成，媒体只显示一条含糊的错误                                                             |
| 被删除的来源留墓碑行                           | 播放和组合查询都得绕开它们；媒体上的一个键列表就够了                                                     |
| 让用户手动填来源地址                           | 签名 URL 很快过期；上传文件能解决同样的问题                                                              |
| 把失败详情复制到媒体和帖子上                   | 两处要保持一致；摘要改为计算                                                                             |
| 用"导入记录"管理下载状态                       | 以后可以在下载之上加一层，记录发生了什么，但不能另存一份来源的状态                                       |
| 一个媒体一次 `download` 运行，依次拉取它的文件 | 慢的文件拖住其他文件，一个文件可以重试的错误让所有文件重来，放弃时只能用同一个错误让所有还在等的文件失败 |
