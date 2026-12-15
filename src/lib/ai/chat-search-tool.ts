/**
 * The chat's `searchPhotos` tool contract: what the model is told it can pass, and how many
 * search-then-answer steps one reply may take.
 *
 * Pure — no Supabase, no `$env` — so the contract runs under `tsx --test`. The route supplies
 * `execute`, which holds the queries.
 *
 * THE BUG THIS ENCODES AGAINST. AI SDK v5 reads a tool's arguments from `inputSchema`; the v4
 * name `parameters` is silently ignored, and a tool with no `inputSchema` is sent to the model
 * as `{ properties: {} }`. The route declared `parameters` behind a `@ts-ignore`, so the model
 * was offered a search tool that takes no arguments: every call ran the unfiltered quality
 * sort, whatever the user asked for. Building the tool here, typed, makes that a compile error.
 */

import { stepCountIs, tool } from 'ai';
import { z } from 'zod';
import type { ChatPhotoResult } from './chat-photo-result';
import { PHOTO_CATEGORIES, PLAY_TYPES_BY_SPORT, SPORTS } from './taxonomy';

/**
 * Steps per reply: a search, one refined retry when the first comes back empty or off-target,
 * then the written answer. The retry is the point — a single-shot search cannot recover from a
 * query phrased differently from the captions it is matched against.
 */
export const CHAT_MAX_STEPS = 3;
export const chatStopWhen = stepCountIs(CHAT_MAX_STEPS);

/** "volleyball: spike, block, ...; soccer: ..." Grouped, because `save` alone reads as any sport's. */
const PLAYS_BY_SPORT = Object.entries(PLAY_TYPES_BY_SPORT)
	.filter(([, plays]) => plays.length > 0)
	.map(([sport, plays]) => `${sport}: ${plays.join(', ')}`)
	.join('; ');

/**
 * The labels are listed in the descriptions, not enforced as a zod enum: a value outside the list
 * then finds nothing and the model searches again, where a rejected call would show the visitor
 * "Search is unavailable" above the retry's photos.
 */
export const searchPhotosInput = z.object({
	query: z
		.string()
		.optional()
		.describe(
			'Free-text description of the photo(s) to find — scene, action, jersey color, lighting, mood, named moment — matched against the photos by meaning. Use this for anything the structured filters do not cover, e.g. "diving save near the sideline", "player in a red jersey", "backlit serve".'
		),
	sport_type: z
		.string()
		.optional()
		.describe(
			`The sport, one of: ${SPORTS.join(', ')}. Most of the gallery is volleyball, so when the visitor describes a play without naming a sport, pass volleyball unless their words belong to another sport (a goalie, a dunk). Leave it out when the request is not about a play, e.g. "dramatic lighting".`
		),
	play_type: z
		.string()
		.optional()
		.describe(`The play the photo should show, from that sport's list. ${PLAYS_BY_SPORT}.`),
	photo_category: z
		.string()
		.optional()
		.describe(`The kind of photo, one of: ${PHOTO_CATEGORIES.join(', ')}.`),
	jersey_number: z
		.number()
		.optional()
		.describe(
			'A player jersey number. Every photo returned has that number on someone in it, though its caption may describe another player.'
		)
});

export type SearchPhotosInput = z.infer<typeof searchPhotosInput>;

/** What every search branch hands back: the shaped photos, plus a message when it failed. */
export interface SearchPhotosResult {
	photos: ChatPhotoResult[];
	error?: string;
}

export const SEARCH_PHOTOS_DESCRIPTION =
	'Search photos. For descriptive / natural-language requests (a scene, a moment, a jersey color, "diving save near the sideline") pass `query` — it matches the photos by meaning. For exact attributes use the structured fields (sport, play type, category, jersey number). They combine with `query`: only photos of that sport or jersey number are returned, and photos with that play type or category come first. Pass every field the request names. If a search returns no photos, try once more with a broader or rephrased query before answering.';

/** Build the tool around the route's `execute`, so the schema key is checked by the compiler. */
export function searchPhotosTool(
	execute: (input: SearchPhotosInput) => Promise<SearchPhotosResult>
) {
	return tool<SearchPhotosInput, SearchPhotosResult>({
		description: SEARCH_PHOTOS_DESCRIPTION,
		inputSchema: searchPhotosInput,
		execute,
		// The reply says how many photos it found. Left to count the array itself the model gets it
		// wrong (13 and 15 for 12 shown, 2026-12-15), so it is told. The visitor's copy is unchanged.
		toModelOutput: (output) => ({
			type: 'json',
			value: JSON.parse(JSON.stringify({ count: output.photos.length, ...output }))
		})
	});
}
