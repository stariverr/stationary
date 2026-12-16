# 媒体元数据同步工作流设计与 API 规范

> 本文译自英文原文 [external_api.contract.md](./external_api.contract.md)，内容以英文为准。

本规范旨在界定外部数据同步端（如集成代理、同步客户端）与 Stationary 后端（`TaskService`）之间的数据通信格式、同步状态流转以及幂等性保证协议。

---

## 1. 架构设计原则

本同步工作流遵循 **职责分离 (Separation of Concerns)** 与 **契约优先** 原则，以保证平台在应对高频次、重复同步的场景下具有绝对的**幂等性**与**稳定性**。

- **调用方（同步客户端/数据源端）职责**：负责解析多平台数据源、清洗防盗链参数、组装标准 Payload，并在调用同步 API 前为每个 Post 和 Media 提供稳定、非空的 `external_id`。手动上传不经过该契约，手动 Media 的身份由服务端生成。
- **服务端（`TaskService`）职责**：基于标准的 Payload 执行状态机流转、数据库幂等更新（Upsert）、差异化对比以及物理存储（S3）的管理。服务端不使用 `sort_order` 或数组索引猜测 Media 身份。

---

## 2. 媒体唯一标识 (`external_id`) 生成规范

在外部平台同步数据时，必须保证每个媒体拥有稳定、唯一的 `external_id`。绝对**禁止单纯使用媒体数组的索引 (`index`)** 作为标识，以防止源贴内容删减导致的乱序覆盖漏洞。

帖子的 `external_id` 在同一平台的所有内容类型之间唯一。平台对不同类型分别编号、ID 可能重复时，客户端加上类型前缀，例如 `answer:<id>`。

### 2.1 无原生 ID 时的降级策略 (Pseudo-ID)

当源平台未提供独立的媒体 ID 时，调用方必须在业务层构建**伪唯一标识**，构建算法必须严格统一：

1. **URL 清洗**：提取源 URL 的基础路径（Base Path），**必须剥离所有动态参数**（如 `?x-expires=...`、签名 token 等防盗链参数）。
2. **哈希计算**：对清洗后的纯净 URL 按 UTF-8 编码计算 **MD5** 散列，以其 32 位小写十六进制字符串作为该媒体的 `external_id`。

MD5 在这里只用来从 URL 得到稳定的标识，不承担安全职责。已经入库的伪 ID 全部由 MD5 算出，换算法会让同一个媒体得到新的 `external_id`，服务端会把它当成另一个媒体。

### 2.2 复合媒体的“主资产锚定”原则

针对由多个文件组成的逻辑实体（如 Live Photo、带有封面的视频），其 `external_id` 的生成**必须且仅能由该实体的主资产（Primary Asset）决定**。

- **Live Photo (`type: "LIVE_PHOTO"`)**
    - **主资产**：静态图片 (Image)
    - **附属属性**：动态视频轨 (Video Track)
    - **规则**：`external_id = MD5(清洗后的静态图片 URL)`。动态视频轨的 URL **不参与** ID 计算。
- **视频 (`type: "VIDEO"`)**
    - **主资产**：视频 Track (Video)
    - **附属属性**：封面图 Track (Cover)
    - **规则**：`external_id = MD5(清洗后的视频 URL)`。封面图 Track 的 URL **不参与** ID 计算。

> [!IMPORTANT]
> **设计目的**：当复合实体的附属属性（如 Live Photo 的动轨 URL）发生防盗链变化时，基于主资产生成的 `external_id` 保持不变，从而精确触发服务端的局部更新逻辑（仅替换动轨文件），而不会导致整个实体的误删重建。

---

## 3. 特殊场景：视频流地址 (Streaming Media)

视频流地址（如直播流、分段的 M3U8/HLS 流）与普通的 MP4 静态地址有本质区别：**流地址是动态的、时效性极强的，且通常不对应一个单一的文件哈希。**

针对这种只有“流地址”的情况，工作流需要引入一套特殊的处理策略：

1. **身份锚定**：若媒体类型为流地址（如 HLS/M3U8），且无原生唯一 ID，其 `external_id` 应采用 `所属帖子ID + "_video_stream"` 强制生成。
2. **跳过常规比对**：由于流地址 Token 具有高频变动性，服务端在执行 `Change Detection` 时，对流地址仅更新数据库 URL 记录，不触发基于 URL 变更的物理文件删除逻辑。
3. **异步落地**：流地址的持久化需标记为 `STREAM_PROCESSING` 状态，由独立的转码服务进行异步拉流存储，主同步流不等待其完成。

---

## 4. API 契约与 Payload 格式

### 4.1 路径与认证

服务端的接口按调用方分成两组，都挂在 `/api` 下：

| 前缀              | 调用方                         | 认证             | 兼容性                                        |
| :---------------- | :----------------------------- | :--------------- | :-------------------------------------------- |
| `/api/v1/*`       | 仓库以外的调用方（Public API） | 只接受 API Token | 承诺兼容；不兼容的改动放进新版本（`/api/v2`） |
| `/api/internal/*` | 本仓库的 Web、Flutter、Apple   | 只接受登录会话   | 不保证兼容，随客户端一起改                    |

`/api/auth/*`（better-auth）和 `/api/health/*` 不属于这两组。

API Token 放在 `Authorization: Bearer st_...` 请求头里。创建 Token 时可以把它限定到一个媒体库：限定后，它只能看到和写入这个库，其他库一律按不存在处理（404）。

Public API 的响应沿用服务端统一的外层结构 `{ success, code, message, data }`。

### 4.2 列出媒体库

- **Endpoint**: `GET /api/v1/library/list`
- 返回这个 Token 能访问的全部有效媒体库，按创建时间排序：账户级 Token 返回所有者名下所有的库，限定到某个库的 Token 只返回那一个。调用方用它让用户选择导入目标。

```json
{
    "success": true,
    "code": 0,
    "message": "Success",
    "data": {
        "list": [
            {
                "id": "uuid",
                "name": "媒体库名称",
                "description": "",
                "create_time": "2026-12-08T10:00:00Z"
            }
        ],
        "total": 1
    }
}
```

### 4.3 同步帖子

- **Endpoint**: `POST /api/v1/post/sync`
- **Content-Type**: `application/json`
- **数量上限**：每次请求最多 100 个帖子，超过时返回 400，需要拆成多次请求。
- 按 `external_id` 新建或更新帖子和媒体，请求内同步完成（[ingest.zh-Hans.md](./ingest.zh-Hans.md)）。Token 访问不到 `library_id` 指向的库时返回 404，什么都不写。
- 成功时 `data` 为 `{ "count": 同步的帖子数 }`。

#### 请求体

```json
{
    "library_id": "uuid-of-target-library",
    "posts": [
        {
            "title": "帖子标题",
            "url": "https://platform.com/post/12345",
            "description": "帖子详细描述文本",
            "external_id": "platform_post_unique_id",
            "tags": ["标签1", "标签2"],
            "platform": "XHS",
            "published_time": "2026-05-19T10:00:00Z",
            "author": {
                "name": "作者昵称",
                "short_id": "123456",
                "external_id": "author_platform_unique_id",
                "avatar_file_url": "https://platform.com/avatar.jpg"
            },
            "media": [
                {
                    "external_id": "media_unique_id",
                    "title": "媒体标题",
                    "description": "媒体描述",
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

#### 关键字段约束说明

| 字段路径                         | 类型   | 是否必填 | 约束说明                                                                   |
| :------------------------------- | :----- | :------- | :------------------------------------------------------------------------- |
| `library_id`                     | String | 是       | 目标媒体库 UUID，取自 `GET /api/v1/library/list`。                         |
| `posts[].platform`               | String | 是       | 枚举值：`UNKNOWN`, `X`, `XHS`, `BILIBILI`, `DOUYIN`, `TIKTOK`, `INSTAGRAM` |
| `posts[].external_id`            | String | 是       | 源平台帖子稳定身份，不允许为空。                                           |
| `posts[].media[].external_id`    | String | 是       | 源平台媒体稳定身份；同一帖子内必须唯一。                                   |
| `posts[].media[].type`           | String | 是       | 枚举值：`IMAGE`, `VIDEO`, `LIVE_PHOTO`, `AUDIO`, `PDF`                     |
| `posts[].media[].originals`      | Array  | 是       | 至少一个原件 `{ url, source_key, kind, language?, label?, is_default? }`。 |
| `posts[].media[].cover`          | Object | 否       | 封面 `{ url, source_key }`。                                               |
| `posts[].media[].captions`       | Array  | 否       | 字幕 `{ url, source_key, language?, label?, is_default? }`。               |
| `posts[].media[].published_time` | String | 否       | 媒体原始发布时间。未提供时使用 Post 的发布时间。                           |
| `posts[].is_context`             | Bool   | 否       | 只作为别的帖子的上下文发送时为 `true`，默认 `false`。                      |
| `posts[].partial`                | Bool   | 否       | 客户端没拿到这条帖子的完整内容时为 `true`，默认 `false`。                  |
| `posts[].refs`                   | Array  | 否       | 对其他帖子的引用 `{ kind, platform, external_id, url? }`。                 |

原件、封面和字幕的 `url` 可以是一个 http(s) 地址，也可以是按优先顺序排列的地址数组，用于平台给出同一文件的多个地址（镜像或不同 CDN 线路）：下载按顺序尝试，用第一个成功的；全部失败才算这个来源失败。数组至少一个地址，重复的会去掉。

```json
"originals": [{ "url": ["https://cdn-a.platform.com/v.mp4", "https://cdn-b.platform.com/v.mp4"], "source_key": "video", "kind": "VIDEO" }]
```

`source_key`、`kind` 的含义和原件的组合规则见 [media.zh-Hans.md](./media.zh-Hans.md) "media_original" 和 "组合规则"。

#### 上下文帖子和引用

用户收藏的帖子可以带上它依赖的帖子：它引用的推文、它回复的推文、对话的根。这些帖子放在同一个 `posts[]` 里，标为 `is_context: true`，用 `refs` 连起来。各种场景要带哪些帖子，见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) "2.3 各场景"。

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

| `kind`       | 指向                                       |
| ------------ | ------------------------------------------ |
| `QUOTE`      | 这条帖子引用的帖子                         |
| `REPLY`      | 这条帖子回复的帖子                         |
| `REPLY_ROOT` | 对话的第一条帖子；每条回复都带，根本身不带 |
| `ANSWER_OF`  | 这条回答所属的问题                         |

- 引用用 `platform` 和 `external_id` 指向目标。目标不必在本次请求里，也不必已经在库里：引用照样记下，目标以后入库时自动接上。目标已删除或拿不到时，只发引用，不发它的 context 帖子。
- `url` 是目标在平台上的地址。客户端只知道目标的 ID 时，发一个能打开它的地址即可，例如 `https://x.com/i/status/<id>`。
- 一条帖子最多一条 `REPLY`、一条 `REPLY_ROOT`、一条 `ANSWER_OF`。同一条引用不能重复，帖子不能引用自己。
- 不传 `refs` 时，帖子已有的引用保持不变。传了 `refs` 就整体替换，所以 `[]` 会删掉全部引用；残缺导入时只追加。`null` 会被拒绝，不需要时直接省略这个字段。
- 完整导入（`partial: false`）以 `is_context: false` 发送这条帖子时，`is_context` 变为 false。没有任何导入能把它改回 true。

#### 残缺数据

客户端拿到的帖子内容不完整时设 `partial: true`，例如随回答一起拿到、只有标题的问题。残缺数据不会覆盖已经存下的内容：

| 情况           | 结果                                                                 |
| -------------- | -------------------------------------------------------------------- |
| 帖子不在库里   | 按发送的内容新建。                                                   |
| 帖子已在库里   | 只补空字段；标签不动；新的媒体和引用会加上，已有的既不修改也不删除。 |
| 帖子在回收站里 | 留在回收站；完整导入会把它恢复。                                     |

---

## 5. API 对接约束检查清单（供调用方参考）

- [ ] 是否所有媒体元素均提供了有效的 `external_id`？
- [ ] 伪 ID 计算是否完全排除了 URL 的动态 Query 参数？
- [ ] 对于 Live Photo，是否仅使用了静态图片 URL 来计算伪 ID？
- [ ] 同一个帖子的媒体列表中，是否确保了 `external_id` 不存在重复？
- [ ] 只作为上下文发送的帖子是否标了 `is_context`，`partial` 是否按实际拿到的内容填写？
