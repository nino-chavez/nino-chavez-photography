/**
 * Reader contract for AI search captions.
 *
 * Captions are retrieval data and public copy. They may describe visible
 * people, clothing, text, actions, and scene details; they must not turn a
 * single frame into claims about identity, relationships, emotions, outcomes,
 * or aesthetic merit.
 *
 * Clothing is a retrieval signal — at an indoor match the jersey number and
 * color are how a visitor finds themselves, and at a beach or pool event the
 * color of what someone wears carries that same job. COLOR is what the caption
 * needs; naming the swimwear garment adds nothing findable and turns a public
 * caption about an identifiable person into a description of their body.
 */

export type CaptionIssueCode =
	| 'empty'
	| 'too-long'
	| 'relationship-claim'
	| 'emotion-claim'
	| 'outcome-claim'
	| 'aesthetic-claim'
	| 'swimwear-term';

export interface CaptionIssue {
	code: CaptionIssueCode;
	message: string;
	match?: string;
}

/** Exported so alt-text-contract.ts can enforce the same relationship/emotion/outcome/aesthetic/
 * swimwear rules without a second copy of the regexes — one owner, per working-style. */
export const CLAIM_RULES: Array<{ code: CaptionIssueCode; message: string; pattern: RegExp }> = [
	{
		code: 'relationship-claim',
		message: 'a photo alone does not establish personal or family relationships',
		pattern: /\b(?:best\s+friends?|friends?|family|families|mother|mom|father|dad|daughter|son|sisters?|brothers?|siblings?|couple|husband|wife|boyfriend|girlfriend)\b/i
	},
	{
		code: 'emotion-claim',
		message: 'describe visible expression or action instead of assigning an emotion',
		pattern: /\b(?:happy|happily|proud|proudly|determined|excited|joyful|sad|disappointed|frustrated|angry|nervous|confident)\b/i
	},
	{
		code: 'outcome-claim',
		message: 'a single frame does not establish the result of a play or event',
		pattern: /\b(?:winner|winning|victory|victorious|champion|championship-winning|game-winning|match-winning|successful(?:ly)?)\b/i
	},
	{
		code: 'aesthetic-claim',
		message: 'search captions should describe visible facts, not market the image',
		pattern: /\b(?:cinematic|stunning|beautiful|beautifully|dramatic(?:ally)?|breathtaking|gorgeous)\b/i
	},
	{
		code: 'swimwear-term',
		// Ordinary athletic wear stays allowed — including a SPORTS bra, which is standard kit
		// on an indoor or grass court and names itself the same way a jersey does. Only the
		// garments whose naming describes the body rather than helping anyone find a photo.
		message: 'identify a person by the color of what they wear, not by naming swimwear',
		pattern: /\b(?:bikinis?|swimsuits?|swim\s?wear|bathing\s+suits?|speedos?|thongs?|lingerie|underwear|(?<!sports\s)bras?|briefs)\b/i
	}
];

export function captionWordCount(caption: string): number {
	return caption.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
}

export const MAX_CAPTION_WORDS = 30;

/** Word target when the model must shorten a caption: below the limit, so a near-miss converges. */
export const CAPTION_REWRITE_TARGET_WORDS = 25;

/** A kept sentence shorter than this is more likely a split fragment than a caption. */
const MIN_TRIMMED_WORDS = 8;
/** A period after one of these does not end a sentence ("No. 7", "Lewis vs. Loyola", "St. Xavier"). */
const ABBREVIATIONS = new Set(['no', 'vs', 'v', 'st', 'mt', 'ft', 'dr', 'mr', 'mrs', 'ms', 'jr', 'sr', 'u.s', 'etc']);

/**
 * Split at sentence ends only: [.!?] outside a quote, followed by whitespace and a capital letter or
 * a number ("#58 in black reaches…", "17 players…"), and not after an abbreviation or a
 * single-letter initial. "No. 7" stays whole because "no" is an abbreviation.
 */
export function splitCaptionSentences(caption: string): string[] {
	const text = String(caption ?? '').trim();
	const sentences: string[] = [];
	let start = 0;
	let inQuote = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (ch === '"') inQuote = !inQuote;
		else if (ch === '“') inQuote = true;
		else if (ch === '”') inQuote = false;
		if (inQuote || !'.!?'.includes(ch)) continue;
		const rest = text.slice(i + 1);
		if (!/^\s+(?:[A-Z]|#?\d)/.test(rest)) continue;
		const word = text.slice(start, i).split(/\s+/).pop()?.toLowerCase().replace(/^[^a-z]+/, '') ?? '';
		if (ch === '.' && (ABBREVIATIONS.has(word) || /^[a-z]$/.test(word))) continue;
		sentences.push(text.slice(start, i + 1).trim());
		start = i + 1;
	}
	const tail = text.slice(start).trim();
	if (tail) sentences.push(tail);
	return sentences;
}

/**
 * Keep the caption's leading whole sentences that fit within MAX_CAPTION_WORDS. Returns null when
 * the first sentence alone is too long, when what fits is under MIN_TRIMMED_WORDS, or when nothing
 * would be dropped. Removes words only, so it can never add a claim; anything named only in a
 * dropped sentence is lost.
 */
export function trimCaptionToLimit(caption: string): string | null {
	const sentences = splitCaptionSentences(caption);
	const kept: string[] = [];
	for (const sentence of sentences) {
		if (captionWordCount([...kept, sentence].join(' ')) > MAX_CAPTION_WORDS) break;
		kept.push(sentence);
	}
	if (!kept.length || kept.length === sentences.length) return null;
	const trimmed = kept.join(' ');
	return captionWordCount(trimmed) >= MIN_TRIMMED_WORDS ? trimmed : null;
}

export function inspectCaption(caption: string): CaptionIssue[] {
	const text = String(caption ?? '').trim();
	if (!text) return [{ code: 'empty', message: 'caption must be a non-empty sentence' }];
	// Printed words are visible evidence. Do not treat a quoted sign, jersey, or
	// scoreboard phrase as the model making that claim itself.
	const claimsText = text.replace(/"[^"]*"|“[^”]*”/g, ' ');

	const issues: CaptionIssue[] = [];
	const count = captionWordCount(text);
	if (count > MAX_CAPTION_WORDS) issues.push({ code: 'too-long', message: `caption has ${count} words; maximum is ${MAX_CAPTION_WORDS}` });

	for (const rule of CLAIM_RULES) {
		const match = claimsText.match(rule.pattern)?.[0];
		if (match) issues.push({ code: rule.code, message: rule.message, match });
	}
	return issues;
}

export function assertCaptionContract(caption: string): void {
	const issues = inspectCaption(caption);
	if (!issues.length) return;
	throw new Error(`caption contract: ${issues.map((issue) => `${issue.code}${issue.match ? ` (${JSON.stringify(issue.match)})` : ''}`).join(', ')}`);
}

/**
 * Parse a `--captions` file: `{ "<image key>": "<caption>" }`, written by the operator after looking at
 * a photo whose model caption could not meet this contract (one sentence the model would not shorten).
 * Every caption must pass the same contract a model caption does; the first that fails throws.
 */
export function parseOperatorCaptions(json: unknown): Map<string, string> {
	if (!json || typeof json !== 'object' || Array.isArray(json)) {
		throw new Error('operator captions: expected a JSON object of image key -> caption');
	}
	const captions = new Map<string, string>();
	for (const [imageKey, value] of Object.entries(json)) {
		const caption = typeof value === 'string' ? value.trim() : '';
		const issues = inspectCaption(caption);
		if (issues.length) {
			throw new Error(`operator caption for ${imageKey}: ${issues.map((issue) => issue.message).join('; ')}`);
		}
		captions.set(imageKey, caption);
	}
	return captions;
}

/** Contract-violating captions get this many conversational correction retries before failing. */
export const MAX_CAPTION_CORRECTIONS = 2;

/**
 * Build the follow-up user message for a self-correction retry. At temperature 0 a violating
 * caption reproduces identically on a plain retry, so the fix must be conversational: show the
 * model its own words and the specific rule they broke, then ask for the same JSON with a
 * rewritten caption.
 */
export function buildCaptionCorrectionMessage(issues: CaptionIssue[]): string {
	const details = issues
		.map(
			(issue) =>
				`- ${issue.code}${issue.match ? ` — your caption used ${JSON.stringify(issue.match)}` : ''}: ${issue.message}`
		)
		.join('\n');
	const instructions = [
		'Describe only what is visible in the frame: people by appearance (e.g. "a man and two children" — never their relationship), visible actions and expressions, clothing, printed text, the scene.',
		issues.some((issue) => issue.match)
			? 'Do not use the flagged words or synonyms that make the same claim.'
			: '',
		issues.some((issue) => issue.code === 'too-long')
			? // Aim below the limit: told only "30 or fewer", a caption at 31 words came back verbatim
				// at temperature 0 and burned a correction round (acc-v-jca-102, 2026-09-26).
				`Rewrite it in ${CAPTION_REWRITE_TARGET_WORDS} words or fewer; returning the same caption will be rejected again. Keep every jersey number and color and the main action; drop secondary scene detail and repeated words such as "jersey number" (write "#9").`
			: '',
		issues.some((issue) => issue.code === 'swimwear-term')
			? 'Keep the color — it is how someone finds their own photo — but drop the garment: write "a player in navy" or "a player in a red top", never the swimwear itself.'
			: ''
	]
		.filter(Boolean)
		.join(' ');
	return `Your caption broke the visible-facts rule:
${details}

Return the SAME JSON object again with a corrected "caption" (max 30 words). ${instructions} Keep every other field unchanged. NO markdown. ONLY JSON.`;
}
