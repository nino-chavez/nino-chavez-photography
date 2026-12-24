#!/usr/bin/env node
/**
 * Fails the build on three source rules that type checking and the Vite build both let through.
 * Each was proved on 2026-12-24 by planting one violation: `npm run check` passed and the app built.
 *
 *   self-fetch    server code fetching this app's own /api routes. Call the function the route
 *                 calls instead; the round trip adds latency and loses the caller's types.
 *   on-directive  Svelte 4 `on:click=`. It still compiles, so old and new event syntax would mix.
 *   svelte-store  `svelte/store` in new code. Stores here are classes with runes
 *                 (src/lib/stores/preferences.svelte.ts).
 *
 * Rules that need judgment stay in AGENTS.md. The null-sharpness and unlisted-album filters are
 * there because many correct reads apply them through a helper, which a text search cannot see.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

const ROOT = 'src';

/** Files that broke a rule before the check existed. Remove an entry when its file is fixed; never add one. */
const EXISTING = { 'svelte-store': ['src/lib/stores/chat.ts'] };

const isServerFile = (path) =>
	/(^|\/)\+(server|page\.server|layout\.server)\.ts$/.test(path) ||
	/\.server\.ts$/.test(path) ||
	/^src\/lib\/(server|supabase)\//.test(path);

/** Blanks comments but keeps their newlines, so reported line numbers stay right. */
const blank = (text) => text.replace(/[^\n]/g, ' ');
const withoutScriptComments = (source) =>
	source.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|\s)\/\/[^\n]*/g, blank);
const markupOnly = (source) =>
	source
		.replace(/<!--[\s\S]*?-->/g, blank)
		.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, blank);

const RULES = [
	{
		id: 'self-fetch',
		applies: (path) => isServerFile(path) && !/\.test\.ts$/.test(path),
		prepare: withoutScriptComments,
		// `${base}`, `${origin}` and `${url.origin}` are this app; any other host is a real external call.
		re: /\bfetch\(\s*(?:new\s+URL\(\s*)?[`'"](?:\$\{(?:base|origin|url\.origin|event\.url\.origin)\})*(?:\/photography)?\/api\//g,
		fix: 'Call the underlying function directly instead of fetching /api from server code.'
	},
	{
		id: 'on-directive',
		applies: (path) => path.endsWith('.svelte'),
		prepare: markupOnly,
		re: /\son:[a-zA-Z]+(?:\|[a-zA-Z]+)*\s*=/g,
		fix: 'Use the Svelte 5 attribute: onclick={handler}. See docs/EVENT_HANDLING.md.'
	},
	{
		id: 'svelte-store',
		applies: (path) => !/\.test\.ts$/.test(path),
		prepare: withoutScriptComments,
		re: /from\s+['"]svelte\/store['"]/g,
		fix: 'Use a class with runes, as in src/lib/stores/preferences.svelte.ts.'
	}
];

const files = readdirSync(ROOT, { recursive: true, withFileTypes: true })
	.filter((entry) => entry.isFile() && /\.(ts|svelte)$/.test(entry.name))
	.map((entry) => join(entry.parentPath, entry.name).split(sep).join('/'));

const problems = [];
for (const rule of RULES) {
	const allowed = new Set(EXISTING[rule.id] ?? []);
	for (const path of files.filter(rule.applies)) {
		const source = rule.prepare(readFileSync(path, 'utf8'));
		const lines = [...source.matchAll(rule.re)].map(
			(match) => source.slice(0, match.index + match[0].search(/\S/)).split('\n').length
		);
		if (allowed.has(path)) {
			if (lines.length) allowed.delete(path);
			continue;
		}
		for (const line of lines) problems.push(`${path}:${line}  ${rule.id}: ${rule.fix}`);
	}
	for (const path of allowed) problems.push(`${path}  ${rule.id}: fixed or gone. Remove it from EXISTING in this script.`);
}

if (problems.length) {
	console.error(`\n  Source rules broken:\n\n    ${problems.join('\n    ')}\n`);
	process.exit(1);
}
console.log(`check:source: ${files.length} files, ${RULES.length} rules, no new violations`);
