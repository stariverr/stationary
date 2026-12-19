# 部署

> 本文译自英文原文 [deployment.md](./deployment.md)，内容以英文为准。

怎么运行 Stationary：自托管用的单 Docker 镜像，以及 Kubernetes 用的 Helm chart。具体某台主机的操作手册不放在这个仓库里。

- **管辖范围**：`Dockerfile`、`docker-compose.yml`、`docker/`（`entrypoint.ts`、Caddy 配置）、`charts/stationary`、`.env.example`、`apps/server/src/global/env.ts`、`.github/workflows/release.yaml`。
- **什么时候读**：新增环境变量、进程或端口，修改镜像、chart 或发布流程之前。
- **不包括**：各进程做什么（[architecture.md](architecture.zh-Hans.md)），队列的调优（[job_queue.md](job_queue.zh-Hans.md) "运行时"）。

## 需要准备什么

| 服务                   | 说明                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| PostgreSQL（CI 用 18） | 扩展 `vector`（pgvector 0.8 及以上）、`pg_trgm` 和 `unaccent`。存放所有记录、任务队列和向量 |
| Redis                  | 限流、熔断和缓存；没有不能丢的东西                                                          |
| S3 兼容存储            | Cloudflare R2、AWS S3、MinIO 等。所有文件都在这里                                           |
| 邮件（Resend）         | 验证邮件和重置密码邮件                                                                      |

两种部署方式都不自带这些服务；用 `DB_URL`、`REDIS_URL` 和 `S3_*` 变量指向它们。

## Docker Compose

镜像由 `docker/entrypoint.ts`（PID 1）运行三个进程：4000 端口的 Caddy、3000 端口的 Nuxt，以及 9400 端口的服务端和它的队列 worker（`SERVER_ROLE=all`）。Caddy 把 `/api/*` 转给服务端，其余转给 Nuxt，所以整个应用是一个端口上的同一个源，没有 CORS。

```bash
cp .env.example .env    # 填写 DB_URL、REDIS_URL、AUTH_SECRET、SECRETS_ENCRYPTION_KEY、S3_*、RESEND_*
docker compose build
docker compose run --rm --entrypoint bun stationary --aot-program-file /app/server/db/migrate.aot
docker compose up -d
```

然后打开 `http://localhost:4000`。每次升级后，在 `up -d` 之前再运行一次迁移命令；服务端不会自己迁移。

- entrypoint 把停止信号转给子进程，并以服务端的退出码退出；`stop_grace_period: 30s` 给队列留出排空的时间。
- worker 的每日清理会删除过期的文件、遗留的上传、没人用的候选标签，以及帖子已经不在的图片；不需要外部的定时任务。

## Kubernetes

Helm chart（`charts/stationary`）运行：

| 工作负载         | 镜像                                  | 作用                                                        |
| ---------------- | ------------------------------------- | ----------------------------------------------------------- |
| `web`            | `ghcr.io/stariverr/stationary-web`    | 3000 端口的 Nuxt                                            |
| `server`         | `ghcr.io/stariverr/stationary-server` | 9400 端口的 API，`SERVER_ROLE=api`，worker 重启不会影响 API |
| `worker`         | `ghcr.io/stariverr/stationary-server` | `src/worker.ts`：队列和每日清理                             |
| `migrate`（Job） | `ghcr.io/stariverr/stationary-server` | 数据库迁移，在发布之前运行                                  |
| `HTTPRoute`      | —                                     | Gateway API：`/api` 到 `server:9400`，`/` 到 `web:3000`     |

密钥来自一个已有的 Secret（`existingSecretName`），比如由 Sealed Secrets 生成的。推送 `v*` 标签会运行 `.github/workflows/release.yaml`：检查和测试、构建两个镜像、把 chart 作为 OCI 制品推送（`oci://ghcr.io/stariverr/charts/stationary`），并给 Argo CD 对齐的 GitOps 仓库发送发布事件。

每个进程最多打开 `DB_POOL_MAX` 个连接（默认 10，chart 里是 5）。把每个工作负载的每个副本都算进数据库的连接上限，以及前面连接池的上限。前面有 PgBouncer 时需要设置 `ignore_startup_parameters`，因为超时设置是作为启动参数发送的。

## 需要决定的配置

| 变量                                  | 怎么设                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_SECRET`                         | 签名会话、cookie 和媒体 URL。`openssl rand -base64 32`。改了它所有人都会被登出                                                                                                                                                                                                                                                      |
| `SECRETS_ENCRYPTION_KEY`              | 加密存储的凭据，比如 AI 供应商的 key。丢了它，这些凭据就读不出来了                                                                                                                                                                                                                                                                  |
| `BETTER_AUTH_URL`、`TRUSTED_ORIGINS`  | 浏览器使用的源。在每个 OAuth 应用里登记 `<BETTER_AUTH_URL>/api/auth/callback/<provider>`                                                                                                                                                                                                                                            |
| `CDN_BASE_URL`                        | 客户端从哪里取文件：自定义域名或公开存储桶的地址                                                                                                                                                                                                                                                                                    |
| `CLIENT_IP_HEADER`                    | 边缘代理会用客户端 IP 覆盖的那个请求头，用于登录限流。Compose 设为 `x-real-ip`，由自带的 Caddy 填写。在 Cloudflare 后面时，如果只有 Cloudflare 能访问主机，用 `cf-connecting-ip`；否则给 Caddy 的 `trusted_proxies` 配上 Cloudflare 的地址段，并设 `client_ip_headers CF-Connecting-IP`。不设的话不信任任何请求头，按 IP 的限流关闭 |
| `ALLOWED_PRIVATE_CIDRS`               | 替用户抓取的 URL（导入、自定义 AI 端点）不能访问私有、回环、链路本地、CGNAT 和云元数据地址。列出 CIDR 来放行本地服务，比如 Ollama 或 NAS（`192.168.0.0/16`，直接在主机上运行时用 `127.0.0.0/8`）。S3、PostgreSQL 和 Redis 不受影响                                                                                                  |
| `SERVER_ROLE`                         | `all`（默认）在服务端进程里运行 worker；`api` 只提供 HTTP，另外单独运行 `src/worker.ts`                                                                                                                                                                                                                                             |
| `DB_STATEMENT_TIMEOUT_MS`             | 默认 120 秒；0 表示不限，用于一次性脚本                                                                                                                                                                                                                                                                                             |
| `TURNSTILE_*`、`GITHUB_*`、`GOOGLE_*` | 可选的人机验证和 OAuth 登录                                                                                                                                                                                                                                                                                                         |

## 为什么这样设计

- **一个镜像，一个端口。** 自托管的用户在数据库、Redis 和存储桶旁边运行一个容器；Caddy 省掉了 CORS 和第二个公开端口。
- **拆分的 chart。** 在 Kubernetes 上，API、web 和 worker 各自扩容、各自重启；worker 卡死重启不再连带 API。
- **有状态的服务放在外面。** 把 PostgreSQL 和 Redis 打进镜像，备份、升级和扩展就都成了镜像的问题；自托管的用户本来就在运行它们，或者使用托管服务。

## 否决的方案

| 方案                               | 为什么不用                                                      |
| ---------------------------------- | --------------------------------------------------------------- |
| Compose 里 web 和 API 分开两个端口 | 要配置 CORS，多两个公开入口，没有好处                           |
| 把 PostgreSQL 和 Redis 放进镜像    | 有状态的服务有自己的升级和备份需求；pgvector 的版本会被镜像锁死 |
| 在仓库里放具体主机的操作手册       | 它们描述的是某一台安装，随它变化，放在这里会过时                |
