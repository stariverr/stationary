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

帖子的 `external_id` 在同一平台的所有内容类型之间唯一。平台对不同类型分别编号、ID 可能重复时，客户端加上类型前缀，例如 `answer:<id>`（见"帖子 ID 前缀"）。

### 2.1 帖子 ID 前缀

各平台使用的前缀。没有列出的平台按原样发送帖子 ID。

| 平台（`platform`） | 内容     | `external_id`   |
| :----------------- | :------- | :-------------- |
| `ZHIHU`            | 问题     | `question:<id>` |
| `ZHIHU`            | 回答     | `answer:<id>`   |
| `ZHIHU`            | 专栏文章 | `article:<id>`  |
| `ZHIHU`            | 想法     | `pin:<id>`      |

`<id>` 是平台自己的数字 ID。同一条内容不管是作为收藏的帖子、context 帖子还是引用目标发送，前缀都相同。

### 2.2 无原生 ID 时的降级策略 (Pseudo-ID)

当源平台未提供独立的媒体 ID 时，调用方必须在业务层构建**伪唯一标识**，构建算法必须严格统一：

1. **URL 清洗**：提取源 URL 的基础路径（Base Path），**必须剥离所有动态参数**（如 `?x-expires=...`、签名 token 等防盗链参数）。
2. **哈希计算**：对清洗后的纯净 URL 按 UTF-8 编码计算 **MD5** 散列，以其 32 位小写十六进制字符串作为该媒体的 `external_id`。

MD5 在这里只用来从 URL 得到稳定的标识，不承担安全职责。已经入库的伪 ID 全部由 MD5 算出，换算法会让同一个媒体得到新的 `external_id`，服务端会把它当成另一个媒体。

### 2.3 复合媒体的“主资产锚定”原则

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
            "kind": "POST",
            "format": "TEXT",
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

带 Markdown 正文和正文插图的帖子见"富文本正文和正文插图"。

#### 关键字段约束说明

| 字段路径                         | 类型   | 是否必填 | 约束说明                                                                                        |
| :------------------------------- | :----- | :------- | :---------------------------------------------------------------------------------------------- |
| `library_id`                     | String | 是       | 目标媒体库 UUID，取自 `GET /api/v1/library/list`。                                              |
| `posts[].platform`               | String | 是       | 枚举值：`UNKNOWN`, `X`, `XHS`, `BILIBILI`, `DOUYIN`, `TIKTOK`, `INSTAGRAM`, `ZHIHU`             |
| `posts[].external_id`            | String | 是       | 源平台帖子稳定身份，不允许为空。                                                                |
| `posts[].author`                 | Object | 是       | 帖子的作者；作者未知时可以是 `{}`。                                                             |
| `posts[].author.name`            | String | 否       | 显示名；默认 `""`。                                                                             |
| `posts[].author.external_id`     | String | 否       | 作者在平台上稳定不变的用户 ID。不传或为 `""` 时不建 Author。                                    |
| `posts[].author.short_id`        | String | 否       | 给人看的短 ID 或 handle，用户可以改：X 的 `screen_name`、小红书号、抖音号、知乎的 `url_token`。 |
| `posts[].author.avatar_file_url` | String | 否       | 头像的 http(s) 地址；`""` 或 `null` 表示没有。                                                  |
| `posts[].author.signature`       | String | 否       | 作者简介。                                                                                      |
| `posts[].kind`                   | String | 否       | 枚举值：`POST`, `QUESTION`, `ANSWER`, `ARTICLE`，默认 `POST`（"帖子类型"）。                    |
| `posts[].format`                 | String | 否       | `description` 的格式：`TEXT` 或 `MARKDOWN`，默认 `TEXT`（"富文本正文和正文插图"）。             |
| `posts[].inline_images`          | Array  | 否       | Markdown 正文里显示的插图 `{ external_id, url }`；只能和 `format: "MARKDOWN"` 一起用。          |
| `posts[].cover`                  | Object | 否       | 帖子自己的封面 `{ external_id, url }`，`null` 表示没有（"帖子封面"）。                          |
| `posts[].media[].external_id`    | String | 是       | 源平台媒体稳定身份；同一帖子内必须唯一。                                                        |
| `posts[].media[].type`           | String | 是       | 枚举值：`IMAGE`, `VIDEO`, `LIVE_PHOTO`, `AUDIO`, `PDF`                                          |
| `posts[].media[].originals`      | Array  | 是       | 至少一个原件 `{ url, source_key, kind, language?, label?, is_default? }`。                      |
| `posts[].media[].cover`          | Object | 否       | 封面 `{ url, source_key }`。                                                                    |
| `posts[].media[].captions`       | Array  | 否       | 字幕 `{ url, source_key, language?, label?, is_default? }`。                                    |
| `posts[].media[].published_time` | String | 否       | 媒体原始发布时间。未提供时使用 Post 的发布时间。                                                |
| `posts[].is_context`             | Bool   | 否       | 只作为别的帖子的上下文发送时为 `true`，默认 `false`。                                           |
| `posts[].partial`                | Bool   | 否       | 客户端没拿到这条帖子的完整内容时为 `true`，默认 `false`。                                       |
| `posts[].refs`                   | Array  | 否       | 对其他帖子的引用 `{ kind, platform, external_id, url? }`。                                      |

原件、封面、字幕和正文插图的 `url` 可以是一个 http(s) 地址，也可以是按优先顺序排列的地址数组，用于平台给出同一文件的多个地址（镜像或不同 CDN 线路）：下载按顺序尝试，用第一个成功的；全部失败才算这个来源失败。数组至少一个地址，重复的会去掉。

```json
"originals": [{ "url": ["https://cdn-a.platform.com/v.mp4", "https://cdn-b.platform.com/v.mp4"], "source_key": "video", "kind": "VIDEO" }]
```

`source_key`、`kind` 的含义和原件的组合规则见 [media.zh-Hans.md](./media.zh-Hans.md) "media_original" 和 "组合规则"。

作者在库内按 `platform` 和 `author.external_id` 识别：送来同一对值的帖子共用一个 Author。带 `external_id` 的导入会更新这个 Author：`name` 替换它的显示名，所以不传 `name` 会把显示名清空；`short_id`、`signature` 和 `avatar_file_url` 只在送了时替换已存的值，头像地址变了会重新抓取。没有 `external_id` 时帖子只记 `name`，所以匿名、已注销和没有作者的内容不会被合并成同一个 Author。不要把用户能改的值（例如 handle）当作 `external_id` 发送：它一改，同一个人就成了第二个 Author。

知乎的 `external_id` 用用户的 `id`（32 位小写十六进制，不会变），`short_id` 用 `url_token`，即个人主页地址里 `/people/` 后面那段，用户可以改。匿名回答两个都不送。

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

#### 帖子类型

`kind` 说明这条帖子在平台上是什么，客户端按它决定怎么排版。由客户端按内容填写，服务端不按平台或格式推断。

| `kind`     | 内容                                                            |
| ---------- | --------------------------------------------------------------- |
| `POST`     | 默认值：短帖，例如推文、小红书笔记、知乎想法。                  |
| `QUESTION` | 问题；`title` 是问题本身，`description` 是问题描述。知乎问题。  |
| `ANSWER`   | 某个问题下的回答，带一条指向问题的 `ANSWER_OF` 引用。知乎回答。 |
| `ARTICLE`  | 长文章，例如知乎专栏文章、X Articles。                          |

- 不传 `kind` 就是 `POST`，早于这个字段的客户端不受影响。
- 完整导入写入它发送的 `kind`。残缺导入碰到已在库里的帖子时，`kind` 不动。
- 各类型要带哪些帖子，例如回答要带上它的问题，见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) "2.3 各场景"。

#### 富文本正文和正文插图

`format` 说明 `description` 怎么读。标题始终是纯文本。

| `format`   | `description` 是                                            |
| ---------- | ----------------------------------------------------------- |
| `TEXT`     | 默认值。纯文本，原样显示：`*`、`#`、`_` 只是普通字符。      |
| `MARKDOWN` | 下面这种方言的 Markdown。知乎这类发布 HTML 的平台转换成它。 |

正文是 Markdown 的帖子，客户端都要声明 `format`；服务端不按平台或 `kind` 推断。不传就是 `TEXT`，早于这个字段的客户端不受影响。

Markdown 方言是 [CommonMark](https://spec.commonmark.org/)，加上下面的扩展和限制：

- **扩展**：GFM 的表格和删除线（`~~文字~~`），以及公式：行内 `$…$`、独占一块的 `$$…$$`，用 TeX 书写并按 `@comark/plugin-katex` 规则解析。行内 `$…$` 不跨行，内容不能以数字开头（所以"从 $100 涨到 $200"仍是文字）；字面的 `$` 写成 `\$`。
- **不认**：原始 HTML 和组件语法（例如 `::name`），原样显示成文字。
- **图片**：只有 `![说明](inline:<external_id>)` 是图片，指向 `inline_images` 里的一项，alt 文字就是图片说明。其他目标的图片显示成链接，从不加载。
- **链接**：只有 `http`、`https`、`mailto` 链接是链接，其他目标显示成文字。
- 行内代码、代码块和公式里的引用是源码文字，不是图片。

`description` 和 `format` 是一体的：

- 用户在 Stationary 里改过这条帖子的正文后，导入两个都不改。
- 残缺导入补写空正文时，`format` 一起写；不写正文时，也不改格式。

`inline_images` 列出 Markdown 正文在文字中间显示的图片，每项是 `{ external_id, url }`。它们是正文的一部分，不是媒体：不出现在 `media` 里，没有自己的标题和标签。服务端从不从中挑一张当帖子封面，封面用 `cover` 发送（"帖子封面"）。

| 字段          | 约束                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `external_id` | 插图在帖子内的稳定身份；同一帖子内唯一。只能由 `A`–`Z`、`a`–`z`、`0`–`9`、`-`、`.`、`_`、`~` 组成，至少一个字符。 |
| `url`         | 一个 http(s) 地址，或按优先顺序排列的地址数组，和原件相同。                                                       |

- `external_id` 限定这些字符，是因为正文把它放在 Markdown 链接目标里（`inline:<external_id>`）。空白、圆括号、方括号和反斜杠会改变链接的解析结果，这些字符以外的字符在链接目标规范化时可能被改写；含有任何一种都返回 400。
- 正文用 `![说明](inline:<external_id>)` 引用插图，显示几次就引用几次。
- 只有正文引用到的项才生效，其余忽略。正文引用了却没有对应项的插图显示成占位，直到某次导入送来它的地址。
- 不传 `inline_images` 时，帖子已有插图的地址保持不变。传了就为列出的、正文引用到的每张插图设置地址；没列出的保持原地址。用户改过正文时同样如此，作用于改过的正文仍在引用的插图，失效的图才修得好。服务端已经下载过的插图，地址变了也不会重新下载。`null` 会被拒绝，不需要时直接省略这个字段。
- 正文不再引用某张插图时（导入改的或用户改的），服务端删掉这张插图。
- `format: "TEXT"` 或不传 `format` 时带 `inline_images`，返回 400。
- 残缺导入碰到已在库里的帖子时，插图跟着正文走：只在这次导入补写空正文时采用，否则忽略。
- 只保留位图。地址返回 SVG 或 HTML 页面时，这张插图算失败。

知乎插图的 `external_id` 用 `<img>` 的 `data-original-token`。没有可用的 token 时，用图片文件名去掉尺寸后缀和扩展名的部分，和专栏文章的封面相同（"帖子封面"）；地址里没有这样的文件名时，用清洗后地址的 Pseudo-ID（"无原生 ID 时的降级策略 (Pseudo-ID)"）。知乎同一个文件会用不同的域名、尺寸后缀和 `?source=` 给出，用整个地址的哈希，同一张图每次导入都会变成另一张。客户端怎样把知乎 HTML 转成 Markdown，见 [content_model.zh-Hans.md](./content_model.zh-Hans.md) "3.5 客户端负责的清洗"。

一条知乎回答，带上它的问题作为 context：

```json
[
    {
        "external_id": "answer:2000",
        "platform": "ZHIHU",
        "kind": "ANSWER",
        "format": "MARKDOWN",
        "title": "问题标题",
        "url": "https://www.zhihu.com/question/1000/answer/2000",
        "description": "第一段。\n\n![图片说明](inline:v2-0123456789abcdef0123456789abcdef)\n\n质能方程：$E = mc^2$",
        "inline_images": [
            {
                "external_id": "v2-0123456789abcdef0123456789abcdef",
                "url": "https://pic1.zhimg.com/v2-0123456789abcdef0123456789abcdef_r.jpg"
            }
        ],
        "refs": [
            { "kind": "ANSWER_OF", "platform": "ZHIHU", "external_id": "question:1000", "url": "https://www.zhihu.com/question/1000" }
        ],
        "author": { "name": "作者昵称", "external_id": "0123456789abcdef0123456789abcdef", "short_id": "author-url-token" },
        "media": []
    },
    {
        "external_id": "question:1000",
        "platform": "ZHIHU",
        "kind": "QUESTION",
        "title": "问题标题",
        "url": "https://www.zhihu.com/question/1000",
        "is_context": true,
        "partial": true,
        "author": { "name": "" },
        "media": []
    }
]
```

#### 帖子封面

`cover` 是平台指定为帖子门面的图片，例如知乎专栏文章的题图、X Article 的封面。它既不是媒体也不是正文插图：不在 `media` 里，没有自己的标题和标签，也不必出现在正文里。Board 上它排在帖子的第一个媒体前面。服务端从不自己挑封面，只有导入发来时，帖子才有封面。

```json
"cover": { "external_id": "v2-0123456789abcdef0123456789abcdef", "url": "https://picx.zhimg.com/v2-0123456789abcdef0123456789abcdef_720w.jpg" }
```

| 字段          | 约束                                                        |
| ------------- | ----------------------------------------------------------- |
| `external_id` | 图片在帖子内的稳定身份，允许的字符和正文插图的相同。        |
| `url`         | 一个 http(s) 地址，或按优先顺序排列的地址数组，和原件相同。 |

- 不传 `cover` 时，帖子的封面保持不变。`null` 表示帖子没有封面，已有的会去掉。
- `external_id` 和当前封面相同时只刷新地址：服务端已经下载过的图片不会重新下载。`external_id` 不同就换掉封面。
- 封面和正文插图分开保存：封面的 `external_id` 和某张插图相同时，两者仍然分开存、各自下载。
- 封面不依赖 `format`，`TEXT` 帖子也可以有。
- 帖子已在库里时，残缺导入只在帖子没有封面时设封面，`null` 被忽略。
- 和正文插图一样只保留位图。

知乎专栏文章的 `cover` 是文章的 `title_image`，为空时不传。它的 `external_id` 是图片文件名去掉尺寸后缀和扩展名的部分，例如从 `https://picx.zhimg.com/v2-0123456789abcdef0123456789abcdef_720w.jpg?source=…` 取 `v2-0123456789abcdef0123456789abcdef`；地址里没有这样的文件名时，用清洗后地址的 Pseudo-ID（"无原生 ID 时的降级策略 (Pseudo-ID)"）。

#### 残缺数据

客户端拿到的帖子内容不完整时设 `partial: true`，例如随回答一起拿到、只有标题的问题。残缺数据不会覆盖已经存下的内容：

| 情况           | 结果                                                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 帖子不在库里   | 按发送的内容新建。                                                                                                                    |
| 帖子已在库里   | 只补空字段，空正文连同它的格式和插图一起补；帖子没有封面时才设封面；`kind` 和标签不动；新的媒体和引用会加上，已有的既不修改也不删除。 |
| 帖子在回收站里 | 留在回收站；完整导入会把它恢复。                                                                                                      |

---

## 5. API 对接约束检查清单（供调用方参考）

- [ ] 是否所有媒体元素均提供了有效的 `external_id`？
- [ ] 伪 ID 计算是否完全排除了 URL 的动态 Query 参数？
- [ ] 对于 Live Photo，是否仅使用了静态图片 URL 来计算伪 ID？
- [ ] 同一个帖子的媒体列表中，是否确保了 `external_id` 不存在重复？
- [ ] 只作为上下文发送的帖子是否标了 `is_context`，`partial` 是否按实际拿到的内容填写？
- [ ] 平台对不同类型分别编号时，帖子 ID 是否带了前缀（"帖子 ID 前缀"），并且这条帖子出现在哪里都用同一个前缀？
- [ ] 问题、回答和文章是否填了 `kind`，每条回答是否都带了 `ANSWER_OF` 引用？
- [ ] 正文是 Markdown 的帖子是否都设了 `format: "MARKDOWN"`，纯文本是否仍是 `TEXT`？
- [ ] 正文里的每个 `inline:<external_id>` 是否都在 `inline_images` 里有对应项，`external_id` 是否只用了允许的字符？
- [ ] 平台为帖子指定的封面（例如知乎专栏的题图）是否用 `cover` 发送，而不是当作媒体或正文插图？
