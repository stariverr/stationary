# 文档目录

> 本文译自英文原文 [README.md](./README.md)，内容以英文为准。

仓库里的文档只写随代码演进仍然成立的东西：架构、设计规则、契约和指南。怎么写、放哪、什么该放 Linear，见 [AGENTS.md](../AGENTS.md) 的 "Documentation" 一节。

改代码之前，在下表里找到它对应的文档读一遍。改了行为，就同步改文档。每篇主题文档都写明它管辖什么、什么时候读、不包括什么，并以"为什么这样设计"和"否决的方案"结尾。

英文是原文，`*.zh-Hans.md` 是简体中文译本。只列出 `.zh-Hans.md` 的文档还没有英文原文。

## 先读

| 文档                                       | 内容                                                           |
| ------------------------------------------ | -------------------------------------------------------------- |
| [AGENTS.md](../AGENTS.md)                  | 仓库结构、命令、全局规则，以及服务端和网页端的约定             |
| [architecture.md](architecture.zh-Hans.md) | 进程和存储、数据模型和身份、数据库规则、回收站与删除、访问控制 |
| [deployment.md](deployment.zh-Hans.md)     | Docker Compose、Helm chart，以及需要决定的配置                 |

## 按代码找文档

| 改这些代码                                                                                    | 读                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/ingest`、`sync`；`/api/v1/post/sync`；`download` 流水线                             | [ingest.md](ingest.zh-Hans.md)：一次同步怎么保存、来源行的状态、错误类别、同步为什么不撤销用户的修复                                                                                                                                                           |
| `/api/v1` 下的任何东西                                                                        | [external_api.contract.md](external_api.contract.zh-Hans.md)：给仓库外调用方的契约，必须保持兼容                                                                                                                                                               |
| `features/media`、`playback`；预览图、探测、播放器                                            | [media.md](media.zh-Hans.md)：原件、封面、预览图、音视频流、字幕、歌词、HLS 和 DASH、即时打包、Live Photo、支持边界                                                                                                                                            |
| `infra/queue` 和任何后台流水线                                                                | [job_queue.md](job_queue.zh-Hans.md)：reconcile 队列、租约和 fence、重试、限流、关停，以及新增流水线的步骤                                                                                                                                                     |
| `features/ai`、`api/search.ts`                                                                | [search.md](search.zh-Hans.md)：关键词和语义通道、搜索文档、向量空间、HNSW 索引、供应商、覆盖率                                                                                                                                                                |
| `features/post`、`note`、`rating`、`tag`、`author`；`packages/markdown`；引用、合集、访问判定 | [content_model.zh-Hans.md](content_model.zh-Hans.md)：Post 之间的引用和跨库移动、入库规则、备注、标注、评分、合集、标签、成员与访客、私密内容和文件访问                                                                                                        |
| `features/trash`、`cleanup`，各处的删除逻辑                                                   | [architecture.md](architecture.zh-Hans.md) "生命周期"：现在的做法<br>[delete_engine.zh-Hans.md](delete_engine.zh-Hans.md)：统一删除引擎和 `file_usage` 的设计，尚未实现                                                                                        |
| `features/library`、`auth`；AI 供应商等要付费或带凭据的资源                                   | [ownership_and_teams.md](ownership_and_teams.zh-Hans.md)：所有权与访问权、凭据归属、团队和可见性的规划                                                                                                                                                         |
| `Dockerfile`、`docker/`、`charts/`、环境变量                                                  | [deployment.md](deployment.zh-Hans.md)                                                                                                                                                                                                                         |
| `apps/web` 里用户看得见的东西                                                                 | [DESIGN.md](../DESIGN.md)：token、组件和布局规则<br>[apps/web/README.md](../apps/web/README.md)：目录结构、请求客户端、鉴权、Vue Query 和 i18n<br>[web_media_gestures.md](web_media_gestures.zh-Hans.md)：图片与 Live Photo 的缩放、拖动、边界、惯性及翻页交接 |
| `apps/server` 的本地开发、迁移、对象存储路径                                                  | [apps/server/README.md](../apps/server/README.md)                                                                                                                                                                                                              |
