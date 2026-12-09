# Web client

> [简体中文](./README.zh-Hans.md)

The web client, on Nuxt with server-side rendering, Vue 3, Tailwind CSS v4 and TanStack Vue Query, in 12 languages. Before you change anything users see, read [DESIGN.md](../../DESIGN.md).

## Commands

Run from `apps/web`. The repository root's `bun run dev` starts the web client and the server together.

```bash
bun run dev       # http://localhost:4000
bun run test
bun run build
bun run preview   # serve the production build locally
```

## Layout

`srcDir` is `app/`:

| Path              | Contents                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `app/pages`       | Routes: media, posts, tags, trash, jobs, drafts, settings, sign-in pages                 |
| `app/components`  | Components, including the shadcn-vue based UI kit                                        |
| `app/queries`     | Vue Query queries and mutations per resource; cache keys in `keys.ts`                    |
| `app/stores`      | Pinia stores for client state that is not server data (current library, layout, sorting) |
| `app/composables` | Shared composition functions, including `useApi` and the URL filter helpers              |
| `app/plugins`     | The API client, Better Auth, Vue Query and Temporal setup                                |
| `i18n/locales`    | Translations; every string ships in all 12 locales                                       |

## Talking to the server

The browser calls one origin: `/api` reaches the server through the Nuxt dev proxy locally and through Caddy or the ingress in production. Server-side rendering calls the server directly at `runtimeConfig.apiBaseUrl`.

- `plugins/api.ts` creates `$api`, which holds the HTTP policy: base URL, `credentials: 'include'`, cookie forwarding during server-side rendering, and sign-out with a redirect to `/login` on any 401. `useApi` is its typed accessor.
- `plugins/auth.ts` creates the Better Auth client on the same `/api/auth/*` gateway. Change the API base only through `NUXT_PUBLIC_API_BASE_URL` and `NUXT_API_BASE_URL`.
- Server data goes through Vue Query (`app/queries`), not Pinia. List filters live in the URL query, which is their only source of truth.

## Styles

Tailwind CSS v4 through `@tailwindcss/vite`; tokens and configuration live in `app/assets/css/main.css`, not in a `tailwind.config.js`. The tokens, components and layout rules are in [DESIGN.md](../../DESIGN.md).
