import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_CAPTION_CORRECTIONS } from './caption-contract';
import { extractOne } from './ingest-extraction';

function completion(obj: Record<string, unknown>, cost: number) {
	return {
		choices: [{ message: { content: JSON.stringify(obj) } }],
		usage: { cost }
	};
}

function fakeResponse(payload: unknown): Response {
	return {
		ok: true,
		status: 200,
		json: async () => payload,
		text: async () => JSON.stringify(payload)
	} as unknown as Response;
}

const VALID_ALT_TEXT = 'A player in white blocks near the net as a teammate in navy watches.';

const BASE = {
	photo_category: 'candid',
	play_type: null,
	sharpness: 7,
	composition_score: 6,
	exposure_accuracy: 7,
	emotional_impact: 5,
	players: [],
	visible_text: [],
	alt_text: VALID_ALT_TEXT
};

test('extractOne corrects a contract-violating caption conversationally', async () => {
	const calls: any[] = [];
	const responses = [
		completion({ ...BASE, caption: 'A family poses happily for a photo.' }, 1),
		completion({ ...BASE, caption: 'A man, a woman, and two children pose in front of a banner.' }, 2)
	];
	const fetchImpl = (async (_url: any, init: any) => {
		calls.push(JSON.parse(init.body));
		return fakeResponse(responses[calls.length - 1]);
	}) as unknown as typeof fetch;

	const result = await extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl });
	assert.equal(result.extraction.caption, 'A man, a woman, and two children pose in front of a banner.');
	assert.equal(result.cost, 3);
	assert.equal(calls.length, 2);
	// The retry must carry the model's own bad answer plus the correction message.
	assert.equal(calls[1].messages.length, 3);
	assert.equal(calls[1].messages[0].role, 'user');
	assert.ok(Array.isArray(calls[1].messages[0].content));
	assert.equal(calls[1].messages[0].content[1].type, 'image_url');
	assert.equal(calls[1].messages[1].role, 'assistant');
	assert.match(calls[1].messages[2].content, /visible-facts/);
	assert.match(calls[1].messages[2].content, /"family"/);
});

test('extractOne throws the contract error after exhausting corrections', async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return fakeResponse(completion({ ...BASE, caption: 'A proud family celebrates the winning point.' }, 1));
	}) as unknown as typeof fetch;

	await assert.rejects(
		() => extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl }),
		/caption contract: relationship-claim/
	);
	assert.equal(calls, MAX_CAPTION_CORRECTIONS + 1);
});

test('extractOne corrects a jersey-number alt_text conversationally, leaving a valid caption alone', async () => {
	const calls: any[] = [];
	const responses = [
		completion({ ...BASE, caption: 'A player in red, number 12, digs near the sideline.', alt_text: 'A player in red digs near the sideline as numbers 3 and 12 watch.' }, 1),
		completion({ ...BASE, caption: 'A player in red, number 12, digs near the sideline.', alt_text: 'A player in red digs near the sideline as teammates watch.' }, 2)
	];
	const fetchImpl = (async (_url: any, init: any) => {
		calls.push(JSON.parse(init.body));
		return fakeResponse(responses[calls.length - 1]);
	}) as unknown as typeof fetch;

	const result = await extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl });
	assert.equal(result.extraction.alt_text, 'A player in red digs near the sideline as teammates watch.');
	// The caption never violated its own contract, so only the alt_text correction message is sent.
	assert.match(calls[1].messages[2].content, /alt-text rule/);
	assert.doesNotMatch(calls[1].messages[2].content, /visible-facts rule/);
});

test('extractOne throws the alt-text contract error after exhausting corrections', async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return fakeResponse(
			completion({ ...BASE, caption: 'A player in white, number 9, blocks at the net.', alt_text: 'A player wearing #9 blocks at the net.' }, 1)
		);
	}) as unknown as typeof fetch;

	await assert.rejects(
		() => extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl }),
		/alt text contract: jersey-number/
	);
	assert.equal(calls, MAX_CAPTION_CORRECTIONS + 1);
});

// 36 words; the first sentence alone is 25. The real DSC00650 caption, Lewis vs Loyola 2026-11-15.
const LONG_CAPTION =
	'A player in a black top and red shorts reaches for the ball, with another player in a black top and red shorts also reaching. A player in a black top and red shorts is visible.';

test('extractOne keeps the leading sentences of a too-long caption after corrections run out', async () => {
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return fakeResponse(completion({ ...BASE, caption: LONG_CAPTION }, 1));
	}) as unknown as typeof fetch;

	const result = await extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl });
	assert.equal(
		result.extraction.caption,
		'A player in a black top and red shorts reaches for the ball, with another player in a black top and red shorts also reaching.'
	);
	assert.equal(result.extraction.alt_text, VALID_ALT_TEXT);
	// No extra request: the trim happens locally on the final correction's answer.
	assert.equal(calls, MAX_CAPTION_CORRECTIONS + 1);
});

test('extractOne still throws too-long when the first sentence alone is over the limit', async () => {
	const oneSentence = LONG_CAPTION.replace('reaching. A player', 'reaching while a player');
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return fakeResponse(completion({ ...BASE, caption: oneSentence }, 1));
	}) as unknown as typeof fetch;

	await assert.rejects(
		() => extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl }),
		/caption contract: too-long/
	);
	assert.equal(calls, MAX_CAPTION_CORRECTIONS + 1);
});

test('extractOne uses an operator caption in place of a too-long model caption, with no correction round', async () => {
	const operatorCaption = 'A player in a black top and red shorts reaches for the ball beside a teammate in black.';
	const oneSentence = LONG_CAPTION.replace('reaching. A player', 'reaching while a player');
	let calls = 0;
	const fetchImpl = (async () => {
		calls++;
		return fakeResponse(completion({ ...BASE, caption: oneSentence }, 1));
	}) as unknown as typeof fetch;

	const result = await extractOne(Buffer.from('img'), { albumSport: null, apiKey: 'k', fetchImpl, operatorCaption });
	assert.equal(result.extraction.caption, operatorCaption);
	assert.equal(result.extraction.alt_text, VALID_ALT_TEXT);
	assert.equal(calls, 1);
});
