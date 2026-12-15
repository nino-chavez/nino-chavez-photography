/**
 * How the chat finds photos: one search over a description, known facts, and per-photo labels.
 *
 * The rule: FACTS FILTER, GUESSES RANK.
 *   - Sport is set on the album, and a jersey number is looked up in the sightings index. A photo
 *     that contradicts either is never returned.
 *   - Play type and category are the ingest model's guess about one photo. With a description, the
 *     photos carrying the label come first and the rest of the matches follow. Measured
 *     2026-12-15: of soccer photos captioned as a goalie diving, 1 of 5 is labelled `save`, and no
 *     captioned layup or dunk has its label, so filtering on the label would hide most of them.
 *     Without a description the label is all there is to go on, so there it filters.
 *
 * No `$env` and no Supabase import: the route passes both in, so this runs under `tsx --test`.
 */

import { PHOTOS_READ } from '$lib/supabase/columns';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChatPhotoRow } from './chat-photo-result';
import type { SearchPhotosInput } from './chat-search-tool';
import { isSport } from './taxonomy';

/** Photos shown per search. */
export const CHAT_RESULT_LIMIT = 12;

/**
 * Matches asked for per description. The vector index stops at 40 however many are asked for, so
 * a larger number buys nothing; the filters have to run inside the search, not on its output.
 */
const MATCH_COUNT = 40;

/** Below the measured floor for a true match (~0.30, blueprint/decisions/0006). */
const MATCH_THRESHOLD = 0.2;

/** Ids sent in one read. They travel in the URL, which has a length cap. */
const MAX_IDS_PER_READ = 100;

/**
 * The columns every read returns. `shapeChatPhotos` depends on each of them, and the list is a
 * superset of what `photoIdentityPeers` takes, so rows pass straight through.
 */
const CHAT_PHOTO_COLUMNS =
	'photo_id, image_key, cf_image_id, album_key, album_name, sport_type, play_type, photo_category, caption, alt_text';

export interface ChatPhotoSearchDeps {
	/** The anon gallery client. */
	db: Pick<SupabaseClient, 'from' | 'rpc'>;
	/** Embeds a description into the space of the photos' image vectors; null when unavailable. */
	embed: (text: string) => Promise<number[] | null>;
	/** The gallery's own privacy gate, applied to every photo read. */
	getUnlistedAlbumKeys: () => Promise<string[]>;
	excludeUnlisted: <T>(query: T, albumKeys: string[]) => T;
}

/** Find photos for one tool call, best first. Throws when a photo read fails. */
export async function searchChatPhotos(
	input: SearchPhotosInput,
	deps: ChatPhotoSearchDeps
): Promise<ChatPhotoRow[]> {
	const { sport_type, play_type, photo_category, jersey_number } = input;

	const numbered =
		jersey_number === undefined ? null : await photosWithJersey(jersey_number, sport_type, deps);
	if (numbered?.length === 0) return [];

	const described = await photosMatching(input, deps);
	if (described) {
		const carriesNumber = numbered && new Set(numbered);
		const ids = carriesNumber ? described.filter((id) => carriesNumber.has(id)) : described;
		if (ids.length > 0) return readInOrder(ids, deps);
		// Nothing matches the description. Another search may; unrelated photos would not help. A
		// named player is different: their other photos, below, are still what was asked for.
		if (!numbered) return [];
	}

	let query = deps.db
		.from(PHOTOS_READ)
		.select(CHAT_PHOTO_COLUMNS)
		.not('sharpness', 'is', null)
		.order('quality_score', { ascending: false, nullsFirst: false })
		.limit(CHAT_RESULT_LIMIT);
	if (numbered) query = query.in('photo_id', numbered.slice(0, MAX_IDS_PER_READ));
	if (sport_type) query = query.eq('sport_type', sport_type);
	if (play_type) query = query.eq('play_type', play_type);
	if (photo_category) query = query.eq('photo_category', photo_category);

	const { data, error } = await deps.excludeUnlisted(query, await deps.getUnlistedAlbumKeys());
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
	{ db }: ChatPhotoSearchDeps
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

/**
 * Ids of the photos that match the description, labelled ones first. Null when there is no
 * description, or it could not be searched and the caller should use the filters alone.
 */
async function photosMatching(
	{ query, sport_type, play_type, photo_category, jersey_number }: SearchPhotosInput,
	{ db, embed }: ChatPhotoSearchDeps
): Promise<string[] | null> {
	const text = query?.trim();
	if (!text) return null;

	// Naming the facts keeps the index's 40 candidates inside them. Measured 2026-12-15: volleyball
	// photos matching "dramatic lighting" went from 8 to 40, and photos of #7 matching "player
	// diving for the ball" from 2 to 60 across the two searches below.
	const facts = [
		sport_type?.replace(/_/g, ' '),
		jersey_number === undefined ? null : `player number ${jersey_number}`
	];
	const embedding = await embed([...facts, text].filter(Boolean).join(', '));
	if (!embedding) {
		console.warn('[chat] no embedding for the description; using the filters alone');
		return null;
	}

	const match = (playType: string | null, category: string | null) =>
		db.rpc('match_photos_hybrid', {
			query_embedding: embedding,
			match_threshold: MATCH_THRESHOLD,
			match_count: MATCH_COUNT,
			p_sport: sport_type || null,
			p_play_type: playType,
			p_category: category
		});
	const results = await Promise.all([
		...(play_type || photo_category ? [match(play_type || null, photo_category || null)] : []),
		match(null, null)
	]);

	const failed = results.find((r) => r.error);
	if (failed) {
		console.error('[chat] match_photos_hybrid failed; using the filters alone:', failed.error);
		return null;
	}
	const ids = results.flatMap((r) => (r.data ?? []) as { photo_id: string }[]);
	return [...new Set(ids.map((r) => r.photo_id))];
}

/** Read these photos, drop the ones in unlisted albums, and keep the order they were given in. */
async function readInOrder(ids: string[], deps: ChatPhotoSearchDeps): Promise<ChatPhotoRow[]> {
	const wanted = ids.slice(0, MAX_IDS_PER_READ);
	const { data, error } = await deps.excludeUnlisted(
		deps.db
			.from(PHOTOS_READ)
			.select(CHAT_PHOTO_COLUMNS)
			.in('photo_id', wanted)
			.not('sharpness', 'is', null),
		await deps.getUnlistedAlbumKeys()
	);
	if (error) throw new Error(`photo read failed: ${error.message}`);
	const byId = new Map(((data ?? []) as ChatPhotoRow[]).map((row) => [row.photo_id, row]));
	return wanted.flatMap((id) => byId.get(id) ?? []).slice(0, CHAT_RESULT_LIMIT);
}
