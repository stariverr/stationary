# syntax=docker/dockerfile:1

# Build web artifacts (plain JS) on the builder's own platform; bun crashes under emulation.
FROM --platform=$BUILDPLATFORM oven/bun:1.5.0-alpine AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml .npmrc ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/markdown/package.json packages/markdown/package.json

RUN --mount=type=cache,id=stationary-bun,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# 1. Build Web
COPY packages/markdown packages/markdown
COPY apps/web/package.json apps/web/tsconfig.json apps/web/components.json apps/web/nuxt.config.ts ./apps/web/
COPY apps/web/app ./apps/web/app
COPY apps/web/public ./apps/web/public
COPY apps/web/i18n ./apps/web/i18n
WORKDIR /app/apps/web
ENV NODE_ENV=production
ENV NITRO_PRESET=bun
RUN bun run build

# Compile Nuxt/Nitro server entry with Bun AOT on the target platform (machine code is arch-specific).
# Temporary workaround: override globalThis.__nitro_main__ so Nitro reads public/ from disk instead of
# file:///$bunfs/root/. Remove once Nitro supports configurable public asset paths or native bun compile.
FROM oven/bun:1.5.0-alpine AS web-aot
WORKDIR /app/web/.output/server
COPY --from=build /app/apps/web/.output/server ./
RUN printf '%s\n' \
    'import "./index.mjs";' \
    'import { resolve } from "node:path";' \
    'import { pathToFileURL } from "node:url";' \
    'const webRoot = process.env.STATIONARY_WEB_ROOT || resolve(process.cwd(), "web/.output");' \
    'globalThis.__nitro_main__ = pathToFileURL(resolve(webRoot, "server/index.mjs")).href;' \
    > _aot-entry.mjs && \
    bun compile _aot-entry.mjs --no-compile-runtime --outfile /app/index.aot

# 2. Build Server with Bun AOT on the target platform (machine code is arch-specific)
FROM oven/bun:1.5.0-alpine AS server-build
WORKDIR /app
COPY package.json bun.lock bunfig.toml .npmrc ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/markdown/package.json packages/markdown/package.json

RUN --mount=type=cache,id=stationary-bun,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

COPY packages/markdown packages/markdown
COPY apps/server/tsconfig.json apps/server/tsconfig.json
COPY apps/server/src apps/server/src
WORKDIR /app/apps/server
RUN bun run build && \
    bun -e 'const pkg = await Bun.file("/app/apps/server/node_modules/@napi-rs/image/package.json").json(); await Bun.write("/tmp/napi-image.version", pkg.version);'

# Native runtime dependencies kept external by `bun compile` (version pinned from bun.lock)
FROM oven/bun:1.5.0-alpine AS server-deps
WORKDIR /app
COPY --from=server-build /tmp/napi-image.version /tmp/napi-image.version
RUN bun add --no-save "@napi-rs/image@$(cat /tmp/napi-image.version)"

# K8s target 1: lightweight Nuxt SSR runner
FROM oven/bun:1.5.0-alpine AS web-release
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV STATIONARY_WEB_ROOT=/app/web/.output

COPY --from=build --chown=bun:bun /app/apps/web/.output/public /app/web/.output/public
COPY --from=web-aot --chown=bun:bun /app/index.aot /app/web/.output/server/index.aot
USER bun

EXPOSE 3000
ENTRYPOINT [ "bun", "--aot-program-file", "/app/web/.output/server/index.aot" ]

# K8s target 2: Bun API / Worker / Migration runner
FROM oven/bun:1.5.0-alpine AS server-release
WORKDIR /app
ENV NODE_ENV=production
ENV DRIZZLE_MIGRATIONS_DIR=/app/server/drizzle

USER root
RUN apk add --no-cache ffmpeg imagemagick imagemagick-heic imagemagick-jxl
USER bun

COPY --from=server-build --chown=bun:bun /app/apps/server/dist /app/server
COPY --chown=bun:bun apps/server/drizzle /app/server/drizzle
COPY --from=server-deps --chown=bun:bun /app/node_modules /app/node_modules

EXPOSE 9400
ENTRYPOINT [ "bun", "--aot-program-file", "/app/server/index.aot" ]

# Default release stage: unified runner for single-host Docker Compose (with Caddy)
FROM oven/bun:1.5.0-alpine AS release
WORKDIR /app
ENV NODE_ENV=production
ENV DRIZZLE_MIGRATIONS_DIR=/app/server/drizzle
ENV STATIONARY_WEB_ROOT=/app/web/.output

# Install Caddy for single-port reverse proxy and FFmpeg / ImageMagick for media processing
USER root
RUN apk add --no-cache caddy ffmpeg imagemagick imagemagick-heic imagemagick-jxl
USER bun

# Copy compiled Server and Web artifacts, native addons, Caddy configuration, and process entrypoint
COPY --from=server-build --chown=bun:bun /app/apps/server/dist /app/server
COPY --chown=bun:bun apps/server/drizzle /app/server/drizzle
COPY --from=server-deps --chown=bun:bun /app/node_modules /app/node_modules
COPY --from=build --chown=bun:bun /app/apps/web/.output/public /app/web/.output/public
COPY --from=web-aot --chown=bun:bun /app/index.aot /app/web/.output/server/index.aot
COPY --chown=bun:bun docker/Caddyfile /app/Caddyfile
COPY --chown=bun:bun docker/entrypoint.ts /app/entrypoint.ts

EXPOSE 4000
ENTRYPOINT [ "bun", "run", "/app/entrypoint.ts" ]
