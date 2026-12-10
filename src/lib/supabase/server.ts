/**
 * Supabase Server Client for SvelteKit
 *
 * ⚠️ SERVER-SIDE ONLY - Never import this in browser code!
 *
 * This client uses the service role key for privileged operations:
 * - Bypasses Row Level Security (RLS)
 * - Can perform admin operations (create, update, delete)
 * - Used ONLY in +page.server.ts, +layout.server.ts, API routes
 *
 * Uses non-VITE environment variables (not exposed to browser)
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env as privateEnv } from '$env/dynamic/private';
import type { Photo, Video, PhotoFilterState } from '$types/photo';
import type { AlbumSettingsRow } from '$types/database';
import { cfImageUrl } from '$lib/utils/cloudflare-images';
import { monthWindow, addMonths, monthName } from '$lib/utils/month-window';
import { embedImageQuery } from '$lib/ai/embeddings';
import { videoOnlyRows } from '$lib/albums/listing';
import { rankPublicAlbums, type RankedAlbum } from '$lib/albums/latest';
import { planQuery, type QueryPlan } from '$lib/search/query-planner';
export { PHOTO_COLUMNS, PHOTO_DETAIL_COLUMNS, photoSelect } from '$lib/supabase/columns';
import { PHOTO_COLUMNS, PHOTOS_READ } from '$lib/supabase/columns';
import { createSupabaseAdminClient } from '$lib/supabase/server-ssr';

// Lazy service_role client for reading public MATERIALIZED VIEWS. Matviews carry no RLS and are
// REVOKE'd from anon (migration 20260624030000), so the anon `supabaseServer` cannot read them.
// NOTE: a matview's grants are flaky — recreating it (CREATE MATERIALIZED VIEW) lets Supabase
// default-privileges re-grant anon, while a plain REFRESH preserves the revoke. So whether anon can
// read a given matview drifts over time; ALL matview reads must go through service_role regardless.
// Exported so analytics helpers (popularity, covers) read their matviews the same way getProgramFacets
// does. Lazily created + cached so a missing key degrades gracefully (callers guard with try/catch).
let _matviewClient: SupabaseClient | null = null;
export function matviewClient(): SupabaseClient {
  if (!_matviewClient) _matviewClient = createSupabaseAdminClient();
  return _matviewClient;
}

// Server-side environment variables (NOT exposed to browser)
// In SvelteKit, we need to use import.meta.env even server-side
// but we can use non-VITE_ prefixed vars if we set them up in svelte.config.js

// Use fallback values during build to avoid build-time errors
// Variables will be validated at runtime when actually used
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co';
// supabaseServer DELIBERATELY uses the anon key, not service_role. photo_metadata RLS gates unlisted
// albums (migration 20260624040000), so the gallery read role MUST be anon for that gate to apply —
// a service_role client here would bypass RLS and re-leak private albums plus expose RLS-gated PII
// tables (players, photo_jersey_sightings, engagement_events). Writes / unlisted single-album reads
// use createSupabaseAdminClient() ($lib/supabase/server-ssr) explicitly instead.
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'placeholder-key';

// Validate environment variables are set (will warn but not throw during build)
if (!import.meta.env.VITE_SUPABASE_URL && import.meta.env.PROD) {
  console.error('[Server] Missing VITE_SUPABASE_URL environment variable. Please add it to Vercel.');
}

if (!import.meta.env.VITE_SUPABASE_ANON_KEY && import.meta.env.PROD) {
  console.error('[Server] Missing VITE_SUPABASE_ANON_KEY environment variable. Please add it to Vercel.');
}

/**
 * Transform database row to Photo type with Cloudflare Images URLs
 * Exported for use in other server-side loaders
 *
 * NOTE: the 6 vanity CATEGORICAL aesthetic fields (composition, time_of_day, lighting,
 * color_temperature, emotion, action_intensity) were removed from this mapping (cutover prep)
 * ahead of their schema DROP. The numeric quality sub-scores below STAY.
 */
export function transformPhotoRow(row: any): Photo {
  const imageUrl = cfImageUrl(row.cf_image_id, 'grid');
  const thumbnailUrl = cfImageUrl(row.cf_image_id, 'thumbnail');
  const originalUrl = cfImageUrl(row.cf_image_id, 'public');

  return {
    id: row.photo_id,
    image_key: row.image_key,
    album_key: row.album_key || undefined,
    cf_image_id: row.cf_image_id || undefined,
    hdr_web_available: !!row.hdr_web_available,
    image_url: imageUrl,
    thumbnail_url: thumbnailUrl,
    original_url: originalUrl,
    // ⚠️ `title` IS THE CAMERA FILENAME (a duplicate of `image_key` beside it), NOT reader text.
    // Same trap as video_metadata.title (#131). Anything a person or a crawler reads must come
    // from `caption` — which is present on all 21,743 processed photos — or be composed with
    // photoPageTitle/photoAltText ($lib/seo/photo-title). Printing this field shipped
    // alt="DSC05553" and aria-label="DSC05553. volleyball photo. candid" on every gallery card
    // (#140). Note the /photo/[id] loader sets `title` to the ALBUM NAME instead, so the field's
    // meaning depends on which loader built the row; check the source before you render it.
    //
    // It stays because the in-album search box matches on it (albums/[slug]/+page.svelte) — typing
    // a DSC number is a real way to find a frame you already know. `album_name` beside it is what
    // a reader-facing title should be composed from.
    title: row.image_key,
    album_name: row.album_name || undefined,
    caption: row.caption || '',
    alt_text: row.alt_text || undefined,
    keywords: [],
    created_at: row.photo_date || row.enriched_at || row.upload_date,
    // PHOTO_COLUMNS already selects both of these; they were being fetched and dropped on the
    // floor (#photo-api-gap, found by the social picker) — created_at's fallback chain above is
    // unchanged, these are the raw values alongside it.
    photo_date: row.photo_date || undefined,
    aspect_ratio: row.aspect_ratio ?? undefined,
    metadata: {
      album_key: row.album_key, // carried for album-scoped photo links (image_key is not unique)
      play_type: (row.play_type || null) as Photo['metadata']['play_type'],
      sport_type: row.sport_type,
      photo_category: row.photo_category,
      sharpness: row.sharpness ?? 0,
      composition_score: row.composition_score ?? 0,
      exposure_accuracy: row.exposure_accuracy ?? 0,
      emotional_impact: row.emotional_impact ?? 0,
      time_in_game: (row.time_in_game || undefined) as Photo['metadata']['time_in_game'],
      jersey_number: row.jersey_number || undefined,
      ai_provider: (row.ai_provider || 'gemini') as Photo['metadata']['ai_provider'],
      ai_cost: row.ai_cost ?? 0,
      enriched_at: row.enriched_at || new Date().toISOString(),
    },
  } as Photo;
}

// Gallery read client (anon key — RLS-gated; see note above). NOT a service_role client.
export const supabaseServer = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

export interface FetchPhotosOptions extends PhotoFilterState {
  limit?: number;
  offset?: number;
  sortBy?: 'quality' | 'newest' | 'oldest' | 'action' | 'capture';
  /** Inclusive photo_date lower/upper bounds (ISO). Used by the LLM-planner date filter. */
  dateFrom?: string;
  dateTo?: string;
}

/**
 * The one order every single-album view uses: the album page, its client-side "load more"
 * pages (/api/album-photos), and the share page. Pages are fetched separately and appended,
 * so these callers MUST agree or the accumulated list skips and repeats photos.
 *
 * 'capture' = the order the shutter fired. The previous 'newest' sorted by upload_date, which
 * is identical for every photo in an album, so image_key (the exported filename) decided the
 * order as TEXT: "acc-v-jca-06" landed after "-059" and "-100" after "-10", scattering one
 * match's photos across the grid (album Re7kho, 2026-09-25).
 */
export const ALBUM_PHOTO_SORT = 'capture' satisfies FetchPhotosOptions['sortBy'];

/**
 * Discover the distinct non-null values of a categorical column under the anon key.
 *
 * WHY this exists: the old GROUP BY queries went through exec_sql, which the security
 * lockdown revoked from the anon role — under anon in prod they failed into fallbacks.
 * A plain `.select(col)` to find distinct values silently caps at Supabase's 1000-row
 * default, so high-cardinality columns lose values. This pages with `.range()` until the
 * table is exhausted, so the distinct set is complete regardless of row count.
 *
 * Counts are computed separately via `{ count: 'exact', head: true }` head requests, which
 * never return rows and therefore never truncate. The pair (full distinct set + exact head
 * counts) reproduces a server-side GROUP BY exactly, anon-safe, with no exec_sql.
 */
async function distinctColumnValues(
  column: string,
  applyBaseFilters?: (q: any) => any
): Promise<string[]> {
  const seen = new Set<string>();
  const pageSize = 1000;
  let offset = 0;

  // Page until a short page signals end-of-table — no silent 1000-row cap.
  for (;;) {
    let query = supabaseServer
      .from(PHOTOS_READ)
      .select(column)
      .not('sharpness', 'is', null)
      .not(column, 'is', null)
      .order(column, { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (applyBaseFilters) query = applyBaseFilters(query);

    const { data, error } = await query;
    if (error) {
      console.error(`[distinctColumnValues] Error paging ${column}:`, error.message);
      break;
    }
    if (!data || data.length === 0) break;

    for (const row of data as unknown as Array<Record<string, unknown>>) {
      const value = row[column];
      if (typeof value === 'string' && value.length > 0) seen.add(value);
    }

    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return Array.from(seen);
}

/**
 * Fetch photos from Supabase with optional filters (SERVER-SIDE)
 *
 * This function should ONLY be called from:
 * - +page.server.ts files
 * - +layout.server.ts files
 * - API route handlers
 *
 * Never call from browser components!
 */
// --- Unlisted-album privacy gate ------------------------------------------------
// Personal/private client albums (album_settings.visibility='unlisted') must not surface
// in PUBLIC DISCOVERY — browse, search, timeline, facet counts. They stay reachable via
// their direct share link (gated in albums/[slug]). Single-album views (a query filtered
// by albumKey) are NOT gated here — the caller is already scoped to one album.
let _unlistedCache: { keys: string[]; at: number } | null = null;
export async function getUnlistedAlbumKeys(): Promise<string[]> {
  if (_unlistedCache && Date.now() - _unlistedCache.at < 60_000) return _unlistedCache.keys;
  const { data, error } = await supabaseServer
    .from('album_settings')
    .select('album_key')
    .eq('visibility', 'unlisted');
  if (error) {
    console.error('[getUnlistedAlbumKeys]', error.message);
    return _unlistedCache?.keys ?? [];
  }
  const keys = (data ?? []).map((r: { album_key: string }) => r.album_key);
  _unlistedCache = { keys, at: Date.now() };
  return keys;
}
/**
 * Append a NOT-IN exclusion for unlisted album_keys. No-op when empty.
 *
 * Works on any query over a table with an `album_key` column — photo_metadata and the
 * `albums_summary` matview both qualify. Exported alongside getUnlistedAlbumKeys because
 * the public /api/ai/* endpoints read albums_summary through matviewClient(), which is
 * service_role and therefore bypasses RLS: they need the gate applied explicitly, and
 * they need THIS one rather than a private re-implementation.
 */
export function excludeUnlisted<T>(query: T, keys: string[]): T {
  if (!keys.length) return query;
  // @ts-expect-error supabase PostgrestFilterBuilder is chainable but not generically typed here
  return query.not('album_key', 'in', `(${keys.join(',')})`);
}

/** What the gallery publicly contains. Every surface that states a total reads this one. */
export interface GalleryTotals {
  /** Public albums — photo-bearing plus video-only. */
  albums: number;
  /** Clips in public albums, mixed or video-only. */
  videos: number;
  /** Public albums holding any video. */
  videoAlbums: number;
  /** Public albums holding ONLY video. */
  videoOnlyAlbums: number;
}

/**
 * The public album and video totals, computed once.
 *
 * Three surfaces state these numbers — /api/ai/stats, ai.txt, and the generated FAQ — and each
 * had its own count over albums_summary alone. That view has no row for an album holding only
 * videos, so all three answered 249 for a gallery with 251 public albums, and none of them had
 * a video figure at all for 481 clips. Two surfaces being fixed while the third kept the old
 * head count is how /faq would have ended up contradicting /api/ai/stats.
 *
 * Both views are matviews: anon is REVOKE'd, so these read through service_role and RLS does
 * not apply. The unlisted gate is therefore explicit, and the photo key set is filtered before
 * videoOnlyRows sees it so an unlisted album cannot be counted twice or read as video-only.
 */
export async function getPublicGalleryTotals(): Promise<GalleryTotals> {
  const [{ data: albumKeyRows }, { data: videoAlbumRows }, unlistedKeys] = await Promise.all([
    matviewClient().from('albums_summary').select('album_key'),
    matviewClient().from('videos_summary').select('album_key, video_count'),
    getUnlistedAlbumKeys()
  ]);
  const unlisted = new Set(unlistedKeys);
  const photoAlbumKeys = new Set(
    ((albumKeyRows ?? []) as { album_key: string }[])
      .map((r) => r.album_key)
      .filter((k) => !unlisted.has(k))
  );
  const videoRows = (
    (videoAlbumRows ?? []) as { album_key: string; video_count: number | string | null }[]
  ).filter((v) => !unlisted.has(v.album_key));

  const videoOnly = videoOnlyRows(videoRows, photoAlbumKeys, unlisted);
  return {
    albums: photoAlbumKeys.size + videoOnly.length,
    videos: videoRows.reduce((sum, v) => sum + (Number(v.video_count) || 0), 0),
    videoAlbums: videoRows.length,
    videoOnlyAlbums: videoOnly.length
  };
}

/**
 * The answer to "what are the public albums, newest first?", with "the read failed" as a
 * distinct case from "there are genuinely none" — same shape as `AlbumSettingsResult` above,
 * and for the same reason: a caller that folds a failed read into `[]` cannot tell "no public
 * gallery exists" from "the database didn't answer", and the two need different responses
 * (a 503 vs. a real 404, an "unavailable" banner vs. an empty-state message).
 */
export type RankedAlbumsResult = { ok: true; albums: RankedAlbum[] } | { ok: false };

/**
 * Every public album, newest first — the read behind `/latest`, `/api/latest`,
 * `/api/galleries/recent`, and `/photography/links`. Pure ranking lives in
 * `$lib/albums/latest` (`rankPublicAlbums`); this is the one place that fetches the tables it
 * needs and calls it, so all four callers agree by construction.
 *
 * `albums_summary` / `videos_summary` are matviews (anon REVOKE'd — service_role via
 * matviewClient()), so the unlisted gate is NOT automatic here; `album_settings` and `albums`
 * are read through the anon client, both publicly readable (`album_settings`'s grant is
 * column-level — 20260730030000 + 20260926140000 for `published_at`; `albums` has an
 * unconditional `USING (true)` SELECT policy — 20260608020000).
 *
 * `albums_summary` has no row for a video-only album (it's derived purely from
 * `photo_metadata`), so a video-only publish could never become "latest" without also reading
 * `videos_summary` and reducing it to the video-ONLY subset — `videoOnlyRows`, the exact
 * function `buildAlbumListing`/`getPublicGalleryTotals` already use, reused here rather than
 * re-implemented so a mixed photo+video album is never double-counted.
 */
export async function getRankedPublicAlbums(): Promise<RankedAlbumsResult> {
  const [
    { data: candidates, error: candidatesError },
    { data: videoRows, error: videoError },
    { data: settings, error: settingsError },
    { data: albumDates, error: albumDatesError }
  ] = await Promise.all([
    matviewClient()
      .from('albums_summary')
      .select('album_key, album_name, cover_cf_image_id, photo_count, latest_photo_date'),
    matviewClient()
      .from('videos_summary')
      .select('album_key, album_name, cover_thumbnail_url, video_count, latest_video_date'),
    supabaseServer.from('album_settings').select('album_key, visibility, published_at'),
    // Authoritative event date (Codex review, PR #146): albums_summary/videos_summary only ever
    // derive a CAPTURE date from photo_metadata/videos — `albums.event_date` is the operator-set
    // or ingest-derived-once value rankPublicAlbums prefers, falling back to capture date only
    // when this is null.
    supabaseServer.from('albums').select('album_key, event_date')
  ]);

  if (candidatesError || videoError || settingsError || albumDatesError) {
    console.error(
      '[getRankedPublicAlbums]',
      candidatesError ?? videoError ?? settingsError ?? albumDatesError
    );
    return { ok: false };
  }

  const photoAlbumKeys = new Set((candidates ?? []).map((c: { album_key: string }) => c.album_key));
  const unlistedKeys = new Set(
    (settings ?? [])
      .filter((s: { visibility: string }) => s.visibility === 'unlisted')
      .map((s: { album_key: string }) => s.album_key)
  );
  const videoOnlyCandidates = videoOnlyRows(videoRows ?? [], photoAlbumKeys, unlistedKeys);

  return {
    ok: true,
    albums: rankPublicAlbums({
      candidates: candidates ?? [],
      videoCandidates: videoOnlyCandidates,
      settings: (settings ?? []) as { album_key: string; visibility: 'public' | 'unlisted'; published_at: string | null }[],
      albumDates: albumDates ?? []
    })
  };
}

export async function fetchPhotos(
  options?: FetchPhotosOptions,
  // Single-album reads of UNLISTED albums (share flow) must pass a service_role client, since
  // photo_metadata RLS gates unlisted rows from the anon `supabaseServer`. Defaults to anon.
  client: SupabaseClient = supabaseServer
): Promise<Photo[]> {
  const { limit = 24, offset = 0, sortBy = 'newest', dateFrom, dateTo, ...filters } = options || {};

  console.log('[fetchPhotos] Query params:', { limit, offset, sortBy, filters });

  let query = client
    .from(PHOTOS_READ)
    .select(PHOTO_COLUMNS)
    .not('sharpness', 'is', null); // Only show enriched photos

  // Privacy: exclude unlisted albums from cross-album discovery (not single-album views).
  if (!filters?.albumKey) query = excludeUnlisted(query, await getUnlistedAlbumKeys());

  // CRITICAL: Apply filters BEFORE sorting for better index usage
  // This reduces the dataset that needs to be sorted

  // Action filters (apply first - most selective)
  if (filters?.sportType) {
    query = query.eq('sport_type', filters.sportType);
  }

  if (filters?.photoCategory) {
    query = query.eq('photo_category', filters.photoCategory);
  }

  if (filters?.playTypes && filters.playTypes.length > 0) {
    query = query.in('play_type', filters.playTypes);
  }

  // Context filters
  if (filters?.albumKey) {
    query = query.eq('album_key', filters.albumKey);
  }

  // Facet filter (division/level → set of album_keys). Empty array = no matching albums → no rows.
  if (filters?.albumKeys) {
    query = query.in('album_key', filters.albumKeys.length ? filters.albumKeys : ['__none__']);
  }

  if (filters?.jerseyNumber !== undefined) {
    query = query.eq('jersey_number', filters.jerseyNumber);
  }

  // Date-range filter (capture date) — drives "last summer" / "2024" style queries from the planner.
  if (dateFrom) query = query.gte('photo_date', dateFrom);
  if (dateTo) query = query.lte('photo_date', dateTo);

  // Apply sorting AFTER filters (work on smaller dataset)
  switch (sortBy) {
    case 'quality':
      // "Best Photos": rank by the weighted quality blend (sharpness .35 / composition .30 /
      // emotional .25 / exposure .10), stored as the generated `quality_score` column — not
      // emotional_impact alone (which ignored sharpness/composition). upload_date breaks ties.
      query = query.order('quality_score', { ascending: false, nullsFirst: false }).order('upload_date', { ascending: false });
      break;
    case 'newest':
      // Use upload_date, then image_key for deterministic ordering within same-date albums
      query = query.order('upload_date', { ascending: false }).order('image_key', { ascending: true });
      break;
    case 'oldest':
      query = query.order('upload_date', { ascending: true }).order('image_key', { ascending: true });
      break;
    case 'capture':
      // EXIF capture time (ingest falls back to the upload date when a file has none), then
      // image_key so same-second burst frames keep a stable order across pages.
      query = query.order('photo_date', { ascending: true }).order('image_key', { ascending: true });
      break;
    case 'action':
      // Sort by play type (alphabetical grouping), then by emotional_impact for deterministic ordering
      query = query.order('play_type', { ascending: true, nullsFirst: false }).order('emotional_impact', { ascending: false });
      break;
  }

  // Apply pagination (AFTER sorting and filtering)
  query = query.range(offset, offset + limit - 1);

  const queryStart = Date.now();
  const { data, error } = await query;
  const queryTime = Date.now() - queryStart;

  if (error) {
    console.error('[Supabase Server] Error fetching photos:', {
      error,
      query: { limit, offset, sortBy, filters },
      queryTime: `${queryTime}ms`
    });

    // Provide helpful error messages
    if (error.code === '57014') {
      // Fallback: If quality sort times out (likely due to missing index), try newest
      if (sortBy === 'quality') {
        console.warn('[Supabase Server] Quality sort timed out, falling back to newest sort');
        return fetchPhotos({ ...options, sortBy: 'newest' }, client);
      }
      throw new Error('Database query timeout - try adding filters to narrow your search');
    }

    throw new Error(`Failed to fetch photos: ${error.message}`);
  }

  console.log(`[fetchPhotos] Query completed in ${queryTime}ms, returned ${data?.length || 0} photos`);

  // Map photo_metadata to Photo type (two-bucket model)
  const photos: Photo[] = (data || []).map(transformPhotoRow);

  return photos;
}

/**
 * Resolve free-text terms against team entities (SERVER-SIDE).
 *
 * Team identity lives in `teams`/`team_aliases`/`album_teams` (backfilled from album names by
 * scripts/extract-album-entities.ts), so official names people actually type resolve even when
 * no album string contains them — "lewis university" → Lewis University → its 8 albums, though
 * every album says just "Lewis". An alias matches only when EVERY one of its words appears in
 * the query (so "aurora university" does NOT match the query "lewis university"). Multiple
 * matched teams prefer the matchup (albums featuring ALL of them), falling back to the union.
 */
async function resolveTeamAlbums(
  terms: string[]
): Promise<{ albumKeys: string[]; teamNames: string[]; leftoverTerms: string[] } | null> {
  const words = terms.map((t) => t.toLowerCase().replace(/[^a-z0-9'’.\-–]/g, '')).filter((w) => w.length >= 2);
  if (words.length === 0) return null;

  // Candidate pull: aliases containing any query word (the table is small); exact word-set
  // containment is decided locally so ILIKE overmatch can't produce false teams.
  const orExpr = words.slice(0, 5)
    .map((w) => `alias.ilike.%${w.replace(/[%_]/g, (c) => `\\${c}`)}%`)
    .join(',');
  const { data: candidates, error } = await supabaseServer
    .from('team_aliases')
    .select('alias, team_id, teams(name)')
    .or(orExpr)
    .limit(200);
  if (error || !candidates || candidates.length === 0) {
    if (error) console.error('[resolveTeamAlbums] alias lookup:', error.message);
    return null;
  }

  const wordSet = new Set(words);
  const byTeam = new Map<string, { name: string; consumed: Set<string> }>();
  for (const c of candidates) {
    const aliasWords = c.alias.split(' ');
    if (!aliasWords.every((w: string) => wordSet.has(w))) continue;
    const teamName = (Array.isArray(c.teams) ? c.teams[0]?.name : (c.teams as any)?.name) ?? c.alias;
    const entry = byTeam.get(c.team_id) ?? { name: teamName, consumed: new Set<string>() };
    for (const w of aliasWords) entry.consumed.add(w);
    byTeam.set(c.team_id, entry);
  }
  if (byTeam.size === 0) return null;

  const teamIds = [...byTeam.keys()];
  const { data: links, error: linkError } = await supabaseServer
    .from('album_teams')
    .select('album_key, team_id')
    .in('team_id', teamIds);
  if (linkError || !links || links.length === 0) return null;

  const keysByTeam = new Map<string, Set<string>>();
  for (const l of links) {
    if (!keysByTeam.has(l.team_id)) keysByTeam.set(l.team_id, new Set());
    keysByTeam.get(l.team_id)!.add(l.album_key);
  }
  const allKeys = [...new Set(links.map((l) => l.album_key))];
  let albumKeys = allKeys;
  if (teamIds.length > 1) {
    const matchup = allKeys.filter((k) => teamIds.every((t) => keysByTeam.get(t)?.has(k)));
    if (matchup.length > 0) albumKeys = matchup;
  }

  const consumed = new Set([...byTeam.values()].flatMap((t) => [...t.consumed]));
  const leftoverTerms = terms.filter((t) => !consumed.has(t.toLowerCase().replace(/[^a-z0-9'’.\-–]/g, '')));
  return { albumKeys, teamNames: [...byTeam.values()].map((t) => t.name), leftoverTerms };
}

/**
 * Find photos by EVENT/TEAM/SCHOOL name (SERVER-SIDE).
 *
 * The find-my-photos primary path: people search the name of an event, team, or school
 * ("msoe", "lewis", "krush") — strings that live in `album_name`, NOT in captions. The
 * semantic/embedding path matches visual caption content, so it can never satisfy these
 * queries (and is dead in prod when OPENROUTER_API_KEY is absent). Each term is AND'd as an
 * `album_name ILIKE %term%` so "msoe aurora" still matches "MSOE vs Aurora - Mar 21"
 * regardless of order. Any structured filters (sport, category, …) are layered on top.
 */
export async function fetchPhotosByAlbumName(
  terms: string[],
  filters: Partial<PhotoFilterState> = {},
  options: {
    limit?: number; offset?: number; sortBy?: FetchPhotosOptions['sortBy'];
    /** Albums resolved via team_aliases (see resolveTeamAlbums). UNION semantics: these WIDEN
     * the ILIKE match rather than replace it, so entity resolution can only add results. */
    teamAlbums?: { albumKeys: string[]; leftoverTerms: string[] };
  } = {}
): Promise<{ photos: Photo[]; totalCount: number }> {
  const { limit = 24, offset = 0, sortBy = 'quality', teamAlbums } = options;
  const cleanTerms = terms.map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 5);
  if (cleanTerms.length === 0 && !teamAlbums) return { photos: [], totalCount: 0 };

  // Each term must match at the START of a word (Postgres `\y` word boundary, case-insensitive
  // `imatch`), not anywhere inside one. A substring ILIKE sent "block at the net" to the one album
  // whose name contains "Be·net" (185 photos, all of "2025 BVB Benet vs DGN") and never reached the
  // semantic path; word-start matching leaves every real name query's count unchanged (measured
  // live: benet 185, lewis 926, aurora 705, 630 1338, msoe 59) and "net" at 0. A prefix still
  // matches ("tiger" finds "Tigers"). Regex metacharacters are escaped, and PostgREST syntax chars
  // (, ( )) are stripped because these terms are embedded in a .or() expression.
  const wordStart = (t: string) =>
    `\\y${t.replace(/[(),]/g, '').replace(/[.*+?^${}|[\]\\]/g, '\\$&')}`;

  const unlisted = await getUnlistedAlbumKeys(); // privacy: name search must not surface private albums
  const applyFilters = (q: any) => {
    q = q.not('sharpness', 'is', null);
    q = excludeUnlisted(q, unlisted);
    // UNION of the three ways a name query can hit — each branch only ever widens results:
    //   1. album_name carries every term ("msoe aurora" → "MSOE vs Aurora - Mar 21")
    //   2. visible_text carries every term ("sikora" → frames where the jersey-back surname is
    //      legible; flattened lowercase projection backfilled for ALL rows by
    //      scripts/backfill-visible-text.ts, trigram-indexed)
    //   3. team-entity resolution ("lewis university" → the Lewis album set), leftover terms
    //      matching album_name OR in-frame text within that set ("lewis sikora")
    const branches: string[] = [];
    if (cleanTerms.length > 0) {
      branches.push(`and(${cleanTerms.map((t) => `album_name.imatch.${wordStart(t)}`).join(',')})`);
      branches.push(`and(${cleanTerms.map((t) => `visible_text_flat.imatch.${wordStart(t)}`).join(',')})`);
    }
    if (teamAlbums && teamAlbums.albumKeys.length > 0) {
      const teamParts = [`album_key.in.(${teamAlbums.albumKeys.join(',')})`]
        .concat(teamAlbums.leftoverTerms.map(
          (t) => `or(album_name.imatch.${wordStart(t)},visible_text_flat.imatch.${wordStart(t)})`
        ));
      branches.push(teamParts.length > 1 ? `and(${teamParts.join(',')})` : teamParts[0]);
    }
    if (branches.length > 0) q = q.or(branches.join(','));
    // Division/level facet chips resolve to an album_key set (getAlbumKeysByFacet) — AND it in
    // so it INTERSECTS every union branch. It was silently dropped on the search path (facets
    // only composed with browse), which reads as "the chip does nothing" now that the
    // level/division backfill made facets real. Same empty-set sentinel as fetchPhotos: an
    // empty facet set must yield zero results, not an unfiltered query.
    if (filters.albumKeys) q = q.in('album_key', filters.albumKeys.length ? filters.albumKeys : ['__none__']);
    if (filters.sportType) q = q.eq('sport_type', filters.sportType);
    if (filters.photoCategory) q = q.eq('photo_category', filters.photoCategory);
    if (filters.playTypes && filters.playTypes.length > 0) q = q.in('play_type', filters.playTypes);
    if (filters.jerseyNumber !== undefined) q = q.eq('jersey_number', filters.jerseyNumber);
    return q;
  };

  let rowsQuery = applyFilters(supabaseServer.from(PHOTOS_READ).select(PHOTO_COLUMNS));
  switch (sortBy) {
    case 'newest':
      rowsQuery = rowsQuery.order('upload_date', { ascending: false }).order('image_key', { ascending: true });
      break;
    case 'oldest':
      rowsQuery = rowsQuery.order('upload_date', { ascending: true }).order('image_key', { ascending: true });
      break;
    default:
      rowsQuery = rowsQuery.order('quality_score', { ascending: false, nullsFirst: false }).order('upload_date', { ascending: false });
  }
  rowsQuery = rowsQuery.range(offset, offset + limit - 1);

  const countQuery = applyFilters(
    supabaseServer.from(PHOTOS_READ).select('photo_id', { count: 'exact', head: true })
  );

  const [{ data, error }, { count, error: countError }] = await Promise.all([rowsQuery, countQuery]);
  if (error || countError) {
    console.error('[fetchPhotosByAlbumName] Error:', error?.message || countError?.message);
    return { photos: [], totalCount: 0 };
  }

  return { photos: (data || []).map(transformPhotoRow), totalCount: count || 0 };
}

/**
 * Resolve a division/level facet to the set of album_keys carrying it (SERVER-SIDE).
 * The columns live on `albums`; explore filters photos by the resulting key set. Returns [] when
 * no album matches (caller turns that into a no-results query, not an unfiltered one).
 */
/**
 * Jersey search (SERVER-SIDE): page + total in one shot, entirely through find_photos_by_jersey.
 *
 * `photo_jersey_sightings` is admin-only (RLS) — a direct SELECT for the count returns nothing under
 * the gallery's read role. The RPC is SECURITY DEFINER (its whole reason to exist) and is the only
 * reliable path; it also excludes unlisted albums and quality-ranks. It returns no count, so we fetch
 * the full deduped set once (one row per photo, all small fields) and slice the page in JS — accurate
 * count + page from a single call. Jersey result sets are bounded (~1.5k for the most-photographed
 * numbers), so this stays cheap.
 */
export async function searchByJersey(
  jersey: string,
  opts: { sport?: string; albumKey?: string; teamColor?: string; limit?: number; offset?: number } = {}
): Promise<{ photos: Photo[]; totalCount: number }> {
  const { sport, albumKey, teamColor, limit = 24, offset = 0 } = opts;
  // PostgREST caps each response at 1000 rows regardless of p_limit, so page in 1000-chunks to get
  // the true total. Jersey sets are bounded (~1.5k for the most-photographed numbers) → 1-2 calls.
  const PAGE = 1000;
  const all: Photo[] = [];
  for (let o = 0; ; o += PAGE) {
    const chunk = await findPhotosByJersey(jersey, { sport, albumKey, teamColor, limit: PAGE, offset: o });
    all.push(...chunk);
    if (chunk.length < PAGE) break;
  }
  return { photos: all.slice(offset, offset + limit), totalCount: all.length };
}

export async function getAlbumKeysByFacet(facet: { division?: string; level?: string }): Promise<string[]> {
  if (!facet.division && !facet.level) return [];
  let q = supabaseServer.from('albums').select('album_key');
  if (facet.division) q = q.eq('division', facet.division);
  if (facet.level) q = q.eq('level', facet.level);
  const { data, error } = await q;
  if (error) { console.error('[getAlbumKeysByFacet]', error.message); return []; }
  return (data ?? []).map((r: { album_key: string }) => r.album_key);
}

/**
 * "Find your club" facets (SERVER-SIDE) — the first consumer of the album-name enrichment.
 *
 * Programs are the recurring teams/events a returning visitor looks for by name — a mix of clubs
 * (630, VLA), a league/tournament org (KRUSH), a pro circuit (AVP), and schools (ACC). We derive them
 * from `album_name` (no schema dependency): each program's `query` drives the SAME album-name search
 * the explore page uses, so a chip and a typed search land identically. Counts exclude unlisted
 * (private) albums. Cached by the caller's page cache; cheap (one head request per program).
 */
export interface ProgramFacet { label: string; query: string; count: number; }
const PROGRAM_FACETS: Array<{ label: string; query: string; match: string }> = [
  { label: 'KRUSH', query: 'krush', match: 'krush' },
  { label: '630 Volleyball', query: '630', match: '630' },
  { label: 'VLA', query: 'vla', match: 'vla' },
  { label: 'AVP', query: 'avp', match: 'avp' },
  { label: 'Aurora Central Catholic', query: 'ACC', match: 'acc' },
  { label: 'Players Sports', query: 'players sports', match: 'players sport' },
  { label: 'TeamOne', query: 'teamone', match: 'teamone' },
];
export async function getProgramFacets(): Promise<ProgramFacet[]> {
  const unlisted = await getUnlistedAlbumKeys();
  const unlistedSet = new Set(unlisted);

  // Recent engagement per album (album_popularity), mapped to album names so we can attribute it to
  // each program via the same name match used for counts. albums_summary + album_popularity are
  // MATVIEWS → read via service_role (anon is REVOKE'd; reading via the anon supabaseServer silently
  // returned nothing, degrading this to photo-count-only ordering). Falls back to that degraded
  // ordering if the admin client is unavailable.
  let albumsData: Array<{ album_key: string; album_name: string }> = [];
  let popData: Array<{ album_key: string; trending_score: number }> = [];
  try {
    const admin = matviewClient();
    const [albumsRes, popRes] = await Promise.all([
      admin.from('albums_summary').select('album_key, album_name'),
      admin.from('album_popularity').select('album_key, trending_score')
    ]);
    albumsData = (albumsRes.data ?? []) as typeof albumsData;
    popData = (popRes.data ?? []) as typeof popData;
  } catch (e) {
    console.error('[getProgramFacets] matview read failed, ordering by photo count only:', (e as Error)?.message);
  }
  const popByKey = new Map<string, number>(
    popData.map((r) => [r.album_key, Number(r.trending_score) || 0])
  );
  const albums = albumsData.filter((a) => a.album_key && !unlistedSet.has(a.album_key));

  const facets = await Promise.all(
    PROGRAM_FACETS.map(async (p) => {
      const { count } = await excludeUnlisted(
        supabaseServer
          .from(PHOTOS_READ)
          .select('photo_id', { count: 'exact', head: true })
          .not('sharpness', 'is', null)
          .ilike('album_name', `%${p.match}%`),
        unlisted
      );
      const needle = p.match.toLowerCase();
      const engagement = albums
        .filter((a) => (a.album_name ?? '').toLowerCase().includes(needle))
        .reduce((sum, a) => sum + (popByKey.get(a.album_key) ?? 0), 0);
      return { label: p.label, query: p.query, count: count || 0, engagement };
    })
  );

  // Popularity-aware ordering: recent engagement first, photo volume as the
  // tiebreaker. During cold-start engagement is ~0 for all programs, so this
  // gracefully degrades to the prior photo-count order.
  return facets
    .filter((c) => c.count > 0)
    .sort((a, b) => b.engagement - a.engagement || b.count - a.count)
    .map(({ label, query, count }) => ({ label, query, count }));
}

/**
 * Get count of photos matching filters (SERVER-SIDE)
 */
export async function getPhotoCount(
  filters?: PhotoFilterState & { dateFrom?: string; dateTo?: string },
  // See fetchPhotos: pass a service_role client for single-album counts of unlisted (share) albums.
  client: SupabaseClient = supabaseServer
): Promise<number> {
  let query = client
    .from(PHOTOS_READ)
    .select('photo_id', { count: 'exact', head: true })
    .not('sharpness', 'is', null);

  // Apply same Bucket 1 filters as fetchPhotos
  if (filters?.playTypes && filters.playTypes.length > 0) {
    query = query.in('play_type', filters.playTypes);
  }

  if (filters?.sportType) {
    query = query.eq('sport_type', filters.sportType);
  }

  if (filters?.photoCategory) {
    query = query.eq('photo_category', filters.photoCategory);
  }

  if (filters?.jerseyNumber !== undefined) {
    query = query.eq('jersey_number', filters.jerseyNumber);
  }

  if (filters?.albumKey) {
    query = query.eq('album_key', filters.albumKey);
  }

  if (filters?.albumKeys) {
    query = query.in('album_key', filters.albumKeys.length ? filters.albumKeys : ['__none__']);
  }

  if (filters?.dateFrom) query = query.gte('photo_date', filters.dateFrom);
  if (filters?.dateTo) query = query.lte('photo_date', filters.dateTo);

  // Privacy: keep unlisted-album photos out of discovery counts (not single-album counts).
  if (!filters?.albumKey) query = excludeUnlisted(query, await getUnlistedAlbumKeys());

  const { count, error } = await query;

  if (error) {
    console.error('[Supabase Server] Error fetching count:', error);
    throw new Error(`Failed to fetch photo count: ${error.message}`);
  }

  return count || 0;
}

/**
 * Get sport distribution statistics (SERVER-SIDE)
 * Returns count and percentage for each sport type
 * Uses SQL aggregation for efficiency (no row limit issues)
 */
export async function getSportDistribution(): Promise<Array<{ name: string; count: number; percentage: number }>> {
  // Anon-safe replacement for the old exec_sql GROUP BY (revoked from anon → was failing in prod).
  // Discover every distinct sport via paged reads (no 1000-row truncation), then count each with an
  // exact head request. Excludes 'unknown', matching the original WHERE sport_type != 'unknown'.
  try {
    const sports = (await distinctColumnValues('sport_type')).filter((s) => s !== 'unknown');
    const unlisted = await getUnlistedAlbumKeys(); // privacy: keep private albums out of sport facet counts

    const counts = await Promise.all(
      sports.map(async (sport) => {
        const { count, error } = await excludeUnlisted(
          supabaseServer
            .from(PHOTOS_READ)
            .select('photo_id', { count: 'exact', head: true })
            .not('sharpness', 'is', null)
            .eq('sport_type', sport),
          unlisted
        );

        if (error) {
          console.error(`[getSportDistribution] Error counting sport ${sport}:`, error.message);
          return { name: sport, count: 0 };
        }
        return { name: sport, count: count || 0 };
      })
    );

    const withCounts = counts.filter((s) => s.count > 0);
    const total = withCounts.reduce((sum, s) => sum + s.count, 0);
    if (total === 0) return [];

    // Percentages over the included set — reproduces the original SUM(COUNT(*)) OVER () window.
    return withCounts
      .map((s) => ({
        name: s.name,
        count: s.count,
        percentage: parseFloat(((s.count / total) * 100).toFixed(1))
      }))
      .sort((a, b) => b.count - a.count);
  } catch (error) {
    console.error('[getSportDistribution] Critical error:', error);
    return [];
  }
}

/**
 * Get filter counts for all filter options (SERVER-SIDE)
 * Returns counts for each filter option while respecting currently active filters
 * This enables "smart" filtering where users can see how many results each option will return
 *
 * NOTE: the vanity CATEGORICAL dimensions (lighting, color_temperature, time_of_day,
 * composition, action_intensity) were removed (cutover prep) — their backing columns are
 * being DROPPED at the schema cutover.
 */
export interface FilterCounts {
  sports: Array<{ name: string; count: number }>;
  categories: Array<{ name: string; count: number }>;
  playTypes: Array<{ name: string; count: number }>;
}

/**
 * OPTIMIZED: Get filter counts using aggregation queries (GROUP BY)
 * Reduces database queries by counting all dimensions in a single round-trip.
 *
 * Performance improvements:
 * - Uses COUNT() with GROUP BY instead of individual queries
 * - Single query for all dimensions (UNION ALL)
 * - Respects current filters to show compatible counts
 * - No hardcoded filter values (uses actual data)
 */
export async function getFilterCounts(currentFilters?: PhotoFilterState): Promise<FilterCounts> {
  // Anon-safe facet counts. The old implementation used exec_sql (revoked from anon → failed in
  // prod) and string-interpolated filter values into SQL (injection risk). This counts each facet
  // value with typed `.eq()` / `.in()` queries — no exec_sql, no string interpolation into SQL.
  //
  // For each dimension we count its values while respecting the OTHER active filters (the dimension
  // being counted is excluded from its own WHERE so users still see sibling options). Distinct
  // values are discovered with paged reads (no 1000-row truncation); counts use exact head requests
  // (which never return rows, so never truncate).

  const unlisted = await getUnlistedAlbumKeys(); // privacy: facets must not count private-album photos

  // Apply the current filters to a query, skipping the dimension being counted.
  const applyCrossFilters = (q: any, fieldName: string) => {
    q = excludeUnlisted(q, unlisted);
    if (currentFilters?.sportType && fieldName !== 'sport_type') {
      q = q.eq('sport_type', currentFilters.sportType);
    }
    if (currentFilters?.photoCategory && fieldName !== 'photo_category') {
      q = q.eq('photo_category', currentFilters.photoCategory);
    }
    if (currentFilters?.playTypes && currentFilters.playTypes.length > 0 && fieldName !== 'play_type') {
      q = q.in('play_type', currentFilters.playTypes);
    }
    return q;
  };

  const getAggregatedCounts = async (
    fieldName: string
  ): Promise<Array<{ name: string; count: number }>> => {
    // Full distinct set for this dimension under the current cross-filters (paged, untruncated).
    const uniqueValues = await distinctColumnValues(fieldName, (q) => applyCrossFilters(q, fieldName));

    const counts = await Promise.all(
      uniqueValues.map(async (value) => {
        let countQuery = supabaseServer
          .from(PHOTOS_READ)
          .select('photo_id', { count: 'exact', head: true })
          .not('sharpness', 'is', null)
          .eq(fieldName, value);

        countQuery = applyCrossFilters(countQuery, fieldName);

        const { count } = await countQuery;
        return { name: value, count: count || 0 };
      })
    );

    return counts.filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
  };

  const [sportCounts, categoryCounts, playTypeCounts] = await Promise.all([
    getAggregatedCounts('sport_type'),
    getAggregatedCounts('photo_category'),
    getAggregatedCounts('play_type'),
  ]);

  return {
    sports: sportCounts,
    categories: categoryCounts,
    playTypes: playTypeCounts,
  };
}

/**
 * Get photo category distribution statistics (SERVER-SIDE)
 * Returns count and percentage for each category type
 * Uses SQL aggregation for efficiency (no row limit issues)
 */
export async function getCategoryDistribution(): Promise<Array<{ name: string; count: number; percentage: number }>> {
  // Anon-safe replacement for the old exec_sql GROUP BY (revoked from anon → was failing in prod).
  // Discover every distinct category via paged reads (no 1000-row truncation), then count each with
  // an exact head request. Uses the live distinct set instead of a hardcoded list so dynamically
  // present categories are not silently dropped — matching the original GROUP BY photo_category.
  try {
    const categories = await distinctColumnValues('photo_category');

    const counts = await Promise.all(
      categories.map(async (category) => {
        const { count, error } = await supabaseServer
          .from(PHOTOS_READ)
          .select('photo_id', { count: 'exact', head: true })
          .not('sharpness', 'is', null)
          .eq('photo_category', category);

        if (error) {
          console.error(`[getCategoryDistribution] Error counting category ${category}:`, error.message);
          return { name: category, count: 0 };
        }
        return { name: category, count: count || 0 };
      })
    );

    const withCounts = counts.filter((c) => c.count > 0);
    const total = withCounts.reduce((sum, c) => sum + c.count, 0);
    if (total === 0) return [];

    // Percentages over the included set — reproduces the original SUM(COUNT(*)) OVER () window.
    return withCounts
      .map((c) => ({
        name: c.name,
        count: c.count,
        percentage: parseFloat(((c.count / total) * 100).toFixed(1))
      }))
      .sort((a, b) => b.count - a.count);
  } catch (error) {
    console.error('[getCategoryDistribution] Critical error:', error);
    return [];
  }
}

/**
 * The three base (no-filter) facet payloads the root layout needs, read from the
 * facet_base_counts matview in ONE round-trip instead of the 80+ paged-distinct + per-value
 * head-count requests getFilterCounts()/getSportDistribution()/getCategoryDistribution() did
 * on every page load. The matview is refreshed on ingest + a 30-min pg_cron safety net.
 *
 * Semantics are reproduced in TS so the matview stays a pure (dimension, value, count) source:
 * percentages over the included set, and the 'unknown' sport exclusion that getSportDistribution
 * applies (but getFilterCounts does not). Returns null on any read error so the caller can fall
 * back to live computation.
 */
export interface BaseFacets {
  sports: Array<{ name: string; count: number; percentage: number }>;
  categories: Array<{ name: string; count: number; percentage: number }>;
  filterCounts: FilterCounts;
}

export async function getBaseFacets(): Promise<BaseFacets | null> {
  // Read the matview via service_role — anon can't (REVOKE'd, no RLS). Reading it via the anon
  // `supabaseServer` silently failed, so EVERY page load fell back to the live per-value count/distinct
  // storm (the dominant DB-time consumer). The matview already excludes unlisted albums, so privacy
  // semantics match the fallback. Any failure (e.g. missing service-role key) → null → live fallback.
  let data, error;
  try {
    ({ data, error } = await matviewClient()
      .from('facet_base_counts')
      .select('dimension, value, count'));
  } catch (e) {
    console.error('[getBaseFacets] admin client unavailable, caller will fall back:', (e as Error)?.message);
    return null;
  }

  if (error || !data) {
    console.error('[getBaseFacets] read failed, caller will fall back:', error?.message);
    return null;
  }

  const byDim = (dim: string): Array<{ name: string; count: number }> =>
    (data as Array<{ dimension: string; value: string; count: number }>)
      .filter((r) => r.dimension === dim)
      .map((r) => ({ name: r.value, count: Number(r.count) }))
      .filter((c) => c.count > 0)
      .sort((a, b) => b.count - a.count);

  const withPct = (rows: Array<{ name: string; count: number }>) => {
    const total = rows.reduce((sum, r) => sum + r.count, 0);
    if (total === 0) return [];
    return rows.map((r) => ({
      name: r.name,
      count: r.count,
      percentage: parseFloat(((r.count / total) * 100).toFixed(1))
    }));
  };

  const sports = byDim('sport_type');
  const categories = byDim('photo_category');
  const playTypes = byDim('play_type');

  return {
    // getSportDistribution excludes 'unknown'; getFilterCounts.sports does not.
    sports: withPct(sports.filter((s) => s.name !== 'unknown')),
    categories: withPct(categories),
    filterCounts: { sports, categories, playTypes }
  };
}

/** Reproduce the matview payload from the live functions when the matview read fails. */
async function liveBaseFacets(): Promise<BaseFacets> {
  const [sports, categories, filterCounts] = await Promise.all([
    getSportDistribution(),
    getCategoryDistribution(),
    getFilterCounts()
  ]);
  return { sports, categories, filterCounts };
}

/**
 * The base facets, matview-first with a live fallback — the ONLY way a caller should ask for
 * them. Callers that hand-rolled their own distribution queries drifted: the FAQ generator read
 * play_type with a bare `.select()`, which PostgREST answers with a partial, unordered page, so
 * it published two values out of the 62 that exist and named a 1-photo value first. The matview
 * already excludes unlisted albums, so privacy semantics match either branch.
 */
export async function resolveBaseFacets(): Promise<BaseFacets> {
  return (await getBaseFacets()) ?? (await liveBaseFacets());
}

export async function fetchPhotosByPeriod(options: {
  page?: number;
  limit?: number;
  includeFeatured?: boolean;
  sportFilter?: string;
  categoryFilter?: string;
}) {
  const { page = 1, limit = 12, includeFeatured = false, sportFilter, categoryFilter } = options;
  const offset = (page - 1) * limit;
  const unlisted = await getUnlistedAlbumKeys(); // privacy: keep private albums out of the timeline

  // Anon-safe replacement for the old exec_sql GROUP BY (revoked from anon → was failing into a
  // no-limit fallback that hit the 1000-row cap and dropped older months). Approach:
  //   1. Get the universe of (year, month) periods from the anon-readable timeline_month_sports view
  //      (already grouped by month, so small — no row-limit truncation).
  //   2. Count each period exactly with a typed date-range head request (counts never return rows,
  //      so never truncate) applying sport/category filters via .eq() — no SQL interpolation.
  //   3. Sort newest-first, paginate, then fetch featured photos per page period.
  // The head-count on upload_date reproduces the original `COUNT(*) ... GROUP BY EXTRACT(...)`
  // semantics faithfully (the view's per-sport partition is a different derivation, so it's only
  // used to enumerate which months exist, not for the displayed counts).

  // Build the (year, month) universe from the view.
  const { data: viewRows, error: viewError } = await supabaseServer
    .from('timeline_month_sports')
    .select('year, month');

  if (viewError) {
    console.error('[fetchPhotosByPeriod] timeline_month_sports query failed:', viewError.message);
    return [];
  }

  const monthSet = new Map<string, { year: number; month: number }>();
  for (const row of viewRows || []) {
    const year = Number((row as any).year);
    const month = Number((row as any).month);
    if (!year || !month) continue;
    monthSet.set(`${year}-${month}`, { year, month });
  }

  // Exact count per month with the active filters (date-range head request — untruncated).
  const periodsWithCounts = await Promise.all(
    Array.from(monthSet.values()).map(async ({ year, month }) => {
      const { start, endExclusive } = monthWindow(year, month);

      let countQuery = supabaseServer
        .from(PHOTOS_READ)
        .select('photo_id', { count: 'exact', head: true })
        .gte('upload_date', start)
        .lt('upload_date', endExclusive)
        .not('sharpness', 'is', null);

      countQuery = excludeUnlisted(countQuery, unlisted);
      if (sportFilter) countQuery = countQuery.eq('sport_type', sportFilter);
      if (categoryFilter) countQuery = countQuery.eq('photo_category', categoryFilter);

      const { count } = await countQuery;
      return { year, month, photoCount: count || 0 };
    })
  );

  // Drop empty months (the original GROUP BY only returns months that have matching photos),
  // sort newest-first, and paginate.
  const sortedPeriods = periodsWithCounts
    .filter((p) => p.photoCount > 0)
    .sort((a, b) => b.year - a.year || b.month - a.month)
    .slice(offset, offset + limit)
    .map((p) => ({
      year: p.year,
      month: p.month,
      monthName: monthName(p.month),
      photoCount: p.photoCount
    }));

  if (!includeFeatured || sortedPeriods.length === 0) {
    return sortedPeriods;
  }

  // Fetch the top featured photos for each page period.
  return Promise.all(
    sortedPeriods.map(async (period) => {
      const { start, endExclusive } = monthWindow(period.year, period.month);

      let photoQuery = supabaseServer
        .from(PHOTOS_READ)
        .select(PHOTO_COLUMNS)
        .gte('upload_date', start)
        .lt('upload_date', endExclusive)
        .not('sharpness', 'is', null);

      photoQuery = excludeUnlisted(photoQuery, unlisted);
      if (sportFilter) photoQuery = photoQuery.eq('sport_type', sportFilter);
      if (categoryFilter) photoQuery = photoQuery.eq('photo_category', categoryFilter);

      const { data: photos } = await photoQuery
        .order('quality_score', { ascending: false, nullsFirst: false }) // best work first (weighted blend)
        .limit(6); // Top 6 photos per period

      return {
        ...period,
        featuredPhotos: (photos || []).map(transformPhotoRow)
      };
    })
  );
}

/**
 * Fetch all available periods for dropdown options (SERVER-SIDE)
 *
 * This function returns all periods with at least one photo,
 * grouped by year and month, and sorted newest first.
 */
export async function fetchAllPeriods(options?: {
  sportFilter?: string;
  categoryFilter?: string;
}) {
  const { sportFilter } = options || {};

  // Read the pre-aggregated monthly view. WHY this shape: the previous implementation used exec_sql,
  // which the security lockdown revoked from the anon role — under the anon key in prod that call
  // failed into a fallback that fetched photos with NO limit, hit Supabase's 1000-row default, and
  // collapsed the scrubber to only the most recent ~2 years (2025–26). timeline_month_sports is an
  // anon-readable view, already grouped by month, so it's small (no row-limit truncation) and needs
  // no exec_sql. categoryFilter is intentionally not applied here: the scrubber range is
  // category-agnostic; the photo grid still filters by category.
  let query = supabaseServer
    .from('timeline_month_sports')
    .select('year, month, photo_count, sport_type');

  if (sportFilter) {
    query = query.eq('sport_type', sportFilter);
  }

  const { data: rows, error } = await query;

  if (error) {
    console.error('[fetchAllPeriods] timeline_month_sports query failed:', error.message);
    return [];
  }

  // Sum photo counts per (year, month) across sports
  const periodMap = new Map<string, { year: number; month: number; count: number }>();
  for (const r of rows || []) {
    const year = Number((r as any).year);
    const month = Number((r as any).month);
    if (!year || !month) continue;
    const key = `${year}-${month}`;
    const existing = periodMap.get(key);
    const c = Number((r as any).photo_count) || 0;
    if (existing) existing.count += c;
    else periodMap.set(key, { year, month, count: c });
  }

  return Array.from(periodMap.values())
    .sort((a, b) => b.year - a.year || b.month - a.month)
    .map((period) => ({
      year: period.year,
      month: period.month,
      monthName: monthName(period.month),
      photoCount: period.count
    }));
}

/**
 * Fetch photos for a specific year and month with optional pagination
 * Used by the month detail page (/photos/[year]/[month])
 *
 * When limit is provided, returns { photos, totalCount } with pagination.
 * When limit is omitted, returns all photos (backward compatible).
 */
export async function fetchPhotosByYearMonth(
  year: number,
  month: number,
  options: { sortBy?: 'newest' | 'oldest' | 'quality'; limit?: number; offset?: number } = {}
): Promise<{ photos: Photo[]; totalCount: number }> {
  const { sortBy = 'newest', limit, offset = 0 } = options;

  try {
    // Half-open, timezone-naive window — see monthWindow. The previous version built these
    // with `new Date(year, month - 1, 1)` and `.toISOString()`, which shifted the window by
    // the host's UTC offset and cost this page 59 of October 2025's 272 photos off-UTC.
    const { start, endExclusive } = monthWindow(year, month);

    console.log(`[fetchPhotosByYearMonth] Fetching photos for ${year}-${month}`, {
      start,
      endExclusive,
      sortBy,
      limit,
      offset
    });

    let query = supabaseServer
      .from(PHOTOS_READ)
      .select(PHOTO_COLUMNS, limit ? { count: 'exact' } : {})
      .not('sharpness', 'is', null)
      .gte('upload_date', start)
      .lt('upload_date', endExclusive);

    query = excludeUnlisted(query, await getUnlistedAlbumKeys()); // privacy: month detail excludes private albums

    // Apply sorting. Every branch ends in `photo_id` (unique) as the final tiebreaker: none
    // of upload_date/quality_score are unique on their own, so without it, page N and page
    // N+1 of the SAME ORDER BY are not guaranteed to agree on tie order between separate
    // queries — a lightbox walking pages could see a duplicate or a skipped photo right at
    // the boundary a page split falls on.
    if (sortBy === 'newest') {
      query = query.order('upload_date', { ascending: false }).order('photo_id', { ascending: true });
    } else if (sortBy === 'oldest') {
      query = query.order('upload_date', { ascending: true }).order('photo_id', { ascending: true });
    } else if (sortBy === 'quality') {
      // Weighted quality blend via the generated quality_score column (see fetchPhotos).
      query = query
        .order('quality_score', { ascending: false, nullsFirst: false })
        .order('upload_date', { ascending: false })
        .order('photo_id', { ascending: true });
    }

    // Apply pagination when limit is provided
    if (limit) {
      query = query.range(offset, offset + limit - 1);
    }

    const { data, error, count } = await query;

    if (error) {
      console.error('[fetchPhotosByYearMonth] Query failed:', error);
      throw error;
    }

    const photos = (data || []).map(transformPhotoRow);
    const totalCount = count ?? photos.length;

    console.log(`[fetchPhotosByYearMonth] Fetched ${photos.length} photos (total: ${totalCount})`);

    return { photos, totalCount };
  } catch (error) {
    console.error('[fetchPhotosByYearMonth] Error:', error);
    throw error;
  }
}

/**
 * Get adjacent month information for navigation
 * Returns null if no photos exist in that month
 */
export async function getAdjacentMonth(
  year: number,
  month: number,
  direction: 'prev' | 'next'
): Promise<{ year: number; month: number; monthName: string; photoCount: number } | null> {
  try {
    const { year: adjYear, month: adjMonth } = addMonths(year, month, direction === 'prev' ? -1 : 1);
    const { start, endExclusive } = monthWindow(adjYear, adjMonth);

    // Does that month have photos a visitor can actually see? The unlisted exclusion was
    // missing here while fetchPhotosByYearMonth (the page this links to) applies it — so a
    // month holding only private client work advertised a prev/next link to a page that then
    // 404s on an empty result. The two counts have to be asking the same question.
    let countQuery = supabaseServer
      .from(PHOTOS_READ)
      .select('photo_id', { count: 'exact', head: true })
      .not('sharpness', 'is', null)
      .gte('upload_date', start)
      .lt('upload_date', endExclusive);

    countQuery = excludeUnlisted(countQuery, await getUnlistedAlbumKeys());

    const { count, error } = await countQuery;

    if (error) {
      console.error('[getAdjacentMonth] Query failed:', error);
      return null;
    }

    if (!count || count === 0) {
      return null;
    }

    return {
      year: adjYear,
      month: adjMonth,
      monthName: monthName(adjMonth),
      photoCount: count
    };
  } catch (error) {
    console.error('[getAdjacentMonth] Error:', error);
    return null;
  }
}

/**
 * Find similar photos using vector embeddings (SERVER-SIDE)
 * Uses the find_similar_photos RPC function which leverages pgvector
 */
export async function findSimilarPhotos(photoId: string, limit: number = 24): Promise<Photo[]> {
  console.log(`[findSimilarPhotos] Finding photos similar to: ${photoId}`);
  const start = Date.now();

  // 1. Try vector similarity search first.
  // Param names MUST match the RPC signature: find_similar_photos(target_photo_id, limit_count,
  // min_similarity). Names that don't bind make the RPC error on every call, and the catch falls
  // back to generic photos. Photos are named by photo_id throughout: image_key is a camera file
  // name that repeats across albums.
  const { data: similarMatches, error } = await supabaseServer.rpc('find_similar_photos', {
    target_photo_id: photoId,
    limit_count: limit,
    min_similarity: 0.3
  });

  // If vector search succeeded and has results, use them
  if (!error && similarMatches && similarMatches.length > 0) {
    const ids = similarMatches.map((p: { photo_id: string }) => p.photo_id);

    const { data: photosData, error: photosError } = await excludeUnlisted(
      supabaseServer
        .from(PHOTOS_READ)
        .select(PHOTO_COLUMNS)
        .in('photo_id', ids)
        .not('sharpness', 'is', null),
      await getUnlistedAlbumKeys()
    ); // privacy: "similar photos" must not surface private albums

    if (!photosError && photosData && photosData.length > 0) {
      const photoMap = new Map(photosData.map(p => [p.photo_id, p]));
      const sortedPhotos = similarMatches
        .map((match: { photo_id: string }) => photoMap.get(match.photo_id))
        .filter((p: any) => !!p)
        .map(transformPhotoRow);

      console.log(`[findSimilarPhotos] Vector search found ${sortedPhotos.length} similar photos in ${Date.now() - start}ms`);
      return sortedPhotos;
    }
  }

  // 2. Fallback: Find photos with similar attributes
  // This ensures we NEVER return zero results
  console.log('[findSimilarPhotos] Vector search returned no results, falling back to attribute-based similarity');

  // First, get the source photo's attributes
  const { data: sourcePhoto, error: sourceError } = await supabaseServer
    .from(PHOTOS_READ)
    .select('sport_type, play_type, photo_category, album_key')
    .eq('photo_id', photoId)
    .single();

  if (sourceError || !sourcePhoto) {
    console.error('[findSimilarPhotos] Could not find source photo for fallback:', sourceError);
    // Last resort: return recent high-quality photos
    return fetchPhotos({ limit, sortBy: 'quality' });
  }

  // Build fallback query - prioritize by matching attributes
  // Try: same sport + play_type first, then same sport. Unlisted albums are excluded on every
  // fallback, as on the vector path.
  const unlistedAlbumKeys = await getUnlistedAlbumKeys();
  let query = excludeUnlisted(
    supabaseServer
      .from(PHOTOS_READ)
      .select(PHOTO_COLUMNS)
      .neq('photo_id', photoId) // Exclude the source photo
      .not('sharpness', 'is', null),
    unlistedAlbumKeys
  );

  // Add filters based on available attributes (most specific to least)
  if (sourcePhoto.sport_type) {
    query = query.eq('sport_type', sourcePhoto.sport_type);
  }
  if (sourcePhoto.play_type) {
    query = query.eq('play_type', sourcePhoto.play_type);
  }

  const { data: fallbackPhotos, error: fallbackError } = await query
    .order('quality_score', { ascending: false, nullsFirst: false })
    .limit(limit);

  if (!fallbackError && fallbackPhotos && fallbackPhotos.length > 0) {
    console.log(`[findSimilarPhotos] Attribute fallback found ${fallbackPhotos.length} similar photos in ${Date.now() - start}ms`);
    return fallbackPhotos.map(transformPhotoRow);
  }

  // 3. Ultimate fallback: If still no results, return high-quality photos from same sport
  console.log('[findSimilarPhotos] Attribute match failed, trying sport-only fallback');

  const { data: sportFallback } = await excludeUnlisted(
    supabaseServer
      .from(PHOTOS_READ)
      .select(PHOTO_COLUMNS)
      .neq('photo_id', photoId)
      .not('sharpness', 'is', null)
      .eq('sport_type', sourcePhoto.sport_type || 'Volleyball'),
    unlistedAlbumKeys
  )
    .order('quality_score', { ascending: false, nullsFirst: false })
    .limit(limit);

  if (sportFallback && sportFallback.length > 0) {
    console.log(`[findSimilarPhotos] Sport fallback found ${sportFallback.length} photos in ${Date.now() - start}ms`);
    return sportFallback.map(transformPhotoRow);
  }

  // 4. Absolute last resort: Just return quality photos
  console.log('[findSimilarPhotos] All fallbacks exhausted, returning quality photos');
  return fetchPhotos({ limit, sortBy: 'quality' });
}

/**
 * Find photos by jersey number via the relational sightings (find_photos_by_jersey RPC over
 * photo_jersey_sightings). Replaces the old singular-column `.eq('jersey_number')`: catches
 * multi-player jerseys (from the players[] extraction, not just the primary subject), supports
 * text jerseys ('00', '7A'), and scopes by album/sport. No naming/biometrics involved (jersey
 * number is non-PII). The RPC returns cf_image_id + display fields, quality-ranked, one row per
 * photo — map straight to Photo.
 */
export async function findPhotosByJersey(
  jersey: string,
  opts: { albumKey?: string; sport?: string; teamColor?: string; limit?: number; offset?: number } = {}
): Promise<Photo[]> {
  const { albumKey, sport, teamColor, limit = 24, offset = 0 } = opts;
  const { data: matches, error } = await supabaseServer.rpc('find_photos_by_jersey', {
    p_jersey: jersey.trim(),
    p_album_key: albumKey ?? null,
    p_team_color: teamColor ?? null,
    p_sport: sport ?? null,
    p_limit: limit,
    p_offset: offset
  });
  if (error) {
    console.error('[findPhotosByJersey] RPC error:', error.message);
    return [];
  }
  return (matches ?? []).map((m: any) => transformPhotoRow(m));
}

// ============================================================
// Smart Search (Structured Parse + Vector Fallback)
// ============================================================

export interface SearchResult {
  photos: Photo[];
  totalCount: number;
  searchMode: 'structured' | 'semantic';
  parsedDescription: string;
}

/**
 * Generate a vector embedding for a search query, in the IMAGE space.
 *
 * Delegates to `embedImageQuery` (OpenRouter `google/gemini-embedding-2` @ 768 dims — the SAME
 * model+dims `embedImage` uses to embed photos) so the query vector lands in the same space as
 * `photo_metadata.image_embedding`. As of blueprint/decisions/0006 this is the primary semantic-
 * search signal — image vectors beat caption-vector search outright on a 40-query eval
 * (recall@10 0.82 vs 0.64 overall). This function's own queries never carry a jersey number in
 * production (`find_photos_by_jersey` handles those structurally, before this path runs — see
 * searchByJersey); the production-relevant comparison is action/scene/compositional queries,
 * where image vectors win on 2 of 3 and are within measurement noise on the third (scene). See
 * the ADR before quoting the jersey-query number as evidence for this path specifically.
 * match_photos / match_photos_hybrid both rank on `image_embedding` (see
 * supabase/migrations/20260925240000_match_photos_image_embedding.sql);
 * this function and that migration shipped in the same commit — never one without the other, or
 * queries land in a different space than the column they're matched against and search returns
 * noise. (This project has hit that exact class of bug before: Gemini `embedding-001` at query
 * time vs `gemini-embedding-001` at write time, plus now-revoked Google keys — see git history.)
 *
 * Returns null on any error (graceful degradation → structured search).
 */
async function embedSearchQuery(query: string): Promise<number[] | null> {
  // $env/dynamic/private, NOT import.meta.env: import.meta.env is substituted at BUILD time and
  // never carries non-VITE_ vars, so the key could not reach this code in prod (Cloudflare Pages
  // injects secrets at runtime via platform.env, which adapter-cloudflare exposes here).
  const apiKey = privateEnv.OPENROUTER_API_KEY;
  if (!apiKey) {
    console.warn('[embedSearchQuery] OPENROUTER_API_KEY not configured — vector search unavailable');
    return null;
  }
  return embedImageQuery(query, apiKey);
}

/** Human-readable summary of how the planner interpreted the query (for the results header). */
function describePlan(plan: QueryPlan): string {
  const bits: string[] = [];
  if (plan.sport) bits.push(plan.sport);
  if (plan.play_type) bits.push(plan.play_type);
  if (plan.photo_category) bits.push(plan.photo_category);
  if (plan.date_from || plan.date_to) bits.push(`${plan.date_from ?? '…'} → ${plan.date_to ?? '…'}`);
  if (plan.semantic_text) bits.push(`“${plan.semantic_text}”`);
  if (plan.place) bits.push(`place “${plan.place}” (not yet filterable)`);
  return bits.length ? `Interpreted as ${bits.join(' · ')}` : '';
}

/**
 * Preferred search path: LLM query planner → hybrid (facet + date + semantic) retrieval.
 * Returns null when the planner is unavailable or yields nothing usable, so searchPhotos falls
 * back to the rule-based parser. The planner only decides WHAT to filter — `plan.place` is parsed
 * but ignored here because there is no location column yet.
 */
async function tryPlannerSearch(
  query: string,
  existingFilters: Partial<PhotoFilterState>,
  opts: { limit: number; offset: number; sortBy: FetchPhotosOptions['sortBy'] }
): Promise<SearchResult | null> {
  const { limit, offset, sortBy } = opts;
  const apiKey = privateEnv.OPENROUTER_API_KEY; // runtime env — see embedSearchQuery
  const plan = await planQuery(query, { apiKey });
  if (!plan || (!plan.hasStructure && !plan.semantic_text)) return null;

  const f: Partial<PhotoFilterState> = { ...existingFilters };
  if (plan.sport) f.sportType = plan.sport;
  if (plan.photo_category) f.photoCategory = plan.photo_category;
  // plan.play_type is validated against ALL_PLAY_TYPES in the planner; cast to the branded element type.
  if (plan.play_type) f.playTypes = [plan.play_type] as PhotoFilterState['playTypes'];
  const dateFrom = plan.date_from || undefined;
  const dateTo = plan.date_to ? `${plan.date_to}T23:59:59` : undefined; // inclusive end-of-day

  // A jersey number is a find-my-photos lookup, answered by the sightings index, not by
  // similarity: "#12 in blue" = sightings of #12 whose normalized color is blue. The planner
  // extracted jersey_number before this but nothing read it, so "#12 in blue" ranked any blue
  // jersey by image similarity and the top result was a #16. If the color narrows to nothing
  // (the query or a sighting may name the color differently), answer with #12 in any color and
  // say so rather than returning an empty page.
  if (plan.jersey_number) {
    const base = { sport: f.sportType, albumKey: f.albumKey, limit, offset };
    const sportBit = f.sportType ? ` · ${f.sportType}` : '';
    if (plan.team_color) {
      const colored = await searchByJersey(plan.jersey_number, { ...base, teamColor: plan.team_color });
      if (colored.photos.length > 0 || offset > 0) {
        return { ...colored, searchMode: 'structured', parsedDescription: `Jersey #${plan.jersey_number} in ${plan.team_color}${sportBit}` };
      }
    }
    const any = await searchByJersey(plan.jersey_number, base);
    if (any.photos.length > 0 || offset > 0) {
      const note = plan.team_color ? ` (no #${plan.jersey_number} in ${plan.team_color} found; showing every color)` : '';
      return { ...any, searchMode: 'structured', parsedDescription: `Jersey #${plan.jersey_number}${sportBit}${note}` };
    }
  }

  // Hybrid: there's something visual to rank by → filter AND rank by caption similarity.
  if (plan.semantic_text.trim().length >= 3) {
    const embedding = await embedSearchQuery(plan.semantic_text);
    if (embedding) {
      const { data: matches, error } = await supabaseServer.rpc('match_photos_hybrid', {
        query_embedding: embedding,
        match_count: limit,
        p_sport: f.sportType ?? null,
        p_category: f.photoCategory ?? null,
        p_play_type: plan.play_type ?? null,
        p_album_key: f.albumKey ?? null,
        p_date_from: dateFrom ?? null,
        p_date_to: dateTo ?? null,
      });
      if (error) console.error('[tryPlannerSearch] match_photos_hybrid error:', error.message);
      if (!error && matches && matches.length > 0) {
        const ids = matches.map((m: { photo_id: string }) => m.photo_id);
        const { data: rows } = await excludeUnlisted(
          supabaseServer.from(PHOTOS_READ).select(PHOTO_COLUMNS).in('photo_id', ids),
          await getUnlistedAlbumKeys()
        ); // privacy: semantic results must not surface private albums
        const map = new Map((rows ?? []).map((p: any) => [p.photo_id, p]));
        const photos = matches
          .map((m: { photo_id: string }) => map.get(m.photo_id))
          .filter((p: unknown): p is NonNullable<typeof p> => !!p)
          .map(transformPhotoRow);
        if (photos.length > 0) {
          return { photos, totalCount: photos.length, searchMode: 'semantic', parsedDescription: describePlan(plan) };
        }
      }
    }
    // embedding/hybrid empty → fall through to structured-only if we have facets
  }

  // Structured-only: facets + date, ranked by the requested sort (no semantic component).
  if (plan.hasStructure) {
    const [photos, totalCount] = await Promise.all([
      fetchPhotos({ ...f, dateFrom, dateTo, limit, offset, sortBy }),
      getPhotoCount({ ...f, dateFrom, dateTo }),
    ]);
    if (photos.length > 0 || offset > 0) {
      return { photos, totalCount, searchMode: 'structured', parsedDescription: describePlan(plan) };
    }
  }

  return null; // nothing usable → caller falls back to the rule-based parser
}

/**
 * Search photos. Preferred path is the LLM query planner + hybrid retrieval (tryPlannerSearch);
 * it falls back to the legacy Smart-Parse + Vector-Fallback rule parser when the planner is
 * unavailable (no API key, transport error) or returns nothing usable.
 */
export async function searchPhotos(
  query: string,
  existingFilters: Partial<PhotoFilterState>,
  options: { limit?: number; offset?: number; sortBy?: FetchPhotosOptions['sortBy']; albumNames?: string[] } = {}
): Promise<SearchResult> {
  const { limit = 24, offset = 0, sortBy = 'quality', albumNames } = options;

  // Name/event/team lookup runs FIRST (below) — it's the dominant find-my-photos query and lives in
  // album_name. The LLM planner (semantic/visual) is the FALLBACK for descriptive queries that don't
  // resolve to a name/facet, applied just before the vector path. (Previously the planner ran first
  // and could return a weak semantic match for a name like "vla"/"630", preempting the exact
  // album-name result.)
  const { parseQuery } = await import('$lib/utils/nlp-query-parser');

  const parsed = parseQuery(query, albumNames);
  console.log('[searchPhotos] Parsed query:', { query, parsed });

  // Merge parsed filters with existing URL filters (parsed takes precedence for new fields)
  const mergedFilters: Partial<PhotoFilterState> = { ...existingFilters };
  const pf = parsed.matchedFilters;
  if (pf.sportType) mergedFilters.sportType = pf.sportType;
  if (pf.photoCategory) mergedFilters.photoCategory = pf.photoCategory;
  if (pf.playTypes?.length) mergedFilters.playTypes = pf.playTypes;
  if (pf.albumKey) mergedFilters.albumKey = pf.albumKey;
  if (pf.jerseyNumber !== undefined) mergedFilters.jerseyNumber = pf.jerseyNumber;

  const hasMatchedFilters = Object.keys(parsed.matchedFilters).length > 0;
  const hasUnmatchedTerms = parsed.unmatchedTerms.length > 0;

  // Jersey lookup ("#12") → the find_photos_by_jersey RPC over photo_jersey_sightings (every detected
  // jersey, multi-player — ~10x the sparse photo_metadata.jersey_number column; RPC excludes unlisted
  // and is quality-ranked). Count comes from countPhotosByJersey (same privacy gate). The RPC does the
  // photo_id↔sightings join server-side, avoiding the IN-list URL-length cap of a client-side join.
  if (mergedFilters.jerseyNumber !== undefined && !hasUnmatchedTerms) {
    const jersey = String(mergedFilters.jerseyNumber);
    const { photos, totalCount } = await searchByJersey(jersey, {
      sport: mergedFilters.sportType, albumKey: mergedFilters.albumKey, limit, offset,
    });
    if (photos.length > 0 || offset > 0) {
      const sportBit = mergedFilters.sportType ? ` · ${mergedFilters.sportType}` : '';
      return { photos, totalCount, searchMode: 'structured', parsedDescription: `Jersey #${jersey}${sportBit}` };
    }
  }

  // Event/team/name lookup (find-my-photos primary): unmatched free-text terms are almost
  // always an event, team, or school name. Resolve TEAM ENTITIES first (aliases cover the
  // official names people type that album strings never contain — "lewis university"), then
  // match `album_name` directly; the two paths UNION so entity resolution only widens results.
  // Both run before the semantic caption path (which can't satisfy name queries).
  if (hasUnmatchedTerms) {
    const teamHit = await resolveTeamAlbums(parsed.unmatchedTerms);
    const byAlbum = await fetchPhotosByAlbumName(parsed.unmatchedTerms, mergedFilters, {
      limit, offset, sortBy,
      teamAlbums: teamHit ? { albumKeys: teamHit.albumKeys, leftoverTerms: teamHit.leftoverTerms } : undefined,
    });
    if (byAlbum.totalCount > 0 || offset > 0) {
      const terms = parsed.unmatchedTerms.join(' ');
      const facets = parsed.description ? ` · ${parsed.description}` : '';
      const featuring = teamHit ? ` · featuring ${teamHit.teamNames.join(' & ')}` : '';
      return {
        photos: byAlbum.photos,
        totalCount: byAlbum.totalCount,
        searchMode: 'structured',
        parsedDescription: `Events matching “${terms}”${featuring}${facets}`,
      };
    }
  }

  // Fast path: all terms matched → use structured filters
  if (hasMatchedFilters && !hasUnmatchedTerms) {
    const [photos, totalCount] = await Promise.all([
      fetchPhotos({ ...mergedFilters, limit, offset, sortBy }),
      getPhotoCount(mergedFilters),
    ]);

    // If structured search returned results, use them
    if (photos.length > 0 || offset > 0) {
      return {
        photos,
        totalCount,
        searchMode: 'structured',
        parsedDescription: parsed.description,
      };
    }
    // Zero results on first page — fall through to semantic search
  }

  // Descriptive queries — unmatched words that are not an event, team or name — go to the LLM
  // planner, which keeps the recognized facets AND the visual description ("beach volleyball at
  // sunset" = sport:volleyball + "beach at sunset" ranked by image similarity). A branch here used
  // to return the recognized facets alone whenever there were leftover words, so "beach volleyball
  // at sunset" answered with every volleyball photo, "dig near the sideline" with every dig and
  // "#12 in blue" with #12 in any color: the description was discarded and semantic search never
  // ran. Facets-only is now the last resort, below, for when no query embedding is available.
  const planned = await tryPlannerSearch(query, existingFilters, { limit, offset, sortBy });
  if (planned) return planned;

  // Vector search fallback
  const embedding = await embedSearchQuery(query);
  if (!embedding) {
    // No planner and no query embedding (missing key or transport failure): the recognized facets
    // are the best answer left, even though the descriptive words cannot be honored.
    if (hasMatchedFilters) {
      const [photos, totalCount] = await Promise.all([
        fetchPhotos({ ...mergedFilters, limit, offset, sortBy }),
        getPhotoCount(mergedFilters),
      ]);
      if (photos.length > 0 || offset > 0) {
        return { photos, totalCount, searchMode: 'structured', parsedDescription: parsed.description };
      }
    }
    return {
      photos: [],
      totalCount: 0,
      searchMode: 'semantic',
      parsedDescription: `No events match “${query}”. Try a team or event name, or browse all albums.`,
    };
  }

  // match_threshold LOWERED from 0.5 (the caption-space value) to 0.25 for the image-space cutover
  // (blueprint/decisions/0006). Measured against the eval's cached vectors (40 queries x 65
  // photos): text-query-to-image-vector cosine similarity for a TRUE match runs ~0.30-0.48 (mean
  // ~0.40), far below the 0.5+ range caption-text-to-caption-text similarity reaches. 0.5 would
  // reject every real match in image space, not just weak ones — this is not a tightened filter,
  // it is the threshold that makes this RPC return any results at all post-cutover. 0.25 sits
  // below every measured true-match score with margin; it is a measured-floor choice, not a
  // separating threshold (relevant and irrelevant scores overlap in this space — see the ADR) —
  // ranking + match_count does the real work of surfacing the best matches.
  const { data: matches, error } = await supabaseServer.rpc('match_photos', {
    query_embedding: embedding,
    match_threshold: 0.25,
    match_count: limit,
  });

  if (error || !matches || matches.length === 0) {
    if (error) console.error('[searchPhotos] match_photos RPC error:', error);
    return {
      photos: [],
      totalCount: 0,
      searchMode: 'semantic',
      parsedDescription: `No results found for "${query}"`,
    };
  }

  // Fetch full photo data for the matched photo_ids (same pattern as findSimilarPhotos)
  const ids = matches.map((m: { photo_id: string }) => m.photo_id);
  const { data: photosData, error: photosError } = await excludeUnlisted(
    supabaseServer
      .from(PHOTOS_READ)
      .select(PHOTO_COLUMNS)
      .in('photo_id', ids)
      .not('sharpness', 'is', null),
    await getUnlistedAlbumKeys()
  ); // privacy: semantic results must not surface private albums

  if (photosError || !photosData) {
    return {
      photos: [],
      totalCount: 0,
      searchMode: 'semantic',
      parsedDescription: `No results found for "${query}"`,
    };
  }

  // Preserve similarity-based ordering
  const photoMap = new Map(photosData.map(p => [p.photo_id, p]));
  const photos = matches
    .map((m: { photo_id: string }) => photoMap.get(m.photo_id))
    .filter((p: unknown): p is NonNullable<typeof p> => !!p)
    .map(transformPhotoRow);

  return {
    photos,
    totalCount: photos.length,
    searchMode: 'semantic',
    parsedDescription: `Results similar to "${query}"`,
  };
}

// ============================================================
// Album Settings (Unlisted Albums / Share Links)
// ============================================================

/**
 * The columns of `album_settings` that are safe for a caller to hold.
 *
 * `share_token` is a CAPABILITY: whoever has it can view a private album. Both readers below
 * used `.select('*')`, so every album-page load and every OG-card render pulled the token into
 * application memory to answer a question about `visibility`, and no caller of either function
 * has ever read it (the album page and og.png read `visibility`; the share page reads
 * `album_key`). A secret that no consumer wants should not be on the wire.
 *
 * This narrowing is also the prerequisite for revoking anon's SELECT on the column: `*` expands
 * server-side, so a REVOKE landing before this change makes both queries fail outright — and
 * `getAlbumSettings` returning null is what the unlisted 404 gate treats as "public", so the
 * order is load-bearing, not tidiness.
 */
const ALBUM_SETTINGS_PUBLIC_SELECT = 'album_key, visibility, gallery_scope, created_at, updated_at';
export type AlbumSettingsPublicRow = Omit<AlbumSettingsRow, 'share_token'>;

/**
 * The answer to "may this album be shown?", with "I could not find out" as a distinct case.
 *
 * `settings: null` means the album has NO settings row, which legitimately means public — 242 of
 * 262 albums have no row. `ok: false` means the read FAILED and visibility is unknown.
 */
export type AlbumSettingsResult =
  | { ok: true; settings: AlbumSettingsPublicRow | null }
  | { ok: false };

/**
 * Get album settings by album key. Anon client — the gallery's own privacy gate reads this.
 *
 * This used to return `AlbumSettingsPublicRow | null` and return null on error, which the two
 * callers' gate (`settings?.visibility === 'unlisted'`) read as PUBLIC. So any failure of this
 * one query published every private album, and the failure is caught, so nothing surfaced but a
 * console line.
 *
 * That is not hypothetical. Applying the `share_token` column revoke while one Cloudflare isolate
 * still ran the previous `.select('*')` did exactly this in production: the private album page
 * answered 200 and its OG card answered 200 with the client's cover photo, for about two minutes,
 * until the grant was restored. A gate whose error path is "allow" is not a gate.
 */
export async function getAlbumSettings(albumKey: string): Promise<AlbumSettingsResult> {
  const { data, error } = await supabaseServer
    .from('album_settings')
    .select(ALBUM_SETTINGS_PUBLIC_SELECT)
    .eq('album_key', albumKey)
    .maybeSingle();

  if (error) {
    console.error('[getAlbumSettings] Error:', error);
    return { ok: false };
  }

  return { ok: true, settings: data as AlbumSettingsPublicRow | null };
}

/**
 * Look up an album by its share token (for /share/[token] route).
 *
 * Service_role, unlike every other read on this table. Postgres requires SELECT on any column a
 * query REFERENCES, not just the ones it returns, so once anon loses `share_token` this filter
 * cannot run as anon at all. Resolving a capability token is a privileged lookup; running it as
 * the same role that serves public browse traffic was the thing that made the column readable in
 * the first place. It still returns the narrowed row — the caller needs `album_key`, and handing
 * back the token it just used would be a pointless second copy.
 */
export async function getAlbumByShareToken(shareToken: string): Promise<AlbumSettingsPublicRow | null> {
  const { data, error } = await createSupabaseAdminClient()
    .from('album_settings')
    .select(ALBUM_SETTINGS_PUBLIC_SELECT)
    .eq('share_token', shareToken)
    .maybeSingle();

  if (error) {
    console.error('[getAlbumByShareToken] Error:', error);
    return null;
  }

  return data as AlbumSettingsPublicRow | null;
}

/**
 * Fetch minimal photo data for bulk download and its request-scoped measurement.
 */
export async function fetchAlbumPhotosForDownload(
  albumKey: string,
  // Pass a service_role client to include UNLISTED albums (shared client downloads); photo_metadata
  // RLS gates unlisted rows from the anon default.
  client: SupabaseClient = supabaseServer
): Promise<Array<{ photo_id: string; cf_image_id: string; image_key: string }>> {
  const { data, error } = await client
    .from(PHOTOS_READ)
    .select('photo_id, cf_image_id, image_key')
    .eq('album_key', albumKey)
    .not('sharpness', 'is', null)
    .not('cf_image_id', 'is', null)
    // Same order as the album page (ALBUM_PHOTO_SORT), so a download lists files the way the
    // visitor saw them. The ZIP worker's cache key sorts cf_image_ids itself (hash.ts), so
    // this order never changes which cached ZIP is served.
    .order('photo_date', { ascending: true })
    .order('image_key', { ascending: true });

  if (error) {
    console.error('[fetchAlbumPhotosForDownload] Error:', error);
    return [];
  }

  return (data || []) as Array<{ photo_id: string; cf_image_id: string; image_key: string }>;
}

/**
 * Fetch videos for an album from video_metadata table (Cloudflare Stream)
 */
export async function fetchAlbumVideos(albumKey: string): Promise<Video[]> {
  const { data, error } = await supabaseServer
    .from('video_metadata')
    .select('video_id, cf_stream_id, cf_stream_thumbnail, album_key, album_name, title, description, duration_seconds, sport_type, video_category, video_date')
    .eq('album_key', albumKey)
    // `video_id` breaks ties the way `image_key` does for photos. Videos are labelled by their
    // position in this list ("Clip 12" — see $lib/video/video-label), so an unstable order would
    // rename clips between page loads and make the label useless for the thing it is for:
    // a client asking for one by name. Every upload_date is distinct today; that is not a
    // guarantee, and two clips ingested in the same second would be one.
    .order('upload_date', { ascending: false })
    .order('video_id', { ascending: true });

  if (error) {
    console.error('[fetchAlbumVideos] Error:', error);
    return [];
  }

  return (data || []).map((row) => ({
    id: row.video_id,
    cf_stream_id: row.cf_stream_id,
    cf_stream_thumbnail: row.cf_stream_thumbnail || null,
    album_key: row.album_key,
    album_name: row.album_name || 'Unknown Album',
    title: row.title || null,
    description: row.description || null,
    duration_seconds: row.duration_seconds || null,
    sport_type: row.sport_type || 'volleyball',
    video_category: row.video_category || 'highlights',
    video_date: row.video_date || null,
  })) as Video[];
}
