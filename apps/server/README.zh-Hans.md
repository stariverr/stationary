# 服务端

> 本文译自英文原文 [README.md](./README.md)，内容以英文为准。

HTTP API 和后台 worker，基于 Bun、Hono 和 Drizzle。元数据存在 PostgreSQL，文件存在 S3 兼容存储，下载、预览图和 AI 工作跑在 PostgreSQL 里的任务队列上。各部分怎么配合见 [architecture.md](../../docs/architecture.zh-Hans.md)；本文只讲在本地开发服务端。

## 目录

| 路径            | 内容                                                                         |
| --------------- | ---------------------------------------------------------------------------- |
| `src/api`       | 路由、请求 schema（`src/api/schemas`）和中间件；内部 API 和 `/api/v1`        |
| `src/features`  | 领域逻辑，每个领域一个目录（`ingest`、`media`、`playback`、`ai`、`post` 等） |
| `src/infra`     | 任务队列（`infra/queue`）和其他基础设施                                      |
| `src/db/schema` | Drizzle 表（`index.ts`）和关系（`relations.ts`）                             |
| `src/index.ts`  | HTTP 服务；`SERVER_ROLE=all`（默认）时同时运行 worker                        |
| `src/worker.ts` | 单独运行的 worker，给把它分开部署的环境用                                    |

## 命令

在 `apps/server` 下运行。仓库根目录的 `bun run dev` 会同时启动服务端和网页端。

```bash
bun run dev           # http://localhost:9400，改动后自动重载
bun run typecheck
bun run test:unit
bun run test:db       # 需要一套可以随便清空的 PostgreSQL 和 Redis（DB_URL、REDIS_URL）
bun run db:migrate    # 根据 schema 生成迁移并应用
bun run build         # 把服务、worker 和迁移程序打包到 ./dist
```

配置来自 `apps/server/.env`，从 [.env.example](./.env.example) 复制一份开始，需要做决定的那些见 [deployment.md](../../docs/deployment.zh-Hans.md)。

## 修改数据库

改 `src/db/schema/index.ts`，然后运行 `bun run db:migrate`。它运行 `drizzle-kit generate` 并应用新迁移。迁移只按名字比较索引，所以改了索引定义就要改名。表的规则（不建外键、每张表写明删除策略）见 [AGENTS.md](../../AGENTS.md) "Database" 和 [architecture.md](../../docs/architecture.zh-Hans.md) "数据库规则"。

## 后台工作

下载、头像、预览图和 AI 跑在 `src/infra/queue` 的 reconcile 队列上：写入方在自己的事务里调用 `markChanged`，每条流水线按对象的当前状态把产出补到最新。修改或新增流水线之前读 [job_queue.md](../../docs/job_queue.zh-Hans.md)。

## 对象存储

每个存储的文件在 `file` 表里有一行，key 由这一行的 id 决定，不可变：`v3/f/{id.slice(-2)}/{id}.{ext}`（`src/features/media/storage.ts` 的 `fileKey`）。写入后 key 不再改变；替换文件会新建一行。

## 鉴权

Better Auth 负责 `/api/auth/*`：邮箱和密码（8 到 20 个字符）、邮件验证码，以及 GitHub 和 Google 登录。`src/lib/auth/index.ts` 里的 hook 在创建账户时建好对应的 `user` 行。`authMiddleware` 在有会话时把会话和用户挂到请求上；`requireAuth` 在没有会话时返回 `1004`（UNAUTHORIZED）。

## API 参考

没有生成的 API 文档。`src/api` 里的路由和它们的 Valibot schema 就是参考；仓库外的调用方看 [external_api.contract.md](../../docs/external_api.contract.zh-Hans.md)。
