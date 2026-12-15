/**
 * How the chat finds photos: one search over a description, known facts, and per-photo labels.
 *
 * With a description, facts filter and guesses rank ($lib/search/photo-match holds that rule). A
 * jersey number is a fact too: it is looked up in the sightings index. Without a description, the
 * play and category labels are all there is to go on, so there they filter.
 *
 * No `$env` and no Supabase import: the route passes both in, so this runs under `tsx --test`.
 */

import { PHOTOS_READ } from '$lib/supabase/columns';
import { matchDescription, readPhotosInOrder, type PhotoMatchDeps } from '$lib/search/photo-match';
import type { ChatPhotoRow } from './chat-photo-result';
import type { SearchPhotosInput } from './chat-search-tool';
import { isSport } from './taxonomy';

/** Photos shown per search. */
export const CHAT_RESULT_LIMIT = 12;

/** Ids sent in one read. They travel in the URL, which has a length cap. */
const MAX_IDS_PER_READ = 100;

/**
 * The columns every read returns. `shapeChatPhotos` depends on each of them, and the list is a
 * superset of what `photoIdentityPeers` takes, so rows pass straight through.
 */
const CHAT_PHOTO_COLUMNS =
	'photo_id, image_key, cf_image_id, album_key, album_name, sport_type, play_type, photo_category, caption, alt_text';

/** Find photos for one tool call, best first. Throws when a photo read fails. */
export async function searchChatPhotos(
	input: SearchPhotosInput,
	deps: PhotoMatchDeps
): Promise<ChatPhotoRow[]> {
	const { query, sport_type, play_type, photo_category, jersey_number } = input;

	const numbered =
		jersey_number === undefined ? null : await photosWithJersey(jersey_number, sport_type, deps);
	if (numbered?.length === 0) return [];

	const text = query?.trim();
	const described = text
		? await matchDescription(
				{
					text,
					facts: { sport: sport_type },
					guesses: { playType: play_type, category: photo_category },
					alsoName: numbered ? `player number ${jersey_number}` : undefined
				},
				deps
			)
		: null;
	if (described) {
		const carriesNumber = numbered && new Set(numbered);
		const ids = carriesNumber ? described.filter((id) => carriesNumber.has(id)) : described;
		if (ids.length > 0) {
			const rows = await readPhotosInOrder<ChatPhotoRow>(ids, CHAT_PHOTO_COLUMNS, deps);
			return rows.slice(0, CHAT_RESULT_LIMIT);
		}
		// Nothing matches the description. Another search may; unrelated photos would not help. A
		// named player is different: their other photos, below, are still what was asked for.
		if (!numbered) return [];
	}

	let read = deps.db
		.from(PHOTOS_READ)
		.select(CHAT_PHOTO_COLUMNS)
		.not('sharpness', 'is', null)
		.order('quality_score', { ascending: false, nullsFirst: false })
		.limit(CHAT_RESULT_LIMIT);
	if (numbered) read = read.in('photo_id', numbered.slice(0, MAX_IDS_PER_READ));
	if (sport_type) read = read.eq('sport_type', sport_type);
	if (play_type) read = read.eq('play_type', play_type);
	if (photo_category) read = read.eq('photo_category', photo_category);

	const { data, error } = await deps.excludeUnlisted(read, await deps.getUnlistedAlbumKeys());
	if (error) throw new Error(`photo read failed: ${error.message}`);
	return (data ?? []) as ChatPhotoRow[];
}

/**
 * Ids of the photos a jersey number was seen in, best quality first. The lookup excludes unlisted
 * albums itself. Sport goes into it because it returns a capped list: 10 of the first 100 photos
 * of #12 are basketball, out of 68. By photo_id, never image_key, which repeats across albums.
 */
async function photosWithJersey(
	jersey: number,
	sport: string | undefined,
	{ db }: PhotoMatchDeps
): Promise<string[]> {
	const { data, error } = await db.rpc('find_photos_by_jersey', {
		p_jersey: String(jersey),
		p_album_key: null,
		p_team_color: null,
		// The parameter is a database enum, so an unknown word would be an error, not zero photos.
		p_sport: isSport(sport) ? sport : null,
		p_limit: 1000,
		p_offset: 0
	});
	if (error) throw new Error(`jersey lookup failed: ${error.message}`);
	return (data ?? []).map((r: { photo_id: string }) => r.photo_id);
}
