-- 20261210120000 recreated find_similar_photos, and DROP removed its comment. Restate it for the
-- photo_id argument.
COMMENT ON FUNCTION public.find_similar_photos(text, integer, double precision) IS 'Find similar photos by photo_id with secure search_path';
