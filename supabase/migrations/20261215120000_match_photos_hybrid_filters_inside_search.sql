-- Described photo searches apply every filter inside the vector search.
--
-- match_photos_hybrid ordered by the HNSW index on image_embedding. That index hands back
-- hnsw.ef_search candidates (40), and the filters ran on those 40, so a narrow filter kept only the
-- few that met it. Measured 2026-12-15 on the live site: "dramatic lighting" showed 8 photos with
-- the High school level filter, 5 with Club and 1 with College. Division and level resolve to a set
-- of albums and the function took one album, so the app filtered by that set afterwards, on the
-- same 40. Photos in unlisted albums took candidates too: the "Public read access" policy on
-- photo_metadata hides them from anon, and it is a filter on the same 40.
--
-- match_photos_hybrid:
--   - Scans with hnsw.iterative_scan = relaxed_order (pgvector 0.8.0). The index scan goes on until
--     match_count rows meet the filters and the row policy, or until it has visited
--     hnsw.max_scan_tuples (20,000) rows. Relaxed order can return rows slightly out of order, so
--     the scan sits in a MATERIALIZED CTE and the outer query sorts again. The similarity threshold
--     is outside the CTE: inside it, every row below the threshold would keep the scan going
--     (pgvector README, "Iterative Index Scans").
--     The body sets hnsw.iterative_scan and puts the previous value back after the search; a SET
--     clause on the function cannot hold it. Until pgvector's library is loaded in a session,
--     Postgres treats hnsw.iterative_scan as an unknown setting, and only a superuser may name an
--     unknown setting in a SET clause. The role that applies migrations, and the one that builds a
--     project from supabase/schema.sql, is not one: the first attempt to apply this migration
--     failed on 2026-12-15 with "permission denied to set parameter", and rolled back.
--   - Plans every call with its own arguments (plan_cache_mode = force_custom_plan). PL/pgSQL
--     otherwise moves to one generic plan after five calls, and a generic plan cannot see that an
--     album set is small: it scans the vector index for it. Measured 2026-12-15 on live data, read
--     only: the five photos of the smallest public album took 0.4 ms planned for that album and
--     108 ms through the vector index; the 198 middle-school photos 3.8 ms and 88 ms.
--   - Takes p_album_keys, a set of albums. NULL means any album; an empty array means none.
--   p_album_key stays and the new argument has a default, so the app version deployed before this
--   migration keeps working against it. The reverse does not hold: the app version that sends
--   p_album_keys gets "function not found" from the old function and drops the description. Apply
--   this migration, check the live search, then deploy that app version. The threshold, volatility
--   and search_path are unchanged.
--
-- match_photos is dropped. The app stopped calling it when the search box and the chat moved to
-- match_photos_hybrid; its last caller was scripts/test-similarity-search-db.ts, removed in the
-- same change. It skipped the sharpness filter and unlisted albums.
--
-- A changed argument list needs DROP, and DROP removes the grants, so they are restated to match
-- production (EXECUTE for PUBLIC by default, plus anon, authenticated and service_role).

BEGIN;

DROP FUNCTION public.match_photos(public.vector, double precision, integer);

DROP FUNCTION public.match_photos_hybrid(public.vector, integer, double precision, text, text, text, text, timestamp without time zone, timestamp without time zone);

CREATE FUNCTION public.match_photos_hybrid(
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
  ORDER BY n.distance;
  PERFORM set_config('hnsw.iterative_scan', coalesce(previous_scan, 'off'), true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.match_photos_hybrid(public.vector, integer, double precision, text, text, text, text, timestamp without time zone, timestamp without time zone, text[]) TO anon, authenticated, service_role;

COMMIT;
