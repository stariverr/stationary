# 网页端

> 本文译自英文原文 [README.md](./README.md)，内容以英文为准。

网页客户端，基于 Nuxt（服务端渲染）、Vue 3、Tailwind CSS v4 和 TanStack Vue Query，支持 12 种语言。改用户看得见的东西之前，先读 [DESIGN.md](../../DESIGN.md)。

## 命令

在 `apps/web` 下运行。仓库根目录的 `bun run dev` 会同时启动网页端和服务端。

```bash
bun run dev       # http://localhost:4000
bun run test
bun run build
bun run preview   # 在本地运行生产构建
```

## 目录

`srcDir` 是 `app/`：

| 路径              | 内容                                                              |
| ----------------- | ----------------------------------------------------------------- |
| `app/pages`       | 路由：媒体、帖子、标签、回收站、任务、草稿、设置、登录相关页面    |
| `app/components`  | 组件，包括基于 shadcn-vue 的 UI 组件                              |
| `app/queries`     | 按资源划分的 Vue Query 查询和变更；缓存 key 在 `keys.ts`          |
| `app/stores`      | Pinia store，只放不是服务端数据的客户端状态（当前库、布局、排序） |
| `app/composables` | 共享的组合函数，包括 `useApi` 和 URL 筛选工具                     |
| `app/plugins`     | 请求客户端、Better Auth、Vue Query 和 Temporal 的初始化           |
| `i18n/locales`    | 翻译；每个字符串都要有全部 12 种语言                              |

## 和服务端通信

浏览器只访问一个源：`/api` 在本地经过 Nuxt 的开发代理，在生产环境经过 Caddy 或 ingress 到达服务端。服务端渲染时直接访问 `runtimeConfig.apiBaseUrl`。

- `plugins/api.ts` 创建 `$api`，它负责 HTTP 策略：base URL、`credentials: 'include'`、服务端渲染时转发 cookie，以及遇到任何 401 时登出并跳转到 `/login`。`useApi` 是它的类型化访问入口。
- `plugins/auth.ts` 在同一个 `/api/auth/*` 网关上创建 Better Auth 客户端。API 地址只通过 `NUXT_PUBLIC_API_BASE_URL` 和 `NUXT_API_BASE_URL` 修改。
- 服务端数据走 Vue Query（`app/queries`），不走 Pinia。列表筛选条件放在 URL query 里，这是它们唯一的来源。

## 样式

Tailwind CSS v4，通过 `@tailwindcss/vite` 接入；token 和配置在 `app/assets/css/main.css` 里，没有 `tailwind.config.js`。token、组件和布局规则见 [DESIGN.md](../../DESIGN.md)。
