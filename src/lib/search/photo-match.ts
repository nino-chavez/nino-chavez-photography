/**
 * Photos that look like a description. The gallery search box and the chat both use this.
 *
 * The rule: FACTS FILTER, GUESSES RANK.
 *   - Sport, album and date are known about a photo, and a label the visitor picked is their own
 *     request. A photo that contradicts any of them is never returned.
 *   - Play type and category read out of a description are matched against the ingest model's guess
 *     about one photo. The photos carrying the label come first and the rest of the matches follow.
 *     Measured 2026-12-15: of soccer photos captioned as a goalie diving, 1 of 5 is labelled
 *     `save`, and no captioned layup or dunk has its label, so filtering on the label would hide
 *     most of them.
 *
 * No `$env` and no Supabase import: callers pass both in, so this runs under `tsx --test`.
 */

import { PHOTOS_READ } from '$lib/supabase/columns';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Matches asked for per search. The search applies every fact before it counts, so each one fills up
 * to this many. Two searches run when a guess adds a label: 80 ids at most, under the 100 that
 * readPhotosInOrder can send.
 */
const MATCH_COUNT = 40;

/** Below the measured floor for a true match (~0.30, blueprint/decisions/0006). */
const MATCH_THRESHOLD = 0.2;

export interface PhotoMatchDeps {
	/** The anon gallery client. */
	db: Pick<SupabaseClient, 'from' | 'rpc'>;
	/** Embeds a description into the space of the photos' image vectors; null when unavailable. */
	embed: (text: string) => Promise<number[] | null>;
	/** The gallery's own privacy gate, applied to every photo read. */
	getUnlistedAlbumKeys: () => Promise<string[]>;
	excludeUnlisted: <T>(query: T, albumKeys: string[]) => T;
}

interface Labels {
	playType?: string | null;
	category?: string | null;
}

export interface PhotoDescription {
	/** What the photo looks like, in words. */
	text: string;
	/** True of every photo returned. */
	facts: Labels & {
		sport?: string | null;
		albumKey?: string | null;
		/** Albums the division and level filters resolve to. An empty list matches no photo. */
		albumKeys?: string[] | null;
		dateFrom?: string | null;
		dateTo?: string | null;
	};
	/** Photos carrying these labels come first. */
	guesses: Labels;
	/** A fact the search function cannot filter on, named in the matched text along with the others. */
	alsoName?: string;
}

/**
 * Ids of the photos that match, best first and labelled ones before the rest: at most 80. Null when
 * the description could not be searched and the caller should use its filters alone.
 */
export async function matchDescription(
	{ text, facts, guesses, alsoName }: PhotoDescription,
	{ db, embed }: Pick<PhotoMatchDeps, 'db' | 'embed'>
): Promise<string[] | null> {
	// The facts are named in the matched text as well as filtered on, so the order follows the whole
	// search ("volleyball, dramatic lighting"), not the description alone: without the sport's name,
	// 17 of the first 24 volleyball photos for "dramatic lighting" differ (measured 2026-12-15). A
	// jersey number is filtered after the search, so naming it is what keeps that player's photos
	// among the matches: photos of #7 matching "player diving for the ball" went from 2 to 60.
	const named = [facts.sport, facts.playType, facts.category, alsoName]
		.map((fact) => fact?.replace(/_/g, ' '))
		.concat(text)
		.filter(Boolean)
		.join(', ');
	const embedding = await embed(named);
	if (!embedding) {
		console.warn('[photo-match] no embedding for the description; using the filters alone');
		return null;
	}

	const match = (labels: Labels) =>
		db.rpc('match_photos_hybrid', {
			query_embedding: embedding,
			match_threshold: MATCH_THRESHOLD,
			match_count: MATCH_COUNT,
			p_sport: facts.sport || null,
			p_play_type: labels.playType || null,
			p_category: labels.category || null,
			p_album_key: facts.albumKey || null,
			p_album_keys: facts.albumKeys ?? null,
			p_date_from: facts.dateFrom || null,
			p_date_to: facts.dateTo || null
		});
	const guessed: Labels = {
		playType: facts.playType || guesses.playType,
		category: facts.category || guesses.category
	};
	const addsAGuess =
		(guesses.playType && !facts.playType) || (guesses.category && !facts.category);
	const results = await Promise.all([...(addsAGuess ? [match(guessed)] : []), match(facts)]);

	const failed = results.find((r) => r.error);
	if (failed) {
		console.error(
			'[photo-match] match_photos_hybrid failed; using the filters alone:',
			failed.error
		);
		return null;
	}
	const ids = results.flatMap((r) => (r.data ?? []) as { photo_id: string }[]);
	return [...new Set(ids.map((r) => r.photo_id))];
}

/**
 * Read matched photos in the order given, without the ones in unlisted albums. `columns` must
 * include photo_id. Ids travel in the URL, which has a length cap: pass 100 at most.
 */
export async function readPhotosInOrder<Row extends { photo_id: string }>(
	ids: string[],
	columns: string,
	{ db, getUnlistedAlbumKeys, excludeUnlisted }: Omit<PhotoMatchDeps, 'embed'>
): Promise<Row[]> {
	if (ids.length === 0) return [];
	const { data, error } = await excludeUnlisted(
		db.from(PHOTOS_READ).select(columns).in('photo_id', ids).not('sharpness', 'is', null),
		await getUnlistedAlbumKeys()
	);
	if (error) throw new Error(`photo read failed: ${error.message}`);
	const byId = new Map(((data ?? []) as unknown as Row[]).map((row) => [row.photo_id, row]));
	return ids.flatMap((id) => byId.get(id) ?? []);
}
