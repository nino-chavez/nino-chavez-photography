# Embeddings and similarity search

Use this guide to find the current search implementation and test its embedding functions. The reader is a developer working on gallery search; the schema and source files remain authoritative.

## Two vector spaces

| Purpose | Column | Model through OpenRouter | Write / query functions |
| --- | --- | --- | --- |
| Text query to image | `photo_metadata.image_embedding` | `google/gemini-embedding-2`, 768 dimensions | `embedImage` / `embedImageQuery` |
| Caption to caption | `photo_metadata.embedding` | `openai/text-embedding-3-large`, 768 dimensions | `embedText` |

Both spaces are implemented in `src/lib/ai/embeddings.ts`. A vector must be compared with vectors from the same model and space; equal dimensions alone do not make them compatible. Album ingest (`scripts/ingest-album.ts`) writes both vectors. See `ENRICHMENT_WORKFLOW.md` for the ingest workflow and `blueprint/decisions/0006-vision-prompt-v2-and-image-vector-search.md` for the search evaluation and its limitations.

## Database functions

The authoritative definitions are in `supabase/schema.sql`.

`match_photos_hybrid(query_embedding, match_count = 24, match_threshold = 0.15, p_sport, p_category, p_play_type, p_album_key, p_date_from, p_date_to, p_album_keys)` ranks `image_embedding` by cosine similarity and returns `photo_id`, `image_key` and `similarity`, nearest first.

- Every filter applies while the index is scanned, so a narrow filter still returns up to `match_count` photos. The function body sets `hnsw.iterative_scan = relaxed_order` for the search and puts the caller's value back after it. That setting keeps the HNSW scan going until enough rows meet the filters (or `hnsw.max_scan_tuples`, 20,000, is reached). It cannot sit in a `SET` clause on the function: a role that is not a superuser may not name it there before pgvector's library is loaded, and the migration role is not one.
- Relaxed order can return rows slightly out of order, so the final query sorts on `distance + 0`. A plain `ORDER BY distance` does not sort on Postgres 17, which takes the inner query's order as already given ([pgvector#862](https://github.com/pgvector/pgvector/issues/862)).
- `p_album_keys` is a set of albums, which is how the division and level filters arrive. `NULL` means any album; an empty array means none.
- Rows with null `sharpness` never match. Rows in unlisted albums are hidden from anon and authenticated callers by the `photo_metadata` row policy; a `service_role` caller sees them.
- Each call is planned with its own arguments (`plan_cache_mode = force_custom_plan`), so a small album set is answered from the album index instead of a long vector scan.

`find_similar_photos(target_photo_id, limit_count = 10, min_similarity = 0.5)` compares the target photo's caption `embedding` with other caption embeddings. It returns `photo_id`, `image_key`, `sport_type`, `photo_category` and `similarity`. It does not filter `sharpness`.

Cosine similarity is `1 - (stored_vector <=> query_vector)`. The search box and the chat both go through `$lib/search/photo-match`, which passes `match_threshold` 0.2; photo-to-photo search passes 0.3 to `find_similar_photos`. The image-search evaluation found true matches around 0.30–0.48: 0.2 is a floor below those scores, not a relevance boundary, and the small evaluation does not establish a production-calibrated threshold. See decision 0006 before changing it.

## Using the results

Use `photo_id` to fetch the returned photos and restore the function's ordering after the fetch (`readPhotosInOrder` in `$lib/search/photo-match`). `image_key` is a camera file name that repeats across albums and must not be used as a photo identifier. Apply the gallery's unlisted-album exclusion and filter `sharpness IS NOT NULL` when loading results. `photo-match.ts` says which parts of a search filter and which only rank.

## Query and test

For text-to-image search, call `embedImageQuery` with the query and the server-side `OPENROUTER_API_KEY`, then pass its vector to `match_photos_hybrid`. The function returns `null` on missing credentials, empty input, transport failure, or an unexpected vector size; handle that result before calling the database. The app's `embedSearchQuery` wraps it for Explore search, and the chat route uses it directly. Do not embed a text query with `embedText` for the image space.

Run the existing tests from the repository root:

```bash
npm run embeddings:test
npm run search-box:test
npm run chat:photos:test
```

The embedding tests check request shape, model, dimensions, and failure handling with mocked network responses. The search-box and chat tests run the app's search code against an in-memory stand-in for the database. None of them verifies live OpenRouter credentials, the database functions, result relevance, or production data. To investigate those, follow the app's search path and check the deployed schema and permissions separately. The server gallery client uses the anon key and row-level security; privileged clients must also exclude unlisted albums explicitly.
