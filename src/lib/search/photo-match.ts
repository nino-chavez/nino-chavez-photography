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
 * Matches asked for per search. The vector index stops at 40 however many are asked for, so a
 * larger number buys nothing; the filters have to run inside the search, not on its output.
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
	// Naming the facts keeps the index's 40 candidates inside them. Measured 2026-12-15: volleyball
	// photos matching "dramatic lighting" went from 8 to 40, and photos of #7 matching "player
	// diving for the ball" from 2 to 60 across the two searches below.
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
