# Stationary (简体中文)

<p align="center">
  <img src="../logo.svg" alt="Stationary Logo" width="120" />
</p>

<h3 align="center">多平台媒体资产管理与集成平台 (MAM)</h3>

<p align="center">
  Stationary 是一款专为创意工作者与内容管理者打造的高性能自建媒体资产管理系统。集内容聚合、元数据同步、交互播放、本地归档与 AI 混合检索于一体，无缝对接各类外部同步 Agent 与平台集成端。
</p>

<p align="center">
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/Bun-1.3+-black?logo=bun" alt="Bun"></a>
  <a href="https://nuxt.com"><img src="https://img.shields.io/badge/Nuxt-4.5+-00DC82?logo=nuxt&logoColor=white" alt="Nuxt 4"></a>
  <a href="https://hono.dev"><img src="https://img.shields.io/badge/Hono-4.12+-E36002?logo=hono&logoColor=white" alt="Hono"></a>
  <a href="https://flutter.dev"><img src="https://img.shields.io/badge/Flutter-3.12+-02569B?logo=flutter&logoColor=white" alt="Flutter"></a>
  <a href="https://orm.drizzle.team"><img src="https://img.shields.io/badge/Drizzle_ORM-1.0+-C5F74F?logo=drizzle" alt="Drizzle ORM"></a>
  <a href="https://www.postgresql.org"><img src="https://img.shields.io/badge/PostgreSQL-15+-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL"></a>
</p>

<p align="center">
  <a href="#-核心特性">核心特性</a> •
  <a href="#-用户界面与视图">用户界面</a> •
  <a href="#-技术栈与工作空间">工作空间</a> •
  <a href="#-快速上手">快速上手</a> •
  <a href="#-系统文档">系统文档</a>
</p>

<p align="center">
  <a href="../README.md"><b>English Documentation</b></a>
</p>

---

## ✨ 核心特性

- 🎨 **Card-on-Canvas 美学设计**：融合 Apple 风格的空间卡片画布层级与 Linear 级别的桌面精细度，采用 HSL 色调与高密度布局。
- 📸 **Live Photo 与原生多媒体支持**：原生支持 Live Photo 交互播放与浏览器端 HEIC/HEIF 图像解码。
- 🎬 **原件优先的播放**：视频直接播放原件；切换其他音轨或外接音轨时，改用请求时生成的 HLS 或 DASH 清单，普通 MP4 即时打包成 fMP4 分片，不存储转码副本。
- 🏷️ **多租户媒体库与标签管理**：基于 Library 的物理隔离，支持 RBAC 细粒度授权（`VIEWER` / `EDITOR` / `ADMIN`），提供标签别名映射与规范化审核流。
- 🔍 **AI 混合检索与富化**：结合 SQL Trigram 模糊匹配、Gemini 文本向量 (`text-embedding-004`) 与视觉向量 (`multimodal-embedding-004`)，使用倒数排序融合 (RRF) 算法实现精准检索与 AI 标注。
- ⚡ **自研持久化任务队列**：基于 PostgreSQL 的调和队列，利用 `SKIP LOCKED` 租约与 fencing、指数退避重试，以及每小时补漏的巡检，零依赖高可靠运行。

---

## 🎨 用户界面与视图

### 1. Board 视图 (Posts)

以 **Posts** 为基本单元陈列。每张卡片展示作者信息、发布时间、标签以及首张 Media 的缩略图封面。

![Board 视图 (Posts)](../assets/screenshots/post_list.png)

### 2. 详情抽屉 (Post Inspector)

点击 Post 卡片后从右侧滑出。内置 Swiper 驱动的高清媒体轮播图与完整的 Post 元数据审查面板。

![详情抽屉 (Post Inspector)](../assets/screenshots/post_detail.png)

### 3. Media 视图 (All Pins Grid)

越过 Post 容器，直接陈列所有 **Media** 资源（图片/视频），支持两种布局模式：

- **Flat 模式 (平铺)**：所有 Media 独立渲染为卡片，适合精细化物色与搜索特定资产。
- **Stacked 模式 (堆叠)**：将同一 Post 下的多张 Media 折叠展示，仅显示首图及数量角标 (`+N`)。

---

## 🛠️ 技术栈与工作空间

Stationary 采用 **Bun Workspace Monorepo** 架构：

```text
stationary/
├── apps/
│   ├── server/       # Bun + Hono 后端 API 服务，Drizzle ORM，自研 DB 任务队列引擎
│   ├── web/          # Nuxt 4 + Vue 3 桌面端 Web 应用，Tailwind CSS v4，Swiper，Plyr
│   ├── flutter/      # Flutter 多端跨平台客户端应用
│   └── apple/        # 原生 iOS/iPadOS/macOS 应用（SwiftUI、Swift 6），已暂停
└── docs/             # 系统设计规范与架构流转文档
```

| 应用/组件          | 技术栈                                                                      | 职责与功能                                                                                                                                                          |
| :----------------- | :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`apps/server`**  | Bun, Hono, Drizzle ORM, PostgreSQL, Redis, `@ai-sdk/google`                 | RESTful API、Better Auth 鉴权、异步任务引擎、S3 资产管理                                                                                                            |
| **`apps/web`**     | Nuxt 4, Vue 3, Pinia, Vue Query, Tailwind CSS v4, Video.js, hls.js, dash.js | Web 客户端、Card-on-Canvas 布局系统、视频播放器（直接播放、HLS、DASH）、HEIC 渲染                                                                                   |
| **`apps/flutter`** | Flutter, Dart, Chewie, PhotoView                                            | 移动端与桌面端跨平台客户端                                                                                                                                          |
| **`apps/apple`**   | SwiftUI, Swift 6, AVKit                                                     | 原生 iOS/iPadOS/macOS 客户端。⏸️ **暂缓**：暂停开发，不跟随服务端改动更新，之后待改造。恢复前要对齐当前 API，并去掉 `LoginView.swift` 里写死的 Turnstile 测试 key。 |

---

## 🚀 快速上手

### 前置要求

- **Bun**：`v1.3.0` 或更高版本
- **PostgreSQL**：`v15` 或更高版本（需开启 `pgvector` 与 `pg_trgm` 扩展）
- **Redis**：用于 KV 缓存与接口限流

### 1. 安装依赖

```bash
bun install
```

### 2. 配置环境变量

在对应目录下分别创建 `.env` 文件：

- **后端 (Server)**：复制 `apps/server/.env.example` 为 `apps/server/.env`，填写 PostgreSQL、Redis 和 S3 凭证。
- **前端 (Web)**：复制 `apps/web/.env.example` 为 `apps/web/.env`，设置 `NUXT_PUBLIC_API_BASE_URL`（默认 `http://localhost:9400`）。

### 3. 初始化数据库迁移

```bash
cd apps/server
bun run db:migrate
```

### 4. 启动开发服务器

在根目录下并行启动所有服务：

```bash
bun run dev
```

运行队列 worker 的进程会在启动时及之后每 24 小时自动清理：进入回收站超过 30 天的文件、超过 2 小时仍未确认的上传草稿，以及没有任何关联的候选标签。下面两种部署方式都无需外部定时器。

---

## 🐳 Docker Compose 联合部署 (单机 / 私有化部署)

前端与后端已合并打包为单一高性能 Docker 镜像（根目录 `Dockerfile`）。容器内置轻量级 **Caddy** 网关，统一对外暴露**单一端口（4000）**，透明将 `/api/*` 路由至后端 Hono，其余请求路由至 Nuxt 前端，彻底杜绝跨域与双端口困扰：

```bash
# 1. 准备环境变量文件
cp .env.example .env
# 编辑 .env 配置外部 DB_URL、REDIS_URL、S3 等参数

# 2. 构建并在后台启动统一容器服务
bun run docker:up   # 或: docker compose up -d

# 3. 查看实时日志
bun run docker:logs # 或: docker compose logs -f
```

访问入口：

- **Stationary 统一入口 (Web & API)**：`http://localhost:4000`

服务端登录相关的按 IP 限流只从一个请求头 `CLIENT_IP_HEADER` 读取客户端 IP，该请求头必须由前置代理覆盖写入。Docker Compose 默认设为 `x-real-ip`，由内置 Caddy 填入与其建立连接的地址。若部署在 Cloudflare 之后，该地址是 Cloudflare 的节点 IP，此时可在只有 Cloudflare 能访问主机的前提下设置 `CLIENT_IP_HEADER=cf-connecting-ip`，或为 Caddy 配置 [`trusted_proxies`](https://caddyserver.com/docs/caddyfile/options#trusted-proxies)（Cloudflare 的 IP 段）与 `client_ip_headers CF-Connecting-IP`。Kubernetes 部署请在 Chart values 中把 `config.CLIENT_IP_HEADER` 设为网关写入的请求头。未设置时不信任任何请求头，按 IP 的限流不生效。

服务端代为请求用户填写的 URL（媒体导入与自定义 AI 供应商地址）时，默认拦截私网、回环、链路本地、CGNAT 与云元数据地址（不影响 S3、PostgreSQL、Redis 等服务端自身连接）。若自托管需要连接本地 Ollama 或局域网 NAS，可通过 `ALLOWED_PRIVATE_CIDRS` 显式放行对应 CIDR 网段（例如 `192.168.0.0/16,172.16.0.0/12,10.0.0.0/8,fc00::/7`，本机直跑时可按需加入 `127.0.0.0/8`）。

---

## ☸️ Kubernetes & GitOps 编排 (k3s + ArgoCD + Helm OCI)

Stationary 采用“源码仓 + 集群仓”分离的现代化 GitOps 持续交付架构：

- **发布流水线（`.github/workflows/release.yaml`）**：在推送 `v*` Tag 时触发，通过 `typecheck`、`oxlint` 与单元测试后，分别构建推送 `stationary-web` 与 `stationary-server`（供 API / Worker / Migrate 共用）镜像，打包并推送 Helm Chart 至 `oci://ghcr.io/stariverr/charts/stationary`，再通过 `repository_dispatch` 通知集群仓。
- **集群编排（`stariverr/stationary-gitops`）**：ArgoCD 通过多源 Application 组合 OCI Helm Chart 与环境 `values.yaml`、Sealed Secrets 及 Gateway API `HTTPRoute`（将 `/api` 分发至 `server:9400`，`/` 分发至 `web:3000`），并在每次同步前通过 `PreSync` Hook 自动执行 Drizzle SQL 迁移。

架构说明详见 [k8s_gitops_redesign.zh-Hans.md](./k8s_gitops_redesign.zh-Hans.md)。

---

## 📚 系统文档

[`docs/`](./) 目录下包含完整的系统架构与技术设计文档：

- 📐 **[系统设计与数据库规范说明](./system_design.zh-Hans.md)** - 数据模型、软删除与生命周期、后台任务队列。
- 🗑️ **[统一删除引擎与文件引用计数设计](./delete_engine.zh-Hans.md)** - 实体依赖元数据、四态生命周期、事务与后台分块清理、`file_usage` 引用计数及队列集成。
- ⚙️ **[后台任务队列](./job_queue.zh-Hans.md)** - reconcile 队列的设计、取舍、未做的部分和新增流水线的步骤；上线步骤见 [job_queue_rollout.zh-Hans.md](./job_queue_rollout.zh-Hans.md)。
- 🎬 **[媒体存储与播放重构方案](./media_refactor.zh-Hans.md)** - 原件、封面与预览图、音视频流信息、字幕与歌词、HLS 与 DASH 播放，取代 Track 表。
- 🧭 **[Media / Track 数据架构改进任务书](./media_track_improvement_tasks.zh-Hans.md)** - Media、Track、File 身份、生命周期、应用层一致性与迁移任务。
- 🔌 **[媒体元数据同步工作流 & API 契约](./external_api.contract.zh-Hans.md)** - 客户端对接规范、`external_id` 生成逻辑与 API 结构。
- 🧩 **[内容模型：引用、站内互动、合集、标签与访问控制](./content_model.zh-Hans.md)** - Post 之间的引用、X 连续推文与知乎问答、残缺导入、备注、标注、评分与评论、Collection、系统标签与平台标签、成员与访客、私密内容和文件签名。
- 🔄 **[Metadata 物理保存与清理流程详细说明](./save_metadata_flow.zh-Hans.md)** - `saveMetadata` 执行流程、差异检测与 S3 软删除清扫。
- 🔍 **[多空间 AI 混合检索架构规范](./ai_hybrid_search.zh-Hans.md)** - 向量空间隔离、pgvector HNSW 索引与 RRF 排序融合。
- ⚖️ **[系统架构设计取舍与 Trade-offs](./trade-offs.zh-Hans.md)** - 媒体模型与原件优先播放的取舍考量。
- 📜 **[TypeScript 编写规范与避坑指南](./code.rule.zh-Hans.md)** - Temporal API、Web API Streams 和 `bun:File` 强制编码规范。

---

## 📄 许可证

私有项目，保留所有权利。
