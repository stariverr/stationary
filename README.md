<p align="center">
  <img src="./logo.svg" alt="" width="96" />
</p>

<h1 align="center">Stationary</h1>

<p align="center">
  A self-hosted library for the posts and media you save from other platforms.<br />
  Import them once, keep the originals, and find them again by what they say or what they show.
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#importing-content">Importing content</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="./README.zh-Hans.md">简体中文</a>
</p>

![The post list](./assets/screenshots/post_list.avif)

## Why Stationary

Posts you save on social platforms disappear when an account is deleted, a link expires or a platform shuts down. Stationary keeps your own copy: the post's text, author and tags, and every image, video, Live Photo and audio track in its original quality, in storage you control. Nothing is re-encoded, so what you archive is what was published.

## Features

**Archive**

- Images, videos, Live Photos, audio, PDFs, captions and lyrics, stored as the original files in your own S3-compatible bucket.
- Imports deduplicate by each post's and media's identity on its platform, so importing the same post again updates it instead of copying it.
- Edits you make (a title, a replaced file, a removed source) survive later imports.
- Failed downloads are recorded with a reason and can be retried, fixed by hand or replaced with an upload.

**Browse**

- A media grid, flat or stacked by post, and a post board with authors, text and tags.
- Videos play from the original file. Videos with several audio tracks or separate audio switch to HLS or DASH, packaged on request, never stored twice.
- Live Photos play in place; HEIC and AVIF display in the browser.
- Tags with aliases, notes, ratings, a recycle bin and per-library members.

**Search**

- Keyword search works with no setup, across Chinese, Japanese, English and German, including mixed scripts.
- Add an AI provider and search also understands meaning and pictures: image descriptions, OCR, text and image embeddings, and optional reranking, fused into one list.
- Bring your own models: Gemini, DashScope, any OpenAI-compatible endpoint, llama.cpp or vLLM, including ones on your own network.

**Everywhere**

- A web app in 12 languages, and a Flutter app for iOS, Android, macOS, Windows and Linux.
- One Docker image for a single host, or a Helm chart for Kubernetes.

![A post with its media](./assets/screenshots/post_detail.avif)

<p align="center">
  <img src="./assets/screenshots/ios_post_list.avif" alt="The post list in the iOS app" width="300">
  <img src="./assets/screenshots/ios_post_detail.avif" alt="A post in the iOS app" width="300">
</p>

## Quick start

Stationary runs as one container. It does not bundle its stores, so you need:

- PostgreSQL with the `vector` (pgvector 0.8 or later), `pg_trgm` and `unaccent` extensions
- Redis
- S3-compatible storage (Cloudflare R2, AWS S3, MinIO, …)
- A [Resend](https://resend.com) API key, for verification and password-reset email

```bash
git clone https://github.com/stariverr/stationary.git
cd stationary
cp .env.example .env    # fill in DB_URL, REDIS_URL, AUTH_SECRET, SECRETS_ENCRYPTION_KEY, S3_*, RESEND_*
docker compose build
docker compose run --rm --entrypoint bun stationary --aot-program-file /app/server/db/migrate.aot
docker compose up -d
```

Open `http://localhost:4000` and create an account. After every upgrade, run the migration command again before `docker compose up -d`.

Behind a reverse proxy, a CDN or Cloudflare, and to reach local AI models, read [deployment.md](./docs/deployment.md): it covers `CLIENT_IP_HEADER`, `ALLOWED_PRIVATE_CIDRS`, the Kubernetes chart and the other settings that need a decision.

## Importing content

Stationary does not scrape platforms itself. A sync client (a browser extension, a script, an exporter) reads what you saved and sends it to the public API with an API token created in the app's settings:

```http
POST /api/v1/post/sync
Authorization: Bearer st_...
```

Each request carries up to 100 posts with their media and source URLs; the server stores the records at once and downloads the files in the background. The payload, identity rules and compatibility promise are in [external_api.contract.md](./docs/external_api.contract.md). You can also upload files directly in the app.

## Documentation

| Read                                                        | For                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------- |
| [deployment.md](./docs/deployment.md)                       | Running Stationary with Docker Compose or Kubernetes    |
| [external_api.contract.md](./docs/external_api.contract.md) | Writing a sync client                                   |
| [docs/README.md](./docs/README.md)                          | Architecture and design documents, indexed by code area |
| [AGENTS.md](./AGENTS.md)                                    | Working on the code: layout, commands and rules         |

## Development

```bash
bun install
cp apps/server/.env.example apps/server/.env    # and apps/web/.env.example to apps/web/.env
bun run --cwd apps/server db:migrate
bun run dev    # server on 9400, web on 4000
```

The repository is a Bun workspace: `apps/server` (Bun, Hono, Drizzle), `apps/web` (Nuxt, Vue 3, Tailwind CSS v4) and `apps/flutter`. `apps/apple`, a native SwiftUI client, is paused and does not follow server changes. [AGENTS.md](./AGENTS.md) has the commands, tests and conventions.

## License

Private repository. All rights reserved.
