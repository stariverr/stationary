# Search and AI enrichment

> [简体中文](./search.zh-Hans.md)

How Stationary finds media: keyword search that works without any AI, and, when a library binds AI models, image descriptions, text and image embeddings and an optional reranker, fused into one ranked list.

- **Governs**: `apps/server/src/features/ai` (`search.ts`, `search-document.ts`, `describe-pipeline.ts`, `index-pipeline.ts`, `embed-pipeline.ts`, `embedding-spaces.ts`, `coverage.ts`, `resolver.ts`, `bindings.ts`, `errors.ts`, `image-source.ts`, `providers/`), `api/search.ts`, `api/ai.ts`, and the AI settings in `apps/web/app/components/settings`.
- **Read before**: changing what is indexed, the search query, a provider adapter, the embedding model switch, or the AI settings.
- **Not covered**: how the AI pipelines are scheduled, retried and rate limited ([job_queue.md](job_queue.md)); the preview images AI reads ([media.md](media.md) "Previews").

## Channels

```text
keyword match (always)
+ text semantic search   (when a text embedding model is bound)
+ visual semantic search (when an image embedding model is bound)
→ Reciprocal Rank Fusion, deduplicated by media
→ optional rerank of the top 50
```

Search returns media. A post's title, description and tags are part of each of its media's search document, so searching media also searches their posts.

| Channel         | Input                        | Best at                                                                     |
| --------------- | ---------------------------- | --------------------------------------------------------------------------- |
| Keyword         | The search document          | Exact names, brands, identifiers, mixed CJK and Latin text, author names    |
| Text semantic   | The search document's vector | Paraphrases, concepts, synonyms, other languages                            |
| Visual semantic | The large preview's vector   | Style, mood, colour, composition; a multimodal model takes text queries too |

Fusion gives each result `weight / (60 + rank)` per channel, with weights 1.0, 1.0 and 1.2 (visual slightly favoured). Each semantic channel drops matches farther than the model's `matchDistance` (`text` for text-to-text, `image` for text-to-image), editable on the model without re-embedding. When a rerank model is bound, the top 50 fused candidates are reordered against their search document text through a Cohere-style `/rerank`; the rest keep their fused order. Results carry `matched_details` (which channels matched, the rerank score), and clients word the explanation in the viewer's language.

## Access before ranking

Every channel filters by library before it ranks:

1. Resolve the libraries the caller may see (and the API token's scope).
2. Apply that boundary inside the keyword query and inside both vector queries.
3. Join the canonical `media` (and `post`) rows and check `library_id`, `delete_status = 'ACTIVE'` and `recycle_time IS NULL` again.
4. Only then fuse and rerank.

Derived tables carry their own `library_id` for fast filtering, but canonical rows decide visibility, so a stale derived row can never leak a result. Fusion never merges unauthorized candidates to filter them afterwards.

## What is stored

| Table                     | One row per                    | Holds                                                                                                                                                                                                                   |
| ------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `asset_search_document`   | Media                          | `title` (media title, else the post's), `content`, filter columns `source` and `media_type`, `content_hash`, and the folded copies used by keyword search                                                               |
| `asset_ai_metadata`       | Media                          | The image description: caption, tags, objects, colours, styles, scene, OCR text; the `model`, `prompt_version` and `language` it was made with; `input_hash`; the last failure with `error_kind` and `error_input_hash` |
| `asset_embedding`         | Media × embedding space × role | The `halfvec` vector, its `dimension`, the hash of its input (`content_hash`, `source_file_id`), the last failure with `error_kind` and `error_input_hash`                                                              |
| `library_embedding_space` | Library × role × status        | Which space a library writes and searches for `textEmbedding` and `imageEmbedding`                                                                                                                                      |

- **The search document is not an AI feature.** `ai.index` writes it for every media whether or not the library has AI, from media and post titles and descriptions (a Markdown post description as its plain text, so its syntax neither matches nor shows: [content_model.zh-Hans.md](content_model.zh-Hans.md) "3.6 富文本正文与正文插图"), post and media tags with their aliases, and the stored description's scene, caption and OCR text when one exists. Values are plain lines without labels: a label such as `Title:` would make every document match "title". A failed description never withholds the document.
- **One description per media.** A description in another language is regenerated. One from another model or an older prompt version is kept: switching the describe model or raising `IMAGE_METADATA_PROMPT_VERSION` only affects new content until the user chooses "Update descriptions", which re-describes everything not made by the current model and version. A re-description keeps the old result until the new one replaces it. Descriptions are written in the library's `ai_language`; OCR keeps the original text.
- **One vector per media, space and role.** A new input replaces the vector in place. Until then the previous vector keeps serving search.
- **Descriptions are bounded.** `maxOutputTokens` is the smaller of the model's limit and 4096; caption, scene and OCR are cut to a length, and tag-like lists are deduplicated and capped after generation, because strict structured output rejects length keywords in the schema.

The pipelines that fill these tables (`ai.describe`, `ai.index`, `ai.text:<space>`, `ai.image:<space>`), their batching, failures and rate limits are in [job_queue.md](job_queue.md) "Pipelines".

## Embedding spaces

Vectors from different models, versions, dimensions, input templates or task prefixes live in different spaces, and comparing them is meaningless even when the dimensions match. Every vector carries an `embedding_space_id` computed from the model definition as `{modelName}:{dimension}:{taskPrefixType|plain}`, such as `gemini-embedding-2:768:gemini-asymmetric`. The id leaves out the provider connection: the same model served elsewhere produces comparable vectors, so moving it re-embeds nothing; only `model_id` on the space row changes.

| Status     | Meaning                                                                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACTIVE`   | Searched and written. One per library and role                                                                                                                                                     |
| `BUILDING` | Being filled after a model change; written alongside the ACTIVE space, not searched                                                                                                                |
| `RETIRED`  | The space a promotion replaced, kept 7 days, neither searched nor written. Choosing its model again turns it back into a BUILDING space that only catches up on what changed. At most one per role |

A BUILDING space is promoted when its queues are empty, failed vectors are at most 5% of finished ones, and it holds at least 95% as many vectors as the ACTIVE space (`assessBuildingSpace`). Otherwise it stays BUILDING and the AI status reports it `blocked` (`too_many_failures` or `low_coverage`); "Continue processing" retries failures and scans the library again. Search therefore never goes dark during a switch, and a wrong key on the new model cannot delete the old vectors.

## Vector storage

- One dimensionless `halfvec` column, checked by `CHECK (vector_dims(embedding) = dimension)`. Adapters check the returned length before inserting. `halfvec` halves storage and raises the HNSW limit to 4000 dimensions.
- HNSW needs a fixed dimension, so there is one partial expression index per supported dimension (`EMBEDDING_DIMENSIONS`: 256, 384, 512, 768, 1024, 1536, 2048, 2560, 3072). Models may use only these; larger native outputs are shortened through MRL.

    ```sql
    CREATE INDEX asset_emb_hnsw_1024 ON asset_embedding
    USING hnsw ((embedding::halfvec(1024)) halfvec_cosine_ops)
    WHERE dimension = 1024;
    ```

- Queries cast to the same literal dimension, filter on it, order by distance with `LIMIT` and apply the distance cut-off afterwards. Space, role and library filters run during the scan with `hnsw.iterative_scan = relaxed_order` (pgvector 0.8 or later).
- Required extensions: `vector`, `pg_trgm`, `unaccent`.

## Keyword search

Supported today: Chinese, Japanese, English, German. The keyword channel is for **exact recall**; synonyms, sentences and cross-language queries belong to the semantic channels, so the text embedding model should be multilingual.

**Store the original text, segment only the query, match substrings.** Every segment is a substring of the query, so a segmentation mistake only widens the match and never recalls less than the whole query would. Documents are never tokenized, so there is no index-side dictionary and changing the segmenter never rebuilds data.

1. **Folding**, one expression in code (`searchFold`) used for both stored columns and query patterns: NFKC (`ＩＰＨＯＮＥ１５` → `iphone15`, `ｶﾀｶﾅ` → `カタカナ`), lowercase, `ß` → `ss`. Diacritics are kept so `Bar` does not match `Bär`. `title` and `content` keep the original text for embeddings and reranking; the folded copies are stored generated columns (`folded_title`, `folded_content`) with GIN trigram indexes.
2. **Query segmentation**: split on whitespace; English and German stop there. Segments with Han or kana go through `Intl.Segmenter`, then adjacent single Han characters are joined back (ICU splits `赛博朋克` into characters) and lone hiragana particles (`の`, `は`, `が`) are dropped. Every segment must appear in the title or the content (`%` and `_` escaped).
3. **Ranking**, so fusion ranks mean something: the title contains the whole query; number of whole-word matches (`\m…\M`, so `art` ranks above `start`; no effect for Chinese and Japanese); number of terms in the title; the content contains the whole query; creation time.

Queries filter on both `asset_search_document.library_id` (to limit the scan) and `media.library_id` (the authority). Stored folded columns instead of expression indexes: when a term is common or two characters long, the query scans the library and computes sort keys for every match, and expression indexes rerun `normalize()` per row. On one library of 200,000 documents the worst case went from 1.3–2.4 s to 0.13–0.26 s; selective terms stay under 10 ms. The cost is about twice the text storage.

Known limits: terms under three characters (most two-character Chinese words) cannot use trigram indexes and scan the library; hiragana and katakana are not interchangeable; other Latin diacritics and scripts such as Thai are not handled.

| Upgrade, only when its trigger is hit                                                                     | Trigger                                                                            |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pg_bigm`                                                                                                 | Two-character queries become noticeably slow                                       |
| jieba for Chinese, Lindera or kuromoji for Japanese, surface forms only, inside the segmentation function | More queries that ICU plus the joining rule handles poorly                         |
| ParadeDB `pg_search` (BM25)                                                                               | Long documents (OCR, transcripts, PDF text) and a Postgres image under our control |
| Meilisearch for the keyword channel only, Postgres staying the source of truth                            | Search-as-you-type and typo tolerance become requirements                          |

## Degradation

When an AI channel should take part but cannot (its model cannot be resolved, the call fails, times out or is throttled), search still returns the other channels and lists `{ channel, reason }` in `degraded`: `channel` is `text_semantic`, `visual_semantic`, `rerank`, or `ai` when the library's AI configuration cannot be loaded; `reason` is the error kind (`CONFIGURATION`, `AUTHENTICATION`, `THROTTLED`, `TIMEOUT` and so on). The web shows "results may be incomplete" above the results. Search-time AI calls (query vectors, rerank) time out after 10 seconds. Query vectors are cached per space and query for 10 minutes, and rerank scores by a hash of model, query and document, so paging repeats neither.

`total` is the number of fused candidates (each channel contributes at most 100), not a database-wide count; `hasMore` drives paging.

## Providers and models

- A provider is a connection (template, base URL, encrypted key); a model belongs to a provider and declares its capabilities; a library binds a model per role: `describe`, `textEmbedding`, `imageEmbedding`, `rerank`. Credentials follow the library owner ([ownership_and_teams.md](ownership_and_teams.md)).
- Adapters exist for Gemini, DashScope, OpenAI-compatible endpoints (with Cohere-style `/rerank`), llama.cpp and vLLM. Each wire protocol is one adapter; the image embedding protocols of Voyage, Cohere and SGLang/Jina are not supported yet.
- **A describe model must support JSON schema output.** Binding a new model runs `probeModel`; any failed check returns 400 with the reason, so no binding is saved that would only fail at run time.
- **Images sent to models.** Each model declares the `image/*` types it accepts. An accepted file within 1536 px and 4 MB is sent unchanged; anything else is EXIF-rotated, shrunk to 1536 px and transcoded to an accepted JPEG or WebP (PNG as a last resort) when the bundled decoder can read it. No provider accepts JXL today, and the bundled decoder reads AVIF but not JXL, so a JXL source only reaches models that declare `image/jxl`. Previews are AVIF of at most 1440 px, so a model declaring `image/avif` gets them without conversion. Adapters that fetch URLs themselves (llama.cpp, vLLM) receive a one-hour presigned URL when the file qualifies; the model server must reach `S3_ENDPOINT`.
- Every URL fetched on a user's behalf (custom provider endpoints included) is checked by the address guard; private networks need `ALLOWED_PRIVATE_CIDRS` ([deployment.md](deployment.md)).

## Coverage and settings

Settings summarize AI per media, not per pipeline (`coverage.ts`). A media is covered when everything that applies is ready in the spaces search reads: the text vector (unless it has no text), and, for media with an image, a description in the library's language and the image vector. Uncovered media are `unprocessable` when the failure belongs to the media (`INVALID_REQUEST`, `UNSUPPORTED`, `NO_SOURCE`; a retry cannot fix it), `failed` for provider-side failures (key, quota, availability, model), and `missing` otherwise. Only `failed` and `missing` offer "Continue processing", so a broken image cannot keep the button on screen. The numbers link to the media list filtered by `ai_coverage`. Coverage reads every media of the library, so it is computed when settings open and when work ends; while work runs, settings poll a lighter progress endpoint.

## Why it is this way

- **Three channels, not one.** Multimodal vectors map visual descriptions to images but miss exact names and source text; text vectors catch paraphrases but not mood or colour; keywords catch identifiers vectors miss. Fusion by rank needs no score calibration between them.
- **Keyword search needs no AI.** Self-hosters without a provider still get full keyword search, and indexing does not wait on a model.
- **Substring matching over tokenization.** No per-document language configuration, no dictionary to keep in step with the index, and a segmenter change never rebuilds data.
- **Spaces make model switches safe.** Writing old and new spaces side by side, with coverage thresholds and a retired copy, keeps search working and a bad key reversible.
- **Strict structured output instead of a JSON-mode fallback.** A second parsing path, uneven model quality and runtime-only failures are worse than refusing an endpoint that cannot do JSON schema at binding time.

## Rejected alternatives

| Alternative                                   | Why not                                                                                     |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `tsvector` full-text search                   | Needs a language per document; the default parser does not segment Chinese                  |
| Sparse vectors (SPLADE) for keywords          | The keyword channel would depend on AI configuration                                        |
| Elasticsearch or Typesense                    | Too costly to operate for self-hosting                                                      |
| Comparing vectors across spaces of equal size | Different models' vectors are not comparable                                                |
| Promoting a new space once its queue drains   | A wrong key fails every row, drains the queue, and would replace and delete working vectors |
| Field labels in the search document           | Every document would match words like "title"                                               |
| Falling back to JSON mode for describe models | A second parse path and failures that only show at run time                                 |
| Vectors per post                              | Redundant with media vectors that already include the post's text                           |
