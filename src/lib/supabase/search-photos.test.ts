/**
 * The gallery search box, from the typed words to the page of photos. `searchPhotos` runs as
 * written, loaded through Vite for its `$env` imports; only the network under it is fake.
 */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ViteDevServer } from 'vite';
import type { QueryPlan } from '$lib/search/query-planner';
import type * as ServerModule from './server';

interface FakePhoto {
	photo_id: string;
	/** Words a description must contain for this photo to match it. */
	looks: string;
	sport_type: string;
	play_type: string | null;
	photo_category: string;
	album_key: string;
	album_name: string;
	visible_text_flat: string;
	sharpness: number | null;
	/** The numbers and shirt colors seen in the photo. */
	jerseys: Array<{ number: string; color: string }>;
}

const photo = (photo_id: string, over: Partial<FakePhoto> = {}): FakePhoto => ({
	photo_id,
	looks: 'dramatic lighting',
	sport_type: 'volleyball',
	play_type: null,
	photo_category: 'action',
	album_key: 'open',
	album_name: 'Open Gym',
	visible_text_flat: '',
	sharpness: 8,
	jerseys: [],
	...over
});
const many = (n: number, prefix: string, over: Partial<FakePhoto> = {}) =>
	Array.from({ length: n }, (_, i) => photo(`${prefix}${String(i).padStart(2, '0')}`, over));

let gallery: FakePhoto[];
/** What the planner answers; null is an outage. */
let plan: Partial<QueryPlan> | null;
/** Every text that was turned into a vector. A vector here is that text's place in the list. */
let embedded: string[];

/**
 * The search function: the photos the description matches, in gallery order with a named sport's
 * photos closer. Every filter applies before the count, as its iterative index scan does. The real
 * one also hides unlisted albums from this key. This one does not, so that the app's own gate is
 * what the tests check.
 */
function matchPhotos(args: Record<string, unknown>) {
	const text = embedded[(args.query_embedding as number[])[0]];
	const albums = args.p_album_keys as string[] | null;
	return gallery
		.filter((p) => text.includes(p.looks))
		.filter((p) => !args.p_sport || p.sport_type === args.p_sport)
		.filter((p) => !args.p_play_type || p.play_type === args.p_play_type)
		.filter((p) => !args.p_category || p.photo_category === args.p_category)
		.filter((p) => !args.p_album_key || p.album_key === args.p_album_key)
		.filter((p) => !albums || albums.includes(p.album_key))
		.sort((a, b) => Number(text.includes(b.sport_type)) - Number(text.includes(a.sport_type)))
		.slice(0, args.match_count as number)
		.map((p) => ({ photo_id: p.photo_id, similarity: 0.4 }));
}

/** The sightings function: it knows number, album, sport and color, and says nothing of play or category. */
function findByJersey(args: Record<string, unknown>) {
	return gallery
		.filter((p) => p.sharpness !== null && p.album_key !== 'private')
		.filter((p) => p.jerseys.some((j) => j.number === args.p_jersey && (!args.p_team_color || j.color === args.p_team_color)))
		.filter((p) => !args.p_sport || p.sport_type === args.p_sport)
		.filter((p) => !args.p_album_key || p.album_key === args.p_album_key)
		.slice(args.p_offset as number, (args.p_offset as number) + (args.p_limit as number))
		.map(({ photo_id, album_key, album_name, sport_type }) => ({ photo_id, album_key, album_name, sport_type }));
}

/** Rows of photo_metadata for a PostgREST query string. Understands only the filters used here. */
function readPhotos(params: URLSearchParams) {
	const field = (p: FakePhoto, column: string) => String(p[column as keyof FakePhoto] ?? '');
	const nameMatch = (p: FakePhoto, branch: string) =>
		[...branch.matchAll(/(\w+)\.(not\.)?imatch\.(?:"([^"]*)"|([^,)]*))/g)].every(
			([, column, not, quoted, bare]) =>
				new RegExp((quoted ?? bare).replace(/\\y/g, '\\b'), 'i').test(field(p, column)) !== !!not
		);
	return gallery.filter((p) =>
		[...params].every(([column, value]) => {
			if (['select', 'order', 'limit', 'offset'].includes(column)) return true;
			if (column === 'or') return value.split('and(').slice(1).some((b) => nameMatch(p, b));
			if (value === 'not.is.null') return p[column as keyof FakePhoto] !== null;
			const [, op, list] = value.match(/^(eq|in|not\.in)\.(.*)$/) ?? assert.fail(`${column}=${value}`);
			if (op === 'eq') return field(p, column) === list;
			const listed = list.slice(1, -1).split(',').includes(field(p, column));
			return op === 'in' ? listed : !listed;
		})
	);
}

async function fakeNetwork(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const request = new Request(input, init);
	const { hostname, pathname, searchParams } = new URL(request.url);
	const body = request.method === 'POST' ? await request.json() : null;
	if (hostname === 'openrouter.ai') {
		if (pathname.endsWith('/embeddings')) {
			embedded.push(body.input);
			return Response.json({ data: [{ embedding: Array(768).fill(embedded.length - 1) }] });
		}
		if (!plan) return new Response('down', { status: 503 });
		return Response.json({ choices: [{ message: { content: JSON.stringify(plan) } }] });
	}
	assert.equal(hostname, 'gallery.test', `unexpected request to ${request.url}`);
	const path = pathname.replace('/rest/v1/', '');
	if (path === 'rpc/match_photos_hybrid') return Response.json(matchPhotos(body));
	if (path === 'rpc/find_photos_by_jersey') return Response.json(findByJersey(body));
	if (path === 'album_settings') return Response.json([{ album_key: 'private' }]);
	if (path === 'team_aliases') return Response.json([]);
	assert.equal(path, 'photo_metadata');
	const rows = readPhotos(searchParams);
	const headers = { 'content-range': `*/${rows.length}` };
	if (request.method === 'HEAD') return new Response(null, { headers });
	const offset = Number(searchParams.get('offset') ?? 0);
	return Response.json(rows.slice(offset, offset + Number(searchParams.get('limit') ?? 1000)), { headers });
}

let vite: ViteDevServer;
let searchPhotos: typeof ServerModule.searchPhotos;
let searchByJersey: typeof ServerModule.searchByJersey;
const realFetch = globalThis.fetch;

before(async () => {
	process.env.VITE_SUPABASE_URL = 'https://gallery.test';
	process.env.VITE_SUPABASE_ANON_KEY = 'test';
	process.env.OPENROUTER_API_KEY = 'test';
	globalThis.fetch = fakeNetwork;
	vite = await createServer({ server: { middlewareMode: true, ws: false }, logLevel: 'error' });
	({ searchPhotos, searchByJersey } = (await vite.ssrLoadModule('/src/lib/supabase/server.ts')) as typeof ServerModule);
});
after(async () => {
	globalThis.fetch = realFetch;
	await vite.close();
});
beforeEach(() => {
	gallery = [];
	plan = null;
	embedded = [];
});

async function search(
	query: string,
	filters: Parameters<typeof searchPhotos>[1] = {},
	offset = 0
) {
	const { photos, ...rest } = await searchPhotos(query, filters, { limit: 24, offset });
	return { ids: photos.map((p) => p.id), ...rest };
}

// "dramatic lighting volleyball" showed 8 photos on 2026-12-15: the closest 40 were mostly other sports.
test('a description that names a sport fills the page from that sport', async () => {
	gallery = [...many(60, 'golf', { sport_type: 'golf' }), ...many(30, 'vb')];
	plan = { sport: 'volleyball', semantic_text: 'dramatic lighting' };
	const found = await search('dramatic lighting volleyball');
	assert.equal(found.ids.length, 24);
	assert.ok(found.ids.every((id) => id.startsWith('vb')));
	assert.deepEqual(embedded, ['volleyball, dramatic lighting']);
});

test('a description with no sport returns the closest photos of any sport', async () => {
	gallery = [photo('golf', { sport_type: 'golf' }), photo('vb'), photo('plain', { looks: 'huddle' })];
	plan = { semantic_text: 'dramatic lighting' };
	assert.deepEqual((await search('dramatic lighting')).ids, ['golf', 'vb']);
	assert.deepEqual(embedded, ['dramatic lighting']);
});

// The planner reads "save" as a soccer play, which no volleyball photo is labelled with.
test('a play no photo of the sport is labelled with does not hide the matches', async () => {
	gallery = [photo('keeper', { looks: 'diving', sport_type: 'soccer', play_type: 'save' }), ...many(3, 'dive', { looks: 'diving', play_type: 'dig' })];
	plan = { sport: 'volleyball', play_type: 'save', photo_category: 'action', semantic_text: 'diving save' };
	const found = await search('diving save volleyball');
	assert.deepEqual(found.ids, ['dive00', 'dive01', 'dive02']);
	assert.equal(found.searchMode, 'semantic');
	assert.equal(found.parsedDescription, 'Interpreted as volleyball · “diving save”');
});

test('photos with the play label come first and the other matches follow', async () => {
	gallery = [photo('unlabelled'), photo('header', { play_type: 'header' })].map((p) => ({ ...p, looks: 'header', sport_type: 'soccer' }));
	plan = { sport: 'soccer', play_type: 'header', semantic_text: 'header' };
	assert.deepEqual((await search('soccer header')).ids, ['header', 'unlabelled']);
});

test('the total counts every match and the next page continues where the first stopped', async () => {
	gallery = many(40, 'vb');
	plan = { sport: 'volleyball', semantic_text: 'dramatic lighting' };
	const first = await search('dramatic lighting volleyball');
	const second = await search('dramatic lighting volleyball', {}, 24);
	assert.deepEqual([first.totalCount, second.totalCount], [40, 40]);
	assert.deepEqual([...first.ids, ...second.ids], gallery.map((p) => p.photo_id));
	const past = await search('dramatic lighting volleyball', {}, 48);
	assert.deepEqual([past.ids, past.totalCount], [[], 40]);
});

test('filters set on the page still filter', async () => {
	gallery = [
		photo('spike', { play_type: 'spike' }),
		photo('candid', { photo_category: 'candid' }),
		photo('college', { album_key: 'college' })
	];
	plan = { sport: 'volleyball', play_type: 'dig', photo_category: 'action', semantic_text: 'dramatic lighting' };
	const ids = async (filters: Parameters<typeof search>[1]) => (await search('dramatic lighting volleyball', filters)).ids;
	assert.deepEqual(await ids({ playTypes: ['spike'] as never }), ['spike']);
	assert.deepEqual(embedded, ['volleyball, spike, dramatic lighting']);
	assert.deepEqual(await ids({ photoCategory: 'candid' as never }), ['candid']);
	assert.deepEqual(await ids({ albumKeys: ['college'] }), ['college']);
});

// "dramatic lighting" with the College level filter showed 1 photo on 2026-12-15: the level's albums
// filtered the search's 40 closest photos, which came from every level.
test('a level or division filter fills the page from its albums', async () => {
	gallery = [...many(60, 'open'), ...many(30, 'college', { album_key: 'college' })];
	plan = { semantic_text: 'dramatic lighting' };
	const found = await search('dramatic lighting', { albumKeys: ['college'] });
	assert.equal(found.ids.length, 24);
	assert.ok(found.ids.every((id) => id.startsWith('college')), found.ids.join());
	assert.equal(found.totalCount, 30);
});

test('a level or division that no album has matches no photo', async () => {
	gallery = many(5, 'open');
	plan = { semantic_text: 'dramatic lighting' };
	assert.deepEqual((await search('dramatic lighting', { albumKeys: [] })).ids, []);
});

// 14 photos of teams in color answered this on 2026-12-15, before the planner was ever asked.
test('a list of uniform colors stored as in-frame text does not count as a name', async () => {
	gallery = [
		photo('uniforms', { looks: 'none', visible_text_flat: 'red black white' }),
		photo('monochrome', { looks: 'black and white' })
	];
	plan = { sport: 'volleyball', semantic_text: 'black and white' };
	assert.deepEqual((await search('black and white volleyball photos')).ids, ['monochrome']);
});

test('names still answer from the album name and from text in the frame', async () => {
	gallery = [
		photo('album', { album_name: 'MSOE vs Aurora - Mar 21' }),
		photo('jersey-back', { visible_text_flat: 'white 12' }),
		photo('one-word', { visible_text_flat: 'white' })
	];
	assert.deepEqual((await search('msoe aurora')).ids, ['album']);
	assert.deepEqual((await search('white')).ids, ['jersey-back', 'one-word']);
	assert.deepEqual(embedded, []);
});

test('with the planner down, the words as typed are matched inside the sport, page by page', async () => {
	gallery = [...many(20, 'golf', { sport_type: 'golf' }), ...many(30, 'vb')];
	const first = await search('dramatic lighting volleyball');
	const second = await search('dramatic lighting volleyball', {}, 24);
	assert.deepEqual([...first.ids, ...second.ids], many(30, 'vb').map((p) => p.photo_id));
	assert.equal(first.parsedDescription, 'Results similar to “dramatic lighting volleyball”');
});

test('photos in unlisted albums and unprocessed photos never appear or count', async () => {
	gallery = [
		photo('private', { album_key: 'private', album_name: 'Secret Banquet' }),
		photo('unprocessed', { sharpness: null }),
		photo('public')
	];
	const described = { semantic_text: 'dramatic lighting' };
	for (const next of [described, { ...described, sport: 'volleyball' as const, play_type: 'dig' }, null]) {
		plan = next;
		const found = await search('dramatic lighting');
		assert.deepEqual([found.ids, found.totalCount], [['public'], 1], JSON.stringify(next));
	}
	plan = null;
	assert.deepEqual((await search('secret banquet')).ids, []);
});

const twelve = [{ number: '12', color: 'blue' }];
/** 450 photos of #12, so the tag lookup takes several requests; every 50th is a dig. */
const numberTwelve = () => [
	...Array.from({ length: 450 }, (_, i) =>
		photo(`n${String(i).padStart(3, '0')}`, { jerseys: twelve, play_type: i % 50 === 0 ? 'dig' : 'spike', album_key: i < 100 ? 'finals' : 'open' })
	),
	photo('cheer', { jerseys: twelve, photo_category: 'celebration' }),
	photo('other-dig', { jerseys: [{ number: '7', color: 'red' }], play_type: 'dig' })
];
const digs = ['n000', 'n050', 'n100', 'n150', 'n200', 'n250', 'n300', 'n350', 'n400'];

// On 2026-12-24 "number 12" with dig, with celebration and alone all returned the same 1,063 photos.
test('a play or a celebration typed beside a number narrows it, with the planner up or down', async () => {
	gallery = numberTwelve();
	for (const planned of [false, true]) {
		plan = planned ? { jersey_number: '12', play_type: 'dig' } : null;
		const dig = await search('number 12 dig');
		assert.deepEqual([dig.ids, dig.totalCount, dig.parsedDescription], [digs, 9, 'Jersey #12 · Dig']);
		plan = planned ? { jersey_number: '12', photo_category: 'celebration' } : null;
		assert.deepEqual((await search('number 12 celebration')).ids, ['cheer']);
	}
	plan = null;
	const all = await search('number 12');
	assert.deepEqual([all.totalCount, all.leftOut], [451, undefined]);
	assert.equal((await search('number 12 spike')).parsedDescription, 'Jersey #12 · Attack');
});

test('the filters set on the page narrow a number and are never dropped', async () => {
	gallery = numberTwelve();
	const page = { limit: 4, offset: 4 };
	const second = await searchByJersey('12', { playTypes: ['dig'] }, page);
	assert.deepEqual([second.photos.map((p) => p.id), second.totalCount], [digs.slice(4, 8), 9]);
	assert.equal((await searchByJersey('12', { playTypes: ['dig'], albumKeys: ['finals'] }, page)).totalCount, 2);
	assert.equal((await searchByJersey('12', { albumKeys: [] }, page)).totalCount, 0);
	assert.equal((await search('number 12 dig', { photoCategory: 'portrait' })).totalCount, 0);
});

test('when the typed play or color finds nothing, the number is shown without it and says so', async () => {
	gallery = numberTwelve();
	const noServe = await search('number 12 serve');
	assert.equal(noServe.totalCount, 451);
	assert.equal(noServe.leftOut, 'No photos match Jersey #12 · Serve. Showing Jersey #12.');
	plan = { jersey_number: '12', team_color: 'green', play_type: 'dig' };
	const noGreen = await search('#12 in green digging');
	assert.deepEqual([noGreen.totalCount, noGreen.leftOut], [9, 'No photos match Jersey #12 in green · Dig. Showing Jersey #12 · Dig.']);
});

test('the words for a hit find the photos tagged spike', async () => {
	gallery = [photo('hit', { play_type: 'spike' }), photo('dig', { play_type: 'dig' })];
	for (const word of ['spike', 'attack', 'hitting']) assert.deepEqual((await search(word)).ids, ['hit'], word);
	assert.deepEqual(embedded, []);
});
