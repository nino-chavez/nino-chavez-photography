/**
 * The gallery search box's answer to a description ("dramatic lighting volleyball").
 *
 * The planner splits the search into facts, guessed labels and the words that describe the photo;
 * $lib/search/photo-match finds the photos. This file decides which filter each part becomes, and
 * cuts the page.
 */

import { PHOTO_COLUMNS } from '$lib/supabase/columns';
import type { PhotoFilterState } from '$types/photo';
import { matchDescription, readPhotosInOrder, type PhotoMatchDeps } from './photo-match';
import { describePlan, type QueryPlan } from './query-planner';

/** Shorter than this is not a description. */
const MIN_DESCRIPTION_LENGTH = 3;

export interface DescribedPage<Row> {
	rows: Row[];
	/** Every photo that matched, so the pages after this one can be offered. */
	totalCount: number;
	parsedDescription: string;
}

/**
 * One page of the photos matching the plan's description. Null when there is no description, it
 * could not be searched, or nothing matches it: the caller then uses the plan's filters alone.
 */
export async function searchDescribedPhotos<Row extends { photo_id: string; album_key: string }>(
	plan: QueryPlan,
	/** Filters the visitor set on the page. Their labels filter; the planner's only rank. */
	chosen: Partial<PhotoFilterState>,
	page: { limit: number; offset: number; dateFrom?: string; dateTo?: string },
	deps: PhotoMatchDeps
): Promise<DescribedPage<Row> | null> {
	const text = plan.semantic_text.trim();
	if (text.length < MIN_DESCRIPTION_LENGTH) return null;

	const ids = await matchDescription(
		{
			text,
			facts: {
				sport: plan.sport ?? chosen.sportType,
				playType: chosen.playTypes?.[0],
				category: chosen.photoCategory,
				albumKey: chosen.albumKey,
				dateFrom: page.dateFrom,
				dateTo: page.dateTo
			},
			guesses: { playType: plan.play_type, category: plan.photo_category }
		},
		deps
	);
	// Every match is read, not just this page's: the count and the page boundaries have to come
	// after unlisted albums are taken out.
	const found = ids ? await readPhotosInOrder<Row>(ids, PHOTO_COLUMNS, deps) : [];
	// Division and level are facts about the album, resolved to a set of albums. The search function
	// takes one album, not a set, so this filter runs on its matches and can leave only a few.
	const { albumKeys } = chosen;
	const rows = albumKeys ? found.filter((row) => albumKeys.includes(row.album_key)) : found;
	if (rows.length === 0) return null;

	return {
		rows: rows.slice(page.offset, page.offset + page.limit),
		totalCount: rows.length,
		// The labels are left out because they only order these photos: "volleyball · save" would
		// claim a filter that no photo shown here has to meet. The description still says it.
		parsedDescription: describePlan({ ...plan, play_type: null, photo_category: null })
	};
}
