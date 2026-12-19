# Documentation

> [简体中文](./README.zh-Hans.md)

The documents in this repository hold only what stays true as the code evolves: architecture, design rules, contracts and guides. How to write them, where they go and what belongs in Linear instead is in the "Documentation" section of [AGENTS.md](../AGENTS.md).

Before you change code, find its document in the tables below and read it. When you change behavior, change the document with it. Every topic document says what it governs, when to read it and what it leaves out, and ends with "Why it is this way" and "Rejected alternatives".

English is the source; `*.zh-Hans.md` files are Simplified Chinese translations. A document listed only as `.zh-Hans.md` has no English original yet.

## Start here

| Document                           | Contents                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| [AGENTS.md](../AGENTS.md)          | Repository layout, commands, global rules, server and web conventions                            |
| [architecture.md](architecture.md) | Processes and stores, the data model and identity, database rules, trash versus deletion, access |
| [deployment.md](deployment.md)     | Docker Compose, the Helm chart, and the settings that need a decision                            |

## Find the document for your code

| When you change                                                                                          | Read                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/ingest`, `sync`; `/api/v1/post/sync`; the `download` pipeline                                  | [ingest.md](ingest.md): how a sync is saved, source row state, error kinds, why a sync never undoes a user's fix                                                                                                                                                                       |
| anything under `/api/v1`                                                                                 | [external_api.contract.md](external_api.contract.md): the contract for callers outside this repository; keep it compatible                                                                                                                                                             |
| `features/media`, `playback`; previews, probing, the player                                              | [media.md](media.md): originals, covers, previews, audio and video streams, captions, lyrics, HLS and DASH, just-in-time packaging, Live Photos, support boundaries                                                                                                                    |
| `infra/queue` and any background pipeline                                                                | [job_queue.md](job_queue.md): the reconcile queue, leases and fencing, retries, rate limits, shutdown, and how to add a pipeline                                                                                                                                                       |
| `features/ai`, `api/search.ts`                                                                           | [search.md](search.md): keyword and semantic channels, search documents, embedding spaces, HNSW indexes, providers, coverage                                                                                                                                                           |
| `features/post`, `note`, `rating`, `tag`, `author`; `packages/markdown`; references, collections, access | [content_model.zh-Hans.md](content_model.zh-Hans.md): references, library moves, import rules, notes, annotations, ratings, collections, tags, members and visitors, private items, file access                                                                                        |
| `features/trash`, `cleanup`, any deletion                                                                | [architecture.md](architecture.md) "Lifecycle" for what runs today<br>[delete_engine.zh-Hans.md](delete_engine.zh-Hans.md): design of the unified deletion engine and `file_usage`; not built yet                                                                                      |
| `features/library`, `auth`; AI providers and other paid or credentialed resources                        | [ownership_and_teams.md](ownership_and_teams.md): ownership versus access, who holds credentials, plans for teams and visibility                                                                                                                                                       |
| `Dockerfile`, `docker/`, `charts/`, environment variables                                                | [deployment.md](deployment.md)                                                                                                                                                                                                                                                         |
| anything users see in `apps/web`                                                                         | [DESIGN.md](../DESIGN.md): tokens, components and layout rules<br>[apps/web/README.md](../apps/web/README.md): directory layout, API client, auth, Vue Query and i18n<br>[web_media_gestures.md](web_media_gestures.md): image/Live Photo zoom, pan, bounds, inertia and swipe handoff |
| local development of `apps/server`, migrations, object storage paths                                     | [apps/server/README.md](../apps/server/README.md)                                                                                                                                                                                                                                      |
