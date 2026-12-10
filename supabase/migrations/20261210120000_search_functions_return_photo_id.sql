-- Search functions name each match by photo_id.
--
-- match_photos, match_photos_hybrid and find_similar_photos returned only image_key, and the app
-- loaded the matching photos by it. image_key is a camera file name and repeats across albums
-- (226 names shared between public albums on 2026-12-09), so a match in one album could load and
-- show a different album's photo with the same name.
--
-- match_photos and match_photos_hybrid gain a photo_id column and keep image_key, so the app
-- version deployed before this migration keeps working until the new one ships.
-- find_similar_photos takes the source photo by photo_id: an image_key named several photos, and
-- the old body read whichever one came first and skipped every photo sharing its name. The app's
-- call to the old signature fails into its attribute fallback until the new app deploys.
--
-- Bodies, thresholds, volatility and search_path are unchanged apart from the photo_id column.
-- A return-type or argument-name change needs DROP; DROP removes the grants, so they are
-- restated to match production (EXECUTE for PUBLIC by default, plus anon, authenticated and
-- service_role).

BEGIN;

DROP FUNCTION public.match_photos(public.vector, double precision, integer);

CREATE FUNCTION public.match_photos(
  query_embedding public.vector,
  match_threshold double precision DEFAULT 0.25,
  match_count integer DEFAULT 10
) RETURNS TABLE(photo_id text, image_key text, sport_type text, photo_category text, play_type text, similarity double precision)
  LANGUAGE plpgsql
  SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
  SELECT pm.photo_id::text, pm.image_key::text, pm.sport_type::text, pm.photo_category::text, pm.play_type::text,
         (1 - (pm.image_embedding <=> query_embedding))::double precision AS similarity
  FROM public.photo_metadata pm
  WHERE pm.image_embedding IS NOT NULL
    AND 1 - (pm.image_embedding <=> query_embedding) >= match_threshold
  ORDER BY pm.image_embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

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
  p_date_to timestamp without time zone DEFAULT NULL
) RETURNS TABLE(photo_id text, image_key text, similarity double precision)
  LANGUAGE plpgsql
  SET search_path TO 'public'
AS $$
BEGIN
  RETURN QUERY
  SELECT pm.photo_id::text, pm.image_key::text,
         (1 - (pm.image_embedding <=> query_embedding))::double precision AS similarity
  FROM public.photo_metadata pm
  WHERE pm.image_embedding IS NOT NULL
    AND pm.sharpness IS NOT NULL
    AND (p_sport     IS NULL OR pm.sport_type     = p_sport)
    AND (p_category  IS NULL OR pm.photo_category  = p_category)
    AND (p_play_type IS NULL OR pm.play_type       = p_play_type)
    AND (p_album_key IS NULL OR pm.album_key       = p_album_key)
    AND (p_date_from IS NULL OR pm.photo_date      >= p_date_from)
    AND (p_date_to   IS NULL OR pm.photo_date      <= p_date_to)
    AND (1 - (pm.image_embedding <=> query_embedding)) >= match_threshold
  ORDER BY pm.image_embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

DROP FUNCTION public.find_similar_photos(text, integer, double precision);

CREATE FUNCTION public.find_similar_photos(
  target_photo_id text,
  limit_count integer DEFAULT 10,
  min_similarity double precision DEFAULT 0.5
) RETURNS TABLE(photo_id text, image_key text, sport_type text, photo_category text, similarity double precision)
  LANGUAGE plpgsql
  SET search_path TO 'public'
AS $$
DECLARE
  target_embedding public.vector(768);
BEGIN
  SELECT pm.embedding INTO target_embedding
  FROM public.photo_metadata pm
  WHERE pm.photo_id = target_photo_id;

  IF target_embedding IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    pm.photo_id::text,
    pm.image_key::text,
    pm.sport_type::text,
    pm.photo_category::text,
    (1 - (pm.embedding <=> target_embedding))::double precision AS similarity
  FROM public.photo_metadata pm
  WHERE pm.photo_id <> target_photo_id
    AND pm.embedding IS NOT NULL
    AND 1 - (pm.embedding <=> target_embedding) >= min_similarity
  ORDER BY pm.embedding <=> target_embedding
  LIMIT limit_count;
END;
$$;

GRANT EXECUTE ON FUNCTION public.match_photos(public.vector, double precision, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.match_photos_hybrid(public.vector, integer, double precision, text, text, text, text, timestamp without time zone, timestamp without time zone) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.find_similar_photos(text, integer, double precision) TO anon, authenticated, service_role;

COMMIT;
