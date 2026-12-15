import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PhotoMatchDeps } from '$lib/search/photo-match';
import { searchChatPhotos, CHAT_RESULT_LIMIT } from './chat-photo-search';

interface FakePhoto {
	photo_id: string;
	sport_type: string | null;
	play_type: string | null;
	photo_category: string;
	album_key: string;
	quality_score: number;
	sharpness: number | null;
	jerseys: string[];
	/** Whether the description matches it. The gallery lists its photos best match first. */
	matches: boolean;
}

function photo(photo_id: string, over: Partial<FakePhoto> = {}): FakePhoto {
	return {
		photo_id,
		sport_type: 'volleyball',
		play_type: null,
		photo_category: 'action',
		album_key: 'open',
		quality_score: 5,
		sharpness: 8,
		jerseys: [],
		matches: true,
		...over
	};
}

const many = (n: number, prefix: string, over: Partial<FakePhoto> = {}) =>
	Array.from({ length: n }, (_, i) => photo(`${prefix}${i}`, over));

/** An in-memory stand-in for the three database functions and the one table the search reads. */
function gallery(photos: FakePhoto[], opts: { embeds?: boolean; matchFails?: boolean } = {}) {
	const embedded: string[] = [];
	const result = (data: unknown) => Promise.resolve({ data, error: null });

	function rpc(name: string, args: Record<string, unknown>) {
		if (name === 'find_photos_by_jersey') {
			return result(
				photos
					.filter((p) => p.jerseys.includes(String(args.p_jersey)) && p.album_key !== 'private')
					.filter((p) => args.p_sport === null || p.sport_type === args.p_sport)
					.sort((a, b) => b.quality_score - a.quality_score)
					.slice(0, args.p_limit as number)
			);
		}
		assert.equal(name, 'match_photos_hybrid');
		if (opts.matchFails) return Promise.resolve({ data: null, error: { message: 'down' } });
		// Every filter applies before the count, as the function's iterative index scan does.
		return result(
			photos
				.filter((p) => p.matches)
				.filter((p) => !args.p_sport || p.sport_type === args.p_sport)
				.filter((p) => !args.p_play_type || p.play_type === args.p_play_type)
				.filter((p) => !args.p_category || p.photo_category === args.p_category)
				.slice(0, args.match_count as number)
		);
	}

	// Filters, then order, then limit, whatever order they were called in, as the real one does.
	function from() {
		const keep: ((p: FakePhoto) => boolean)[] = [];
		let orderBy: string | null = null;
		let max = Infinity;
		const field = (p: FakePhoto, column: string) => p[column as keyof FakePhoto];
		const builder = {
			select: () => builder,
			in(column: string, values: string[]) {
				keep.push((p) => values.includes(String(field(p, column))));
				return builder;
			},
			eq(column: string, value: unknown) {
				keep.push((p) => field(p, column) === value);
				return builder;
			},
			not(column: string, op: string, value: string | null) {
				const excluded = value?.slice(1, -1).split(',') ?? [];
				keep.push((p) =>
					op === 'is' ? field(p, column) !== null : !excluded.includes(String(field(p, column)))
				);
				return builder;
			},
			order(column: string) {
				orderBy = column;
				return builder;
			},
			limit(n: number) {
				max = n;
				return builder;
			},
			then(done: (r: { data: FakePhoto[]; error: null }) => unknown) {
				const by = orderBy;
				const rows = photos
					.filter((p) => keep.every((k) => k(p)))
					.sort((a, b) =>
						by ? Number(field(b, by)) - Number(field(a, by)) : a.photo_id.localeCompare(b.photo_id)
					)
					.slice(0, max);
				return done({ data: rows, error: null });
			}
		};
		return builder;
	}

	const deps = {
		db: { rpc, from },
		embed: async (text: string) => {
			embedded.push(text);
			return opts.embeds === false ? null : [1];
		},
		getUnlistedAlbumKeys: async () => ['private'],
		excludeUnlisted: (query: ReturnType<typeof from>, keys: string[]) =>
			query.not('album_key', 'in', `(${keys.join(',')})`)
	} as unknown as PhotoMatchDeps;

	return {
		embedded,
		find: async (input: Parameters<typeof searchChatPhotos>[0]) =>
			(await searchChatPhotos(input, deps)).map((r) => r.photo_id)
	};
}

// The live failure of 2026-12-15: this exact call returned mostly soccer goalies.
const DIVING_SAVE = {
	query: 'diving save near the sideline',
	sport_type: 'volleyball',
	play_type: 'dig'
};

test('a description keeps the sport: closer matches from another sport are not returned', async () => {
	const g = gallery([
		...many(24, 'goalie', { sport_type: 'soccer' }),
		...many(5, 'dive', { play_type: 'dig' })
	]);
	assert.deepEqual(await g.find(DIVING_SAVE), ['dive0', 'dive1', 'dive2', 'dive3', 'dive4']);
});

test('photos with the play label come first, and unlabelled matches still follow', async () => {
	const g = gallery([
		photo('unlabelled'),
		photo('mislabelled', { play_type: 'pass' }),
		photo('labelled', { play_type: 'dig' })
	]);
	assert.deepEqual(await g.find(DIVING_SAVE), ['labelled', 'unlabelled', 'mislabelled']);
});

test('category orders a description the same way', async () => {
	const g = gallery([photo('action'), photo('cheer', { photo_category: 'celebration' })]);
	assert.deepEqual(await g.find({ query: 'teammates cheering', photo_category: 'celebration' }), [
		'cheer',
		'action'
	]);
});

test('a description with no sport returns the closest matches from any sport, in order', async () => {
	const g = gallery([
		photo('z-soccer', { sport_type: 'soccer' }),
		photo('m-volleyball'),
		photo('a-portrait', { sport_type: null }),
		photo('unrelated', { matches: false, quality_score: 10 })
	]);
	assert.deepEqual(await g.find({ query: 'dramatic lighting' }), [
		'z-soccer',
		'm-volleyball',
		'a-portrait'
	]);
	assert.deepEqual(g.embedded, ['dramatic lighting']);
});

test('the sport and the jersey number are named in the text that gets matched', async () => {
	const g = gallery([photo('a', { sport_type: 'cross_country', jerseys: ['7'] })]);
	await g.find({ query: 'muddy hill', sport_type: 'cross_country' });
	await g.find({ query: 'muddy hill', sport_type: 'cross_country', jersey_number: 7 });
	assert.deepEqual(g.embedded, [
		'cross country, muddy hill',
		'cross country, player number 7, muddy hill'
	]);
});

test('a description that matches nothing finds nothing, not the best unrelated photos', async () => {
	const g = gallery([photo('unrelated', { matches: false, quality_score: 10 })]);
	assert.deepEqual(await g.find({ query: 'golf swing', sport_type: 'volleyball' }), []);
});

test('a jersey number is kept when there is a description', async () => {
	const g = gallery([
		photo('someone-else', { play_type: 'dig' }),
		photo('seven-diving', { jerseys: ['7'] }),
		photo('seven-standing', { jerseys: ['7'], matches: false, quality_score: 10 })
	]);
	assert.deepEqual(await g.find({ ...DIVING_SAVE, jersey_number: 7 }), ['seven-diving']);
});

test('a player none of whose photos match the description still gets their own photos', async () => {
	const g = gallery([
		photo('someone-else'),
		photo('seven-standing', { jerseys: ['7'], matches: false })
	]);
	assert.deepEqual(await g.find({ query: 'diving', jersey_number: 7 }), ['seven-standing']);
	assert.deepEqual(await g.find({ query: 'diving', jersey_number: 99 }), []);
});

test('jersey and sport combine before the lookup is cut to size', async () => {
	const g = gallery([
		...many(150, 'volleyball', { jerseys: ['12'], quality_score: 9 }),
		...many(3, 'hoops', { jerseys: ['12'], sport_type: 'basketball', quality_score: 1 })
	]);
	assert.deepEqual(await g.find({ jersey_number: 12, sport_type: 'basketball' }), [
		'hoops0',
		'hoops1',
		'hoops2'
	]);
});

test('with no description, every filter is exact and the best photos come first', async () => {
	const g = gallery([
		photo('good-spike', { play_type: 'spike', quality_score: 6 }),
		photo('best-spike', { play_type: 'spike', quality_score: 9 }),
		photo('best-block', { play_type: 'block', quality_score: 10 })
	]);
	assert.deepEqual(await g.find({ play_type: 'spike' }), ['best-spike', 'good-spike']);
});

test('when the description cannot be searched, the filters still apply', async () => {
	const photos = [photo('goalie', { sport_type: 'soccer' }), photo('dive', { play_type: 'dig' })];
	assert.deepEqual(await gallery(photos, { embeds: false }).find(DIVING_SAVE), ['dive']);
	assert.deepEqual(await gallery(photos, { matchFails: true }).find(DIVING_SAVE), ['dive']);
});

test('photos in unlisted albums and unprocessed photos never appear, on any path', async () => {
	const g = gallery([
		photo('private', { album_key: 'private', play_type: 'dig', jerseys: ['7'], quality_score: 10 }),
		photo('unprocessed', { sharpness: null, play_type: 'dig', jerseys: ['7'], quality_score: 10 }),
		photo('public', { play_type: 'dig', jerseys: ['7'] })
	]);
	for (const input of [
		DIVING_SAVE,
		{ query: 'diving' },
		{ query: 'diving', jersey_number: 7 },
		{ play_type: 'dig' },
		{ jersey_number: 7 }
	]) {
		assert.deepEqual(await g.find(input), ['public'], JSON.stringify(input));
	}
});

test('one search returns at most one grid of photos', async () => {
	const g = gallery(many(60, 'p', { play_type: 'dig' }));
	assert.equal((await g.find(DIVING_SAVE)).length, CHAT_RESULT_LIMIT);
	assert.equal((await g.find({ play_type: 'dig' })).length, CHAT_RESULT_LIMIT);
});
