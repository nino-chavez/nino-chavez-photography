# Embeddings and similarity search

Use this guide to find the current search implementation and test its embedding functions. The reader is a developer working on gallery search; the schema and source files remain authoritative.

## Two vector spaces

| Purpose | Column | Model through OpenRouter | Write / query functions |
| --- | --- | --- | --- |
| Text query to image | `photo_metadata.image_embedding` | `google/gemini-embedding-2`, 768 dimensions | `embedImage` / `embedImageQuery` |
| Caption to caption | `photo_metadata.embedding` | `openai/text-embedding-3-large`, 768 dimensions | `embedText` |

Both spaces are implemented in `src/lib/ai/embeddings.ts`. A vector must be compared with vectors from the same model and space; equal dimensions alone do not make them compatible. Album ingest writes both vectors. See `ENRICHMENT_WORKFLOW.md` for the ingest workflow and `blueprint/decisions/0006-vision-prompt-v2-and-image-vector-search.md` for the search evaluation and its limitations.

## RPCs and thresholds

The authoritative definitions are in `supabase/schema.sql`:

- `match_photos(query_embedding, match_threshold = 0.25, match_count = 10)` ranks `image_embedding` by cosine similarity. It returns `photo_id`, `image_key`, `sport_type`, `photo_category`, `play_type`, and `similarity`.
- `match_photos_hybrid(query_embedding, match_count = 24, match_threshold = 0.15, p_sport = null, p_category = null, p_play_type = null, p_album_key = null, p_date_from = null, p_date_to = null)` ranks the same image space after applying optional filters and excluding rows with null `sharpness`. It returns `photo_id`, `image_key`, and `similarity`.
- `find_similar_photos(target_photo_id, limit_count = 10, min_similarity = 0.5)` compares the target photo's caption `embedding` with other caption embeddings. It returns `photo_id`, `image_key`, `sport_type`, `photo_category`, and `similarity`.

Cosine similarity is `1 - (stored_vector <=> query_vector)`; results are ordered by nearest vector. Explore search passes 0.25 to `match_photos`, while the planner uses the hybrid default of 0.15. Chat passes 0.2 to `match_photos`; photo-to-photo search passes 0.3 to `find_similar_photos`. These values serve different paths and spaces. The image-search evaluation found true matches around 0.30–0.48: 0.25 is a floor below those scores, not a relevance boundary, and the small evaluation does not establish a production-calibrated threshold. See decision 0006 before changing it.

Use `photo_id` to fetch the returned photos and restore the RPC's ordering after the fetch. `image_key` is a camera filename that can repeat across albums and must not be used as a photo identifier. Apply the gallery's unlisted-album exclusion and filter `sharpness IS NOT NULL` when loading results; `match_photos` and `find_similar_photos` do not themselves enforce that filter. Follow `searchPhotos` and `findSimilarPhotos` in `src/lib/supabase/server.ts` for the current access and fallback behavior.

## Query and test

For text-to-image search, call `embedImageQuery` with the query and the server-side `OPENROUTER_API_KEY`, then pass its vector to `match_photos` or `match_photos_hybrid`. The function returns `null` on missing credentials, empty input, transport failure, or an unexpected vector size; handle that result before calling an RPC. The app's `embedSearchQuery` wraps it for Explore search, and the chat route uses it directly. Do not embed a text query with `embedText` for an image-space RPC.

Run the existing embedding tests from the repository root:

```bash
npm run embeddings:test
```

These tests check request shape, model, dimensions, and failure handling with mocked network responses. They do not verify live OpenRouter credentials, database RPCs, result relevance, or production data. To investigate those, follow the app's search path and check the deployed schema and permissions separately. The server gallery client uses the anon key and row-level security; privileged clients must also exclude unlisted albums explicitly.
