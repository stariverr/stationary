<p align="center">
  <img src="./logo.svg" alt="" width="96" />
</p>

<h1 align="center">Stationary</h1>

<p align="center">
  一个自托管的媒体库，存放你从其他平台收藏的帖子和媒体。<br />
  导入一次，保留原件，再按它们说了什么、画面里有什么把它们找回来。
</p>

<p align="center">
  <a href="#功能">功能</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#导入内容">导入内容</a> ·
  <a href="#文档">文档</a> ·
  <a href="./README.md">English</a>
</p>

> 本文译自英文原文 [README.md](./README.md)，内容以英文为准。

![帖子列表](./assets/screenshots/post_list.avif)

## 为什么用 Stationary

在社交平台上收藏的帖子，会因为账号注销、链接过期或平台关停而消失。Stationary 为你保留一份自己的副本：帖子的文字、作者和标签，以及每张图片、每个视频、Live Photo 和音轨的原始画质，存在你自己掌控的存储里。不做任何重新编码，存下来的就是当初发布的样子。

## 功能

**归档**

- 图片、视频、Live Photo、音频、PDF、字幕和歌词，以原始文件存进你自己的 S3 兼容存储桶。
- 导入时按帖子和媒体在平台上的身份去重，同一个帖子再导入一次会更新它，而不是复制一份。
- 你做的修改（标题、替换的文件、删掉的来源）在之后的导入中保持不变。
- 下载失败会记录原因，可以重试、手动修复或用上传的文件替换。

**浏览**

- 媒体网格（平铺，或按帖子堆叠），以及展示作者、正文和标签的帖子看板。
- 视频直接播放原始文件。有多条音轨或独立音频的视频切换到 HLS 或 DASH，按需打包，从不重复存储。
- Live Photo 原地播放；HEIC 和 AVIF 可以直接在浏览器里显示。
- 带别名的标签、备注、评分、回收站，以及按库设置的成员。

**搜索**

- 关键词搜索不需要任何配置，支持中文、日文、英文和德文，包括混写。
- 加上 AI 供应商后，搜索还能理解语义和画面：图片描述、OCR、文本和图片向量，以及可选的重排序，融合成一个列表。
- 用你自己的模型：Gemini、DashScope、任何 OpenAI 兼容端点、llama.cpp 或 vLLM，包括你内网里的。

**各个平台**

- 支持 12 种语言的网页端，以及适用于 iOS、Android、macOS、Windows 和 Linux 的 Flutter 应用。
- 单机用一个 Docker 镜像，Kubernetes 用 Helm chart。

![一个帖子和它的媒体](./assets/screenshots/post_detail.avif)

<p align="center">
  <img src="./assets/screenshots/ios_post_list.avif" alt="iOS 应用里的帖子列表" width="300">
  <img src="./assets/screenshots/ios_post_detail.avif" alt="iOS 应用里的一个帖子" width="300">
</p>

## 快速开始

Stationary 以一个容器运行。它不内置存储服务，所以你需要：

- PostgreSQL，带 `vector`（pgvector 0.8 或更高）、`pg_trgm` 和 `unaccent` 扩展
- Redis
- S3 兼容存储（Cloudflare R2、AWS S3、MinIO 等）
- 一个 [Resend](https://resend.com) API key，用于发送验证和重置密码邮件

```bash
git clone https://github.com/stariverr/stationary.git
cd stationary
cp .env.example .env    # 填写 DB_URL、REDIS_URL、AUTH_SECRET、SECRETS_ENCRYPTION_KEY、S3_*、RESEND_*
docker compose build
docker compose run --rm --entrypoint bun stationary --aot-program-file /app/server/db/migrate.aot
docker compose up -d
```

打开 `http://localhost:4000` 并创建账户。每次升级后，先重新运行迁移命令，再执行 `docker compose up -d`。

放在反向代理、CDN 或 Cloudflare 后面，或者要访问本地的 AI 模型时，读 [deployment.md](./docs/deployment.zh-Hans.md)：其中讲了 `CLIENT_IP_HEADER`、`ALLOWED_PRIVATE_CIDRS`、Kubernetes chart，以及其他需要做决定的配置。

## 导入内容

Stationary 自己不抓取平台。同步客户端（浏览器扩展、脚本、导出工具）读取你收藏的内容，用在应用设置里创建的 API token 发送到公开 API：

```http
POST /api/v1/post/sync
Authorization: Bearer st_...
```

每个请求最多带 100 个帖子及其媒体和来源 URL；服务端立即保存记录，在后台下载文件。请求格式、身份规则和兼容性承诺见 [external_api.contract.md](./docs/external_api.contract.zh-Hans.md)。你也可以直接在应用里上传文件。

## 文档

| 读                                                                  | 用于                                 |
| ------------------------------------------------------------------- | ------------------------------------ |
| [deployment.md](./docs/deployment.zh-Hans.md)                       | 用 Docker Compose 或 Kubernetes 运行 |
| [external_api.contract.md](./docs/external_api.contract.zh-Hans.md) | 编写同步客户端                       |
| [docs/README.md](./docs/README.zh-Hans.md)                          | 架构和设计文档，按代码区域索引       |
| [AGENTS.md](./AGENTS.md)                                            | 开发代码：目录、命令和规则           |

## 开发

```bash
bun install
cp apps/server/.env.example apps/server/.env    # 以及把 apps/web/.env.example 复制为 apps/web/.env
bun run --cwd apps/server db:migrate
bun run dev    # 服务端在 9400，网页端在 4000
```

仓库是一个 Bun workspace：`apps/server`（Bun、Hono、Drizzle）、`apps/web`（Nuxt、Vue 3、Tailwind CSS v4）和 `apps/flutter`。原生 SwiftUI 客户端 `apps/apple` 已暂停，不跟随服务端的变化。命令、测试和约定见 [AGENTS.md](./AGENTS.md)。

## 许可

私有仓库，保留所有权利。
