/**
 * The filter behind a name search ("msoe aurora", "sikora"): which photos carry every word, either
 * in their album's name or legibly in the frame.
 */

const COLORS =
	'black|white|red|blue|green|yellow|orange|purple|pink|gold|silver|gray|grey|navy|maroon|teal|brown';

/**
 * Stored in-frame text that is nothing but colors ("red black white", about 50 photos) is the
 * ingest model describing uniforms, not words anyone can read in the photo. Counting it as a name
 * answered "black and white volleyball photos" with 14 photos of teams in color. One color alone
 * still counts: White, Brown and Green are also surnames on jersey backs.
 */
const IN_FRAME_TEXT_IS_WORDS = `visible_text_flat.not.imatch."^(${COLORS})( (${COLORS}))+$"`;

/**
 * Each term must match at the START of a word (Postgres `\y` word boundary, case-insensitive
 * `imatch`), not anywhere inside one. A substring ILIKE sent "block at the net" to the one album
 * whose name contains "Be·net" (185 photos, all of "2025 BVB Benet vs DGN") and never reached the
 * semantic path; word-start matching leaves every real name query's count unchanged (measured
 * live: benet 185, lewis 926, aurora 705, 630 1338, msoe 59) and "net" at 0. A prefix still
 * matches ("tiger" finds "Tigers"). Regex metacharacters are escaped, and PostgREST syntax chars
 * (, ( )) are stripped because these terms are embedded in a .or() expression.
 */
const wordStart = (term: string) =>
	`\\y${term.replace(/[(),]/g, '').replace(/[.*+?^${}|[\]\\]/g, '\\$&')}`;

/**
 * The ways a name search can hit, for a PostgREST `.or()`; each one only ever widens the results:
 *   1. album_name carries every term ("msoe aurora" → "MSOE vs Aurora - Mar 21")
 *   2. visible_text carries every term ("sikora" → frames where the jersey-back surname is
 *      legible; flattened lowercase projection backfilled for ALL rows by
 *      scripts/backfill-visible-text.ts, trigram-indexed)
 *   3. team-entity resolution ("lewis university" → the Lewis album set), leftover terms
 *      matching album_name OR in-frame text within that set ("lewis sikora")
 */
export function nameMatchBranches(
	terms: string[],
	teamAlbums?: { albumKeys: string[]; leftoverTerms: string[] }
): string[] {
	const branches: string[] = [];
	if (terms.length > 0) {
		branches.push(`and(${terms.map((t) => `album_name.imatch.${wordStart(t)}`).join(',')})`);
		const inFrame = terms.map((t) => `visible_text_flat.imatch.${wordStart(t)}`);
		branches.push(`and(${[...inFrame, IN_FRAME_TEXT_IS_WORDS].join(',')})`);
	}
	if (teamAlbums && teamAlbums.albumKeys.length > 0) {
		const teamParts = [`album_key.in.(${teamAlbums.albumKeys.join(',')})`].concat(
			teamAlbums.leftoverTerms.map(
				(t) => `or(album_name.imatch.${wordStart(t)},visible_text_flat.imatch.${wordStart(t)})`
			)
		);
		branches.push(teamParts.length > 1 ? `and(${teamParts.join(',')})` : teamParts[0]);
	}
	return branches;
}
