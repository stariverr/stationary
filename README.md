# Stationary

<p align="center">
  <img src="./logo.svg" alt="Stationary Logo" width="120" />
</p>

<h3 align="center">Multi-Platform Media Asset Management & Integration Platform</h3>

<p align="center">
  A high-performance, self-hosted media asset manager (MAM) designed for creative professionals and content managers. Centralize, archive, organize, and search multi-platform media content ingested from external sync agents with interactive playback and hybrid AI search.
</p>

<p align="center">
  <a href="https://bun.sh"><img src="https://shieldcn.dev/badge/Bun-1.4.4.svg?variant=branded&brand=bun" alt="Bun 1.4.4"></a>
  <a href="https://nuxt.com"><img src="https://shieldcn.dev/badge/Nuxt-4.6.4.svg?variant=branded&brand=nuxt" alt="Nuxt 4.6.4"></a>
  <a href="https://hono.dev"><img src="https://shieldcn.dev/badge/Hono-4.13.16.svg?variant=branded&brand=hono" alt="Hono 4.13.16"></a>
  <a href="https://flutter.dev"><img src="https://shieldcn.dev/badge/Flutter-3.47.9-02569B.svg?variant=branded&logo=flutter" alt="Flutter 3.47.9"></a>
  <a href="https://orm.drizzle.team"><img src="https://shieldcn.dev/badge/Drizzle%20ORM-1.0.0--rc.5.svg?variant=branded&brand=drizzle" alt="Drizzle ORM 1.0.0-rc.5"></a>
  <a href="https://www.postgresql.org"><img src="https://shieldcn.dev/badge/PostgreSQL-18.6.svg?variant=branded&brand=postgresql" alt="PostgreSQL 18.6"></a>
</p>

<p align="center">
  <a href="#-key-features">Key Features</a> •
  <a href="#-user-interface--views">User Interface</a> •
  <a href="#-tech-stack--monorepo">Monorepo Workspace</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-documentation">Documentation</a>
</p>

<p align="center">
  <a href="./docs/README.zh-Hans.md"><b>简体中文文档</b></a>
</p>

---

## ✨ Key Features

- 🎨 **Card-on-Canvas Design System**: Built on Apple-inspired spatial depth layers and Linear-class desktop refinement with clean HSL palettes.
- 📸 **Native Live Photo & Interactive Media**: Support for Live Photo interactive playback and browser-native HEIC/HEIF decoding.
- 🎬 **Original-First Playback**: Videos play straight from the original file. Extra audio tracks and external audio switch to HLS or DASH manifests built on request, with plain MP4s packaged into fMP4 segments just in time. No transcoded copies are stored.
- 🏷️ **Multi-Tenant Library Management**: Physical asset isolation per Library, fine-grained RBAC (`VIEWER`, `EDITOR`, `ADMIN`), and reconstructive tag normalization with alias mapping.
- 🔍 **Hybrid AI Search & Enrichment**: Reciprocal Rank Fusion (RRF) combining SQL trigram text search, Gemini text embeddings (`text-embedding-004`), and visual similarity vectors (`multimodal-embedding-004`).
- ⚡ **Durable Job Queue**: In-house PostgreSQL reconcile queue with `SKIP LOCKED` leases and fencing, exponential backoff retries, and hourly patrols that pick up missed work.

---

## 🎨 User Interface & Views

### 1. Board View (Posts)

Presents content grouped by **Posts**. Each card displays author details, publication timestamps, tags, and a thumbnail of the primary media asset.

![Board View (Posts)](./assets/screenshots/post_list.png)

### 2. Inspector Drawer (Post Details)

Slides out from the right when selecting any post. Features a Swiper-powered interactive media carousel alongside complete post metadata inspectors.

![Inspector Drawer (Post Details)](./assets/screenshots/post_detail.png)

### 3. Media Grid (All Pins)

Directly displays individual **Media** assets with two flexible layout modes:

- **Flat Mode**: Displays all images and videos as independent cards for granular searching and asset inspection.
- **Stacked Mode**: Groups media belonging to the same post into a single card with stack badges (`+N`).

---

## 🛠️ Tech Stack & Monorepo

Stationary is structured as a **Bun Workspace Monorepo**:

```text
stationary/
├── apps/
│   ├── server/       # Bun + Hono API backend, Drizzle ORM, DB Task Queue Engine
│   ├── web/          # Nuxt 4 + Vue 3 SPA/SSR, Tailwind CSS v4, Swiper, Plyr
│   ├── flutter/      # Flutter multi-platform client application
│   └── apple/        # Native iOS 18+/iPadOS/macOS app (SwiftUI, Liquid Glass, Swift 6) — paused
└── docs/             # Technical specifications & architecture blueprints
```

| Component          | Stack                                                                       | Responsibilities                                                                                                                                                                                                                                                                                                        |
| :----------------- | :-------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`apps/server`**  | Bun, Hono, Drizzle ORM, PostgreSQL, Redis, `@ai-sdk/google`                 | REST APIs, authentication (Better Auth), task execution engine, S3 asset handling                                                                                                                                                                                                                                       |
| **`apps/web`**     | Nuxt 4, Vue 3, Pinia, Vue Query, Tailwind CSS v4, Video.js, hls.js, dash.js | Web desktop client, Card-on-Canvas layout, video player (direct, HLS, DASH), HEIC renderer                                                                                                                                                                                                                              |
| **`apps/flutter`** | Flutter, Dart, Chewie, PhotoView                                            | Mobile and desktop cross-platform application                                                                                                                                                                                                                                                                           |
| **`apps/apple`**   | SwiftUI, Swift 6, AVKit, Liquid Glass Theme                                 | Native iOS/iPadOS/macOS multiplatform app with Liquid Glass UI, Post List & Detail. ⏸️ **Deferred**: development is paused and the app does not follow server changes; to be reworked later. Before it resumes it has to catch up with the current API and drop the Turnstile test key hard-coded in `LoginView.swift`. |

---

## 🚀 Quick Start

### Prerequisites

- **Bun**: `v1.3.0` or higher
- **PostgreSQL**: `v15` or higher (with `pgvector` & `pg_trgm` extensions enabled)
- **Redis**: For KV caching and rate limiting

### 1. Install Dependencies

```bash
bun install
```

### 2. Environment Configuration

Set up environment configuration files:

- **Backend**: Copy `apps/server/.env.example` to `apps/server/.env` and update PostgreSQL, Redis, and S3 credentials.
- **Frontend**: Copy `apps/web/.env.example` to `apps/web/.env` and set `NUXT_PUBLIC_API_BASE_URL` (default: `http://localhost:9400`).

### 3. Initialize Database Migrations

```bash
cd apps/server
bun run db:migrate
```

### 4. Launch Development Servers

From the repository root, start development servers concurrently:

```bash
bun run dev
```

The process that runs the queue worker cleans up on its own, on startup and every 24 hours: files that have been in the recycle bin for more than 30 days, uploads left unconfirmed for more than 2 hours, and candidate tags nothing links to. Neither deployment below needs an external scheduler.

---

## 🐳 Docker Compose Deployment (Single-Host / Self-Hosted)

Frontend and backend are merged into a single high-performance Docker image (`Dockerfile`). An embedded **Caddy** gateway transparently routes `/api/*` to the Hono backend and all other requests to the Nuxt frontend, exposing **a single port (4000)** with zero CORS issues:

```bash
# 1. Prepare environment file
cp .env.example .env
# Edit .env with your external DB_URL, REDIS_URL, S3 credentials, etc.

# 2. Build and start the unified container in the background
bun run docker:up   # Or: docker compose up -d

# 3. View logs
bun run docker:logs # Or: docker compose logs -f
```

Access endpoint:

- **Stationary App (Web & API)**: `http://localhost:4000`

The server reads the client IP for its sign-in rate limits from one header, `CLIENT_IP_HEADER`, that the proxy in front of it overwrites. Docker Compose sets it to `x-real-ip`, which the bundled Caddy fills in with the address that connected to it. Behind Cloudflare that address is Cloudflare's, so either set `CLIENT_IP_HEADER=cf-connecting-ip` when only Cloudflare can reach the host, or configure Caddy's [`trusted_proxies`](https://caddyserver.com/docs/caddyfile/options#trusted-proxies) with Cloudflare's ranges and `client_ip_headers CF-Connecting-IP`. On Kubernetes, set `config.CLIENT_IP_HEADER` in the chart values to the header your gateway sets. Left unset, no header is trusted and the per-IP limits are off.

When fetching user-provided URLs (media imports and custom AI provider endpoints), private, loopback, link-local, CGNAT, and cloud metadata addresses are blocked by default (server-configured connections such as S3, PostgreSQL, and Redis are unaffected). If a self-hosted deployment needs to reach a local service such as Ollama or a LAN NAS, set `ALLOWED_PRIVATE_CIDRS` to the allowed CIDR blocks (for example `192.168.0.0/16,172.16.0.0/12,10.0.0.0/8,fc00::/7`, or `127.0.0.0/8` when running directly on the host).

---

## ☸️ Kubernetes & GitOps (k3s + ArgoCD + Helm OCI)

Stationary uses a two-repository GitOps workflow for Kubernetes / k3s:

- **App CI/CD (`.github/workflows/release.yaml`)**: Triggered on `v*` tags. Runs typechecks, linting, and unit tests, then builds split `web-release` (`ghcr.io/stariverr/stationary-web`) and `server-release` (`ghcr.io/stariverr/stationary-server`) images, pushes the OCI Helm chart (`charts/stationary` → `oci://ghcr.io/stariverr/charts/stationary`), and dispatches a release event to the cluster GitOps repository.
- **Cluster GitOps (`stariverr/stationary-gitops`)**: ArgoCD reconciles the OCI Helm chart alongside environment `values.yaml`, Sealed Secrets, and Traefik Gateway API (`HTTPRoute` routing `/api` to `server:9400` and `/` to `web:3000`), running `PreSync` Drizzle SQL migrations before rolling out `web`, `server`, and `worker`.

For architecture details, see [docs/k8s_gitops_redesign.zh-Hans.md](./docs/k8s_gitops_redesign.zh-Hans.md).

## 📚 Documentation

Detailed specifications and architectural guides are available in the [`docs/`](./docs) directory:

- 📐 **[System Design & Database Specification](./docs/system_design.md)** - Data models, relational schemas, deletion policies, and the background job queue.
- ⚙️ **[Background Job Queue](./docs/job_queue.zh-Hans.md)** (Chinese) - Design, tradeoffs, what is not built yet, and how to add a pipeline.
- 🔌 **[Metadata Sync & API Contracts](./docs/external_api.contract.md)** - Integration client schemas, `external_id` deduplication rules, and sync payloads.
- 🧩 **[Content Model](./docs/content_model.zh-Hans.md)** (Chinese) - References between posts, X threads and Zhihu Q&A, partial imports, notes, annotations, ratings and comments, collections, system and source tags, members and visitors, private items, and signed file access.
- 🔄 **[Metadata Ingestion Pipeline](./docs/save_metadata_flow.md)** - Execution flow of `saveMetadata`, change detection, and S3 soft-delete lifecycle.
- 🔍 **[Multi-Space Hybrid Search Spec](./docs/ai_hybrid_search.md)** - Vector space segregation, pgvector HNSW indexing, and RRF rank fusion.
- ⚖️ **[Architectural Trade-offs](./docs/trade-offs.md)** - Design rationale behind the media model and original-first playback.
- 📜 **[TypeScript & Bun Guidelines](./docs/code.rule.md)** - Mandatory standards for Temporal API, Web API streams, and `bun:File`.

---

## 📄 License

Private repository. All rights reserved.
