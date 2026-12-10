import assert from 'node:assert/strict';
import test from 'node:test';
import { containsPattern, searchAlbumPhotoRows } from './album-search.server';

type Row = { photo_id: string; image_key: string; photo_date: string; album_key: string; caption: string; photo_category: string; play_type: string | null; jerseys: string[] };

const album = 'q9ui0Z';
const rows: Row[] = [
	{ photo_id: 'a', image_key: 'DSC00825', photo_date: '2026-11-21T10:00:00', album_key: album, caption: 'Players celebrate a point.', photo_category: 'celebration', play_type: null, jerseys: ['12'] },
	{ photo_id: 'b', image_key: 'DSC00900', photo_date: '2026-11-21T09:00:00', album_key: album, caption: 'A blocker reaches over the net.', photo_category: 'action', play_type: 'block', jerseys: [] },
	{ photo_id: 'c', image_key: 'DSC00950', photo_date: '2026-11-21T11:00:00', album_key: album, caption: 'Team huddles by the bench.', photo_category: 'celebration', play_type: null, jerseys: [] },
	{ photo_id: 'd', image_key: 'DSC01000', photo_date: '2026-11-21T12:00:00', album_key: album, caption: 'Hitter #12 swings.', photo_category: 'action', play_type: 'attack', jerseys: ['12'] },
	// Same file name, another album: must never leak in.
	{ photo_id: 'x', image_key: 'DSC00825', photo_date: '2026-11-21T08:00:00', album_key: 'other', caption: 'Players celebrate a point.', photo_category: 'celebration', play_type: null, jerseys: ['12'] }
];

const like = (value: string, pattern: string) => {
	const body = pattern.slice(1, -1).replace(/\\([\\%_])/g, '$1').toLowerCase();
	return value.toLowerCase().includes(body);
};

function fakeClient(options: { fail?: boolean } = {}) {
	const queries: Array<Array<[string, ...unknown[]]>> = [];
	const client = {
		from() {
			const filters: Array<[string, ...unknown[]]> = [];
			queries.push(filters);
			let embedJersey = false;
			const builder = {
				select(columns: string) { embedJersey = columns.includes('photo_jersey_sightings!inner'); filters.push(['select', columns]); return builder; },
				eq(column: string, value: unknown) { filters.push(['eq', column, value]); return builder; },
				not(column: string, op: string, value: unknown) { filters.push(['not', column, op, value]); return builder; },
				ilike(column: string, pattern: string) { filters.push(['ilike', column, pattern]); return builder; },
				in(column: string, values: unknown[]) { filters.push(['in', column, values]); return builder; },
				limit(n: number) { filters.push(['limit', n]); return builder; },
				then(resolve: (value: unknown) => void) {
					if (options.fail) return resolve({ data: null, error: { message: 'down' } });
					const data = rows.filter((row) => filters.every(([op, column, a]) => {
						if (op === 'eq' && column === 'photo_jersey_sightings.jersey_number') return row.jerseys.includes(String(a));
						if (op === 'eq') return (row as Record<string, unknown>)[column as string] === a;
						if (op === 'ilike') return like(String((row as Record<string, unknown>)[column as string]), String(a));
						if (op === 'in') return (a as unknown[]).includes((row as Record<string, unknown>)[column as string]);
						return true;
					})).map(({ jerseys, ...photo }) => (embedJersey ? { ...photo, photo_jersey_sightings: jerseys.map((n) => ({ jersey_number: n })) } : photo));
					resolve({ data, error: null });
				}
			};
			return builder;
		}
	};
	return { client: client as never, queries };
}

const ids = (found: Array<{ photo_id: string }>) => found.map((row) => row.photo_id);

test('a word that names a category finds the photos tagged with it, not only caption text', async () => {
	const { client } = fakeClient();
	// The reported bug: the captions say "celebrate", the tag says celebration.
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, 'celebration')), ['a', 'c']);
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, 'Celebrating')), ['a', 'c']);
});

test('caption words and photo numbers still match as text, combined with tags', async () => {
	const { client } = fakeClient();
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, 'huddles')), ['c']);
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, '00825')), ['a']);
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, 'DSC00825')), ['a']);
	// "block" finds the tagged block and the caption's "blocker", once each.
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, 'block')), ['b']);
});

test('a jersey number matches sightings and caption text, in capture order', async () => {
	const { client, queries } = fakeClient();
	assert.deepEqual(ids(await searchAlbumPhotoRows(client, album, '#12')), ['a', 'd']);
	const jersey = queries.find((q) => q.some(([op, column]) => op === 'eq' && column === 'photo_jersey_sightings.jersey_number'));
	assert.ok(jersey, 'the sightings lookup ran');
	const found = await searchAlbumPhotoRows(client, album, '#12');
	assert.ok(found.every((row) => !('photo_jersey_sightings' in row)), 'the embedded sightings are not returned as photo fields');
});

test('every lookup stays inside the album and skips unprocessed photos', async () => {
	const { client, queries } = fakeClient();
	const found = await searchAlbumPhotoRows(client, album, 'celebration #12');
	assert.ok(!ids(found).includes('x'), 'a shared file name in another album never leaks in');
	assert.ok(queries.length >= 3);
	for (const query of queries) {
		assert.ok(query.some(([op, column, value]) => op === 'eq' && column === 'album_key' && value === album), 'scoped to the album');
		assert.ok(query.some(([op, column]) => op === 'not' && column === 'sharpness'), 'unprocessed photos excluded');
	}
});

test('nonsense finds nothing, an empty query runs nothing, and a failure is an error, not an empty result', async () => {
	const { client, queries } = fakeClient();
	assert.deepEqual(await searchAlbumPhotoRows(client, album, 'zzqx'), []);
	const before = queries.length;
	assert.deepEqual(await searchAlbumPhotoRows(client, album, '   '), []);
	assert.equal(queries.length, before);
	await assert.rejects(searchAlbumPhotoRows(fakeClient({ fail: true }).client, album, 'celebration'));
});

test('wildcards in a query match literally', () => {
	assert.equal(containsPattern('50%'), '%50\\%%');
	assert.equal(containsPattern('DSC_0825'), '%DSC\\_0825%');
	assert.equal(containsPattern('a*b'), '%ab%');
	assert.equal(containsPattern('back\\slash'), '%back\\\\slash%');
});
