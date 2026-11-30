import assert from 'node:assert/strict';
import test from 'node:test';
import {
	assertCaptionContract,
	buildCaptionCorrectionMessage,
	captionWordCount,
	inspectCaption,
	trimCaptionToLimit,
	parseOperatorCaptions
} from './caption-contract';

test('accepts a short visible-facts caption', () => {
	const caption = 'A player in a red jersey, number 12, dives near the sideline while two teammates watch.';
	assert.equal(captionWordCount(caption), 16);
	assert.deepEqual(inspectCaption(caption), []);
	assert.doesNotThrow(() => assertCaptionContract(caption));
});

test('rejects inferred relationship, emotion, outcome, and aesthetic claims', () => {
	assert.deepEqual(
		inspectCaption('Two happy friends celebrate a stunning championship-winning score.').map((issue) => issue.code),
		['relationship-claim', 'emotion-claim', 'outcome-claim', 'aesthetic-claim']
	);
});

test('rejects swimwear garment names but keeps ordinary athletic wear', () => {
	assert.deepEqual(
		inspectCaption('A woman in a brown bikini digs a volleyball on a sandy court.').map((issue) => issue.code),
		['swimwear-term']
	);
	assert.deepEqual(inspectCaption('A player in brown digs a volleyball on a sandy court.'), []);
	assert.deepEqual(
		inspectCaption('A player in a black top and red shorts serves on the sand.'),
		[]
	);
	// A sports bra is standard kit on an indoor or grass court, not swimwear.
	assert.deepEqual(
		inspectCaption('A player in a blue sports bra and shorts prepares to serve on a grass court.'),
		[]
	);
});

test('correction message tells the model to keep the color and drop the garment', () => {
	const message = buildCaptionCorrectionMessage(
		inspectCaption('A woman in a brown bikini digs a volleyball on a sandy court.')
	);
	assert.match(message, /"bikini"/);
	assert.match(message, /Keep the color/);
	assert.match(message, /a player in navy/);
});

test('rejects captions over 30 words', () => {
	const caption = Array.from({ length: 31 }, (_, index) => `word${index + 1}`).join(' ');
	assert.equal(inspectCaption(caption)[0]?.code, 'too-long');
});

test('correction message names the flagged words and their rules', () => {
	const message = buildCaptionCorrectionMessage(inspectCaption('A happy family celebrates.'));
	assert.match(message, /"family"/);
	assert.match(message, /"happy"/);
	assert.match(message, /relationship/);
	assert.match(message, /ONLY JSON/);
});

test('correction message gives a compression instruction for too-long captions', () => {
	const caption = Array.from({ length: 31 }, (_, index) => `word${index + 1}`).join(' ');
	const message = buildCaptionCorrectionMessage(inspectCaption(caption));
	// Targets below the 30-word limit and forbids an unchanged resubmission: told only "30 or
	// fewer", a 31-word caption came back verbatim at temperature 0.
	assert.match(message, /25 words or fewer/);
	assert.match(message, /same caption will be rejected again/);
	assert.doesNotMatch(message, /flagged words/);
});

test('trimCaptionToLimit keeps leading whole sentences that fit', () => {
	const first = 'A player in black with red shorts jumps to hit the ball, while a player in black with yellow trim (#12) blocks.';
	assert.equal(trimCaptionToLimit(`${first} Another player in black with yellow trim (#10) is visible.`), first);
});

test('trimCaptionToLimit returns null when nothing fits or nothing would be dropped', () => {
	assert.equal(trimCaptionToLimit('A player serves.'), null);
	assert.equal(trimCaptionToLimit(`${'word '.repeat(31).trim()}. A player serves.`), null);
});

test('trimCaptionToLimit does not split at abbreviations or inside quoted text', () => {
	const noSeven =
		'A player in jersey No. 7 in a black top and red shorts jumps to spike the ball over the net while two blockers in white tops with blue trim reach up to block it.';
	assert.equal(trimCaptionToLimit(noSeven), null);

	const vs = 'A Lewis vs. Loyola banner hangs above a player in black serving from the end line. Fans in red fill the bleachers behind the far baseline.';
	assert.equal(trimCaptionToLimit(`${vs} Two referees stand near the post on the near side of the court.`), vs);

	const quoted =
		'A player in red holds a sign reading "Go Lewis! Beat Loyola." near the net while a teammate in black watches the serve.';
	assert.equal(trimCaptionToLimit(`${quoted} A referee in a white shirt stands on the stand beside the post.`), quoted);
});

test('trimCaptionToLimit refuses a kept fragment under the minimum length', () => {
	assert.equal(trimCaptionToLimit(`A player serves. ${'Word '.repeat(30).trim()}.`), null);
});

test('trimCaptionToLimit splits before a sentence that starts with a jersey number', () => {
	// The real final answer for JVA Reckoning DSC03140 (2026-11-29): 32 words in three sentences.
	const kept = 'Players in black and white tops jump at the net. #58 in black and #61 in black reach for the ball.';
	assert.equal(trimCaptionToLimit(`${kept} #17 in dark green and #4 in white are on court.`), kept);
	const digits = 'A player in black serves from the end line toward the far court. 17 players in white stand along the sideline.';
	assert.equal(trimCaptionToLimit(`${digits} A referee in a white shirt stands on the stand beside the post.`), digits);
});

test('parseOperatorCaptions keeps captions that pass the contract and refuses any that do not', () => {
	const caption = 'A man in a gray and black hoodie raises a fist while holding a blue tablet courtside.';
	assert.deepEqual([...parseOperatorCaptions({ DSC01037: ` ${caption} ` })], [['DSC01037', caption]]);
	assert.throws(() => parseOperatorCaptions({ DSC01862: 'word '.repeat(31) }), /operator caption for DSC01862: caption has 31 words/);
	assert.throws(() => parseOperatorCaptions({ DSC01862: 'A stunning serve.' }), /operator caption for DSC01862/);
	assert.throws(() => parseOperatorCaptions({ DSC01862: '' }), /operator caption for DSC01862/);
	assert.throws(() => parseOperatorCaptions(['A player serves.']), /expected a JSON object/);
});
