-- match_photos_hybrid returns its matches nearest first again.
--
-- 20261215120000 scans with hnsw.iterative_scan = relaxed_order, which can return rows slightly
-- out of order, and sorts them again outside the MATERIALIZED CTE. Postgres 17 skips that sort:
-- it takes the CTE's ORDER BY as the order of its output. Measured 2026-12-15 on live data after
-- that migration: 4 of 7 test searches came back with 2 or 3 photos ahead of closer ones (for
-- "dramatic lighting" with the College level, 0.3626 before 0.3664). Sorting on distance + 0 is an
-- expression the CTE's order does not cover, so the sort runs. The pgvector maintainer gives this
-- fix for Postgres 17 and later: https://github.com/pgvector/pgvector/issues/862
--
-- Only the final ORDER BY changes. The arguments, the settings and the grants stay as they are.

BEGIN;

CREATE OR REPLACE FUNCTION public.match_photos_hybrid(
  query_embedding public.vector,
  match_count integer DEFAULT 24,
  match_threshold double precision DEFAULT 0.15,
  p_sport text DEFAULT NULL,
  p_category text DEFAULT NULL,
  p_play_type text DEFAULT NULL,
  p_album_key text DEFAULT NULL,
  p_date_from timestamp without time zone DEFAULT NULL,
  p_date_to timestamp without time zone DEFAULT NULL,
  p_album_keys text[] DEFAULT NULL
) RETURNS TABLE(photo_id text, image_key text, similarity double precision)
  LANGUAGE plpgsql
  SET search_path TO 'public'
  SET plan_cache_mode TO 'force_custom_plan'
AS $$
DECLARE
  previous_scan text := current_setting('hnsw.iterative_scan', true);
BEGIN
  PERFORM set_config('hnsw.iterative_scan', 'relaxed_order', true);
  RETURN QUERY
  WITH nearest AS MATERIALIZED (
    SELECT pm.photo_id, pm.image_key, pm.image_embedding <=> query_embedding AS distance
    FROM public.photo_metadata pm
    WHERE pm.image_embedding IS NOT NULL
      AND pm.sharpness IS NOT NULL
      AND (p_sport      IS NULL OR pm.sport_type     = p_sport)
      AND (p_category   IS NULL OR pm.photo_category = p_category)
      AND (p_play_type  IS NULL OR pm.play_type      = p_play_type)
      AND (p_album_key  IS NULL OR pm.album_key      = p_album_key)
      AND (p_album_keys IS NULL OR pm.album_key      = ANY (p_album_keys))
      AND (p_date_from  IS NULL OR pm.photo_date    >= p_date_from)
      AND (p_date_to    IS NULL OR pm.photo_date    <= p_date_to)
    ORDER BY distance
    LIMIT match_count
  )
  SELECT n.photo_id::text, n.image_key::text, (1 - n.distance)::double precision
  FROM nearest n
  WHERE 1 - n.distance >= match_threshold
  ORDER BY n.distance + 0;
  PERFORM set_config('hnsw.iterative_scan', coalesce(previous_scan, 'off'), true);
END;
$$;

COMMIT;
