import type { SupabaseClient } from '@supabase/supabase-js';
import { parseQuery } from '../utils/nlp-query-parser';
import { PHOTO_COLUMNS, PHOTOS_READ } from '../supabase/columns';

/**
 * Search within one album: the album page's "Photo number or description" box.
 *
 * It used to be a substring filter in the browser over caption and file name, after loading every
 * page of the album. A word the captions never use found nothing even when the photos were tagged
 * with it: "celebration" found 0 of the 37 photos tagged celebration in JVA The Reckoning, because
 * the captions say "celebrate" and the category was never searched (reported 2026-12-09).
 *
 * Now the server answers it with the site's own query vocabulary (parseQuery, the table /explore
 * reads), so a word that names a category, a play or a jersey matches those tags. The old
 * substring match on caption and file name is kept alongside, so a photo number or a caption word
 * finds what it found before. Results are the union, in the album's capture order.
 *
 * Image similarity is deliberately not used here. Inside one album it would answer every query,
 * including nonsense, with the "closest" photos, and the box promises matches, not suggestions.
 * A sport word is ignored for the same reason: the album is one sport, so it would match everything.
 */

/** Longest query accepted; anything longer is not an album filter. */
export const ALBUM_SEARCH_MAX_LENGTH = 100;

/** PostgREST caps a response at 1000 rows. The largest album is 631 photos (2026-12-09). */
const ALBUM_SEARCH_ROW_LIMIT = 1000;

export type AlbumSearchRow = { photo_id: string; image_key: string; photo_date: string | null } & Record<string, unknown>;

/**
 * An ILIKE pattern that matches `text` literally anywhere. Postgres LIKE escapes `\`, `%` and `_`
 * with a backslash; PostgREST also reads `*` as a wildcard and has no escape for it, so it is
 * dropped rather than allowed to widen the match.
 */
export function containsPattern(text: string): string {
	return `%${text.replace(/\*/g, '').replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The album page's order (ALBUM_PHOTO_SORT = 'capture'): capture time, then file name. */
export function captureOrder(a: AlbumSearchRow, b: AlbumSearchRow): number {
	const byDate = (a.photo_date ?? '').localeCompare(b.photo_date ?? '');
	return byDate !== 0 ? byDate : a.image_key.localeCompare(b.image_key);
}

/**
 * The rows matching `query` in `albumKey`, deduplicated and in capture order. The caller scopes
 * access: the album key is the capability, as for every single-album read (see /api/album-photos).
 */
export async function searchAlbumPhotoRows(client: SupabaseClient, albumKey: string, rawQuery: string): Promise<AlbumSearchRow[]> {
	const query = rawQuery.trim().slice(0, ALBUM_SEARCH_MAX_LENGTH);
	if (!query) return [];

	const inAlbum = (columns: string) =>
		client.from(PHOTOS_READ).select(columns).eq('album_key', albumKey).not('sharpness', 'is', null).limit(ALBUM_SEARCH_ROW_LIMIT);

	const pattern = containsPattern(query);
	const lookups = [inAlbum(PHOTO_COLUMNS).ilike('caption', pattern), inAlbum(PHOTO_COLUMNS).ilike('image_key', pattern)];

	// Tags the words name. Recognized together they narrow each other ("celebration #12" is #12
	// celebrating), as they do on /explore.
	const facets = parseQuery(query).matchedFilters;
	if (facets.photoCategory || facets.playTypes?.length || facets.jerseyNumber !== undefined) {
		let tagged =
			facets.jerseyNumber !== undefined
				? inAlbum(`${PHOTO_COLUMNS}, photo_jersey_sightings!inner(jersey_number)`).eq('photo_jersey_sightings.jersey_number', String(facets.jerseyNumber))
				: inAlbum(PHOTO_COLUMNS);
		if (facets.photoCategory) tagged = tagged.eq('photo_category', facets.photoCategory);
		if (facets.playTypes?.length) tagged = tagged.in('play_type', facets.playTypes);
		lookups.push(tagged);
	}

	const results = await Promise.all(lookups);
	if (results.some((result) => result.error)) throw new Error('album search unavailable');

	const byId = new Map<string, AlbumSearchRow>();
	for (const result of results) {
		for (const row of (result.data ?? []) as unknown as AlbumSearchRow[]) {
			if (byId.has(row.photo_id)) continue;
			const { photo_jersey_sightings: _sightings, ...photo } = row;
			byId.set(row.photo_id, photo as AlbumSearchRow);
		}
	}
	return [...byId.values()].sort(captureOrder);
}
