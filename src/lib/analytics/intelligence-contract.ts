import { assertReportDateBounds, comparisonWindow, dateOnly, type ReportQuery } from './report-contract';
import type { SiteSection } from './site-traffic';
import { isPublicSitePath } from './events-v2';
import type { AlbumComparison } from './intelligence-comparison.server';

export type IntelligenceScope =
	| { kind: 'gallery'; query: ReportQuery }
	| { kind: 'sites'; period: 7 | 30 | 90; section: SiteSection | 'all' }
	/**
	 * A launch is the time since an album's first publication. `albumKey` names one album's launch (the album
	 * report reads it); null is every recent launch at once (Home reads it). The key never holds a date, so the
	 * scheduler and the pages agree on it from one day to the next.
	 */
	| { kind: 'launch'; albumKey: string | null };

export type IntelligenceCoverage = 'complete' | 'partial' | 'unavailable';
export type FindingStatus = 'open' | 'dismissed' | 'snoozed' | 'recorded' | 'recovered' | 'acknowledged';
export type FindingSeverity = 'high' | 'medium' | 'low';
export type EvidenceStrength = 'strong' | 'exploratory' | 'limited';

export interface FindingEvidence {
	windows: { current: { start: string; end: string }; previous?: { start: string; end: string } | null };
	cutoff: string | null;
	coverage: IntelligenceCoverage;
	previousCoverage?: IntelligenceCoverage | null;
	units: string;
	/** A short statement of the allowed aggregate cohort, never a visitor identifier. */
	eligibility?: string;
	numerator?: number;
	denominator?: number;
	current?: number;
	previous?: number;
	strength: EvidenceStrength;
	/** A launch compared with the launches published before it, at the same age. */
	comparison?: { age: 3 | 7; rank: number; launches: number; tied: boolean; median: number; lowest: number; highest: number; excluded: number };
}

export interface Finding {
	id: string;
	rule: string;
	severity?: FindingSeverity;
	target: { kind: 'gallery' | 'album' | 'photo' | 'site' | 'page'; id?: string | null; albumKey?: string | null };
	title: string;
	explanation: string;
	action: string;
	evidence: FindingEvidence;
	/** Launch findings say why the change matters, the evidence in a sentence, and what the evidence cannot say. */
	why?: string;
	evidenceText?: string;
	limits?: string[];
	reportHref: string;
	/** Stored only when the linked public photo still exists; projection rechecks it. */
	evidenceLinks?: string[];
	status: FindingStatus;
}

export interface IntelligenceSuppression { rule: string; target?: Finding['target']; reason: string; }

export interface IntelligenceBriefWindow {
	start: string;
	end: string;
}

/**
 * Stored delivery provenance. It belongs to an owner's brief rather than the
 * public report because it can describe private delivery timing and limits.
 * Older rows may not have persisted the actual current or previous dates.
 */
export interface IntelligenceBriefSourceWindow {
	snapshotId?: string;
	scope: IntelligenceScope;
	cutoff: string | null;
	timezone: string;
	current?: IntelligenceBriefWindow | null;
	previous?: IntelligenceBriefWindow | null;
}

export interface IntelligenceBrief {
	id: string;
	periodKey: string;
	/** Incident alerts. Launch recaps are stored beside them in the same table, but they are read from the album report, not this list. */
	kind: 'operational';
	createdAt: string;
	title?: string;
	body?: string;
	findings?: Finding[];
	snapshotIds?: string[];
	sourceWindows?: IntelligenceBriefSourceWindow[];
	suppressions?: IntelligenceSuppression[];
	/** Missing means the stored row did not say whether this delivery was late. */
	late?: boolean;
}

function parseBriefWindow(value: unknown): IntelligenceBriefWindow | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	if (typeof row.start !== 'string' || typeof row.end !== 'string' || !DATE.test(row.start) || !DATE.test(row.end)) return null;
	const start = new Date(`${row.start}T12:00:00Z`);
	const end = new Date(`${row.end}T12:00:00Z`);
	return !Number.isNaN(start.valueOf()) && !Number.isNaN(end.valueOf()) && start <= end ? { start: row.start, end: row.end } : null;
}

/** Accept persisted provenance only when it remains a complete, dated source description. */
export function parseIntelligenceBriefSourceWindow(value: unknown): IntelligenceBriefSourceWindow | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	const scope = parseIntelligenceScope(row.scope);
	if (!scope || (row.cutoff !== null && (typeof row.cutoff !== 'string' || Number.isNaN(Date.parse(row.cutoff)))) || typeof row.timezone !== 'string' || row.timezone.length === 0 || row.timezone.length > 80) return null;
	try { Intl.DateTimeFormat('en-US', { timeZone: row.timezone }).format(); } catch { return null; }
	const current = row.current === undefined || row.current === null ? null : parseBriefWindow(row.current);
	const previous = row.previous === undefined || row.previous === null ? null : parseBriefWindow(row.previous);
	if ((row.current !== undefined && row.current !== null && !current) || (row.previous !== undefined && row.previous !== null && !previous)) return null;
	return { scope, ...(typeof row.snapshotId === 'string' && /^[0-9a-f-]{36}$/i.test(row.snapshotId) ? { snapshotId: row.snapshotId } : {}), cutoff: row.cutoff as string | null, timezone: row.timezone, ...(row.current !== undefined ? { current } : {}), ...(row.previous !== undefined ? { previous } : {}) };
}

export interface IntelligenceAction {
	id: string;
	kind: 'record' | 'dismiss' | 'snooze' | 'undo';
	/** For undo, the owned lifecycle action being reversed. */
	actionId?: string | null;
	findingId?: string | null;
	target?: Finding['target'] | null;
	actualAt?: string | null;
	hypothesis?: string | null;
	primaryMeasure?: string | null;
	changeType?: 'promotion' | 'cover' | 'headline' | 'cta' | 'search_fix' | 'download_repair' | 'shooting' | 'editing' | 'other' | null;
	channel?: string | null;
	campaign?: string | null;
	release?: string | null;
	variant?: string | null;
	outcome?: 'unknown' | 'inquiry' | 'booking' | 'other' | null;
	/** A deliberately coarse private count. It never represents a visitor or customer record. */
	outcomeCount?: number | null;
	observationDays?: number | null;
	followUpAt?: string | null;
	followUpStatus?: 'pending' | 'ready' | 'inconclusive' | null;
	followUp?: { before: number; after: number; concurrentChanges: number; measure: string; window: { before: { start: string; end: string }; after: { start: string; end: string } } };
	note?: string | null;
	createdAt: string;
}

export type PublicIntelligenceTarget = NonNullable<IntelligenceAction['target']>;

/** Parses only the public, identifier-free target form accepted by action writes. */
export function parsePublicIntelligenceTarget(value: unknown): PublicIntelligenceTarget | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	if (row.kind === 'gallery' || row.kind === 'site') return Object.keys(row).length === 1 ? { kind: row.kind } : null;
	if (row.kind === 'album' && Object.keys(row).every((key) => key === 'kind' || key === 'albumKey')) {
		return typeof row.albumKey === 'string' && /^[a-z0-9][a-z0-9_-]{0,179}$/i.test(row.albumKey.trim()) ? { kind: 'album', albumKey: row.albumKey.trim() } : null;
	}
	if (row.kind === 'photo' && Object.keys(row).every((key) => key === 'kind' || key === 'id')) {
		return typeof row.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,179}$/i.test(row.id.trim()) ? { kind: 'photo', id: row.id.trim() } : null;
	}
	if (row.kind === 'page' && Object.keys(row).every((key) => key === 'kind' || key === 'id')) {
		return typeof row.id === 'string' && isPublicSitePath(row.id) ? { kind: 'page', id: row.id } : null;
	}
	return null;
}

export interface IntelligenceReport {
	snapshotId?: string;
	scope: IntelligenceScope;
	generatedAt: string;
	/** When the scheduler last confirmed this snapshot still matches its evidence. A snapshot is written only when something changes. */
	checkedAt?: string;
	cutoff: string | null;
	coverage: IntelligenceCoverage;
	findings: Finding[];
	suppressions: IntelligenceSuppression[];
	actions: IntelligenceAction[];
	briefs: IntelligenceBrief[];
	page: number;
	pageCount: number;
	actionsPage?: number;
	actionsPageCount?: number;
	briefsPage?: number;
	briefsPageCount?: number;
	owner: boolean;
}

export interface AssistantAnswer {
	scope: IntelligenceScope;
	question: string;
	operation: string;
	status: 'complete' | 'pending' | 'unavailable' | 'unsupported' | 'clarification';
	summary: string;
	findings: Finding[];
	evidenceLinks: string[];
	limitations: string[];
	generatedAt: string;
	requestId?: string;
	comparison?: AlbumComparison;
	suggestions?: Array<{label: string; question: string}>;
}

export const INTELLIGENCE_RULE_VERSION = 4;
/**
 * The intelligence Worker wakes the jobs endpoint every minute (its cron in cloudflare-worker/analytics-intelligence/
 * wrangler.toml). Every wake-up claims queued jobs, so an owner's request is picked up within a minute and keeps its
 * retries inside its 10-minute expiry. Only every this-many minutes does a wake-up do the full pass: retention cleanup,
 * the launch read, recaps, queueing due refreshes and delivery. The other wake-ups cost one claim.
 */
export const INTELLIGENCE_FULL_PASS_MINUTES = 5;
export function isIntelligenceFullPass(now: Date): boolean {
	return now.getUTCMinutes() % INTELLIGENCE_FULL_PASS_MINUTES === 0;
}
/**
 * How often the scheduler refreshes a saved scope; a scope is re-queued once its pointer is this old. Hourly, because
 * every standard scope ends on a completed day and only launch scopes change during a day. About 24 scopes an hour
 * against 4 claims a minute leaves ample room for retries, requests and new launches.
 */
export const INTELLIGENCE_REFRESH_CADENCE_SECONDS = 60 * 60;
/** Fewest actions a rule may state a change, rank or rate from. Shared by the calendar and launch rules. */
export const minimumSample = 20;
export const INTELLIGENCE_PAGE_SIZE = 20;
export const INTELLIGENCE_BRIEF_PAGE_SIZE = 10;
export const STANDARD_SITE_INTELLIGENCE_SCOPES: readonly IntelligenceScope[] = [
	...(['all', 'profile', 'writing', 'demos', 'photography', 'other'] as const).flatMap((section) =>
		([7, 30, 90] as const).map((period) => ({ kind: 'sites' as const, period, section }))
	)
];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TEXT_FILTERS = ['sport', 'category', 'source', 'season', 'albumEventType'] as const;
const scopeNames = new Set(['all', 'album', 'selected']);
const compareNames = new Set(['previous', 'custom', 'publication_age', 'none']);
const trafficNames = new Set(['inclusive', 'conservative']);

function validDate(value: unknown): value is string {
	return typeof value === 'string' && DATE.test(value) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
}
function text(value: unknown, limit: number): string | undefined | null {
	if (value === undefined || value === null) return undefined;
	return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= limit ? value.trim() : null;
}
function normalizeQuery(value: unknown): ReportQuery | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const known = new Set(['start', 'end', 'measure', 'scope', 'albumKeys', 'compare', 'compareStart', 'compareEnd', 'traffic', ...TEXT_FILTERS, 'eventDate']);
	if (Object.keys(raw).some((key) => !known.has(key)) || !validDate(raw.start) || !validDate(raw.end)
		|| typeof raw.measure !== 'string' || !['photo_opens', 'album_opens', 'downloads', 'favorites', 'shares'].includes(raw.measure)
		|| typeof raw.scope !== 'string' || !scopeNames.has(raw.scope) || !Array.isArray(raw.albumKeys)
		|| raw.albumKeys.length > 25 || !raw.albumKeys.every((key) => typeof key === 'string' && key.trim().length > 0 && key.trim().length <= 180)
		|| typeof raw.compare !== 'string' || !compareNames.has(raw.compare) || typeof raw.traffic !== 'string' || !trafficNames.has(raw.traffic)) return null;
	const albumKeys = [...new Set(raw.albumKeys.map((key) => (key as string).trim()))].sort();
	if ((raw.scope === 'album' && albumKeys.length !== 1) || (raw.scope === 'selected' && albumKeys.length < 2) || (raw.scope === 'all' && albumKeys.length !== 0)) return null;
	const query: ReportQuery = { start: raw.start, end: raw.end, measure: raw.measure as ReportQuery['measure'], scope: raw.scope as ReportQuery['scope'], albumKeys, compare: raw.compare as ReportQuery['compare'], traffic: raw.traffic as ReportQuery['traffic'] };
	for (const key of TEXT_FILTERS) {
		const value = text(raw[key], key === 'source' ? 120 : 80);
		if (value === null) return null;
		if (value) query[key] = value;
	}
	if (raw.eventDate !== undefined && !validDate(raw.eventDate)) return null;
	if (validDate(raw.eventDate)) query.eventDate = raw.eventDate;
	if (query.season && !/^(\d{4}|unknown)$/.test(query.season)) return null;
	if (query.compare === 'custom') {
		if (!validDate(raw.compareStart) || !validDate(raw.compareEnd)) return null;
		query.compareStart = raw.compareStart; query.compareEnd = raw.compareEnd;
	} else if (raw.compareStart !== undefined || raw.compareEnd !== undefined) return null;
	try { assertReportDateBounds(query, 'evidence'); } catch { return null; }
	return query;
}

/** Strictly validates every field accepted by the persistence and public boundaries. */
export function parseIntelligenceScope(value: unknown): IntelligenceScope | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	if (raw.kind === 'sites' && Object.keys(raw).every((key) => key === 'kind' || key === 'period' || key === 'section')
		&& ([7, 30, 90] as number[]).includes(raw.period as number)
		&& ['all', 'profile', 'writing', 'demos', 'photography', 'other'].includes(raw.section as string)) {
		return { kind: 'sites', period: raw.period as 7 | 30 | 90, section: raw.section as SiteSection | 'all' };
	}
	if (raw.kind === 'launch') {
		if (Object.keys(raw).length !== 2 || !('albumKey' in raw)) return null;
		if (raw.albumKey === null) return { kind: 'launch', albumKey: null };
		return typeof raw.albumKey === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.albumKey) ? { kind: 'launch', albumKey: raw.albumKey } : null;
	}
	if (raw.kind !== 'gallery' || Object.keys(raw).some((key) => key !== 'kind' && key !== 'query')) return null;
	const query = normalizeQuery(raw.query);
	return query ? { kind: 'gallery', query } : null;
}

/** Stable canonical key. It has no caller ordering, UTC clock, or ignored input fields. */
export function intelligenceScopeKey(scope: IntelligenceScope): string {
	const normalized = parseIntelligenceScope(scope);
	if (!normalized) throw new Error('invalid intelligence scope');
	// PostgreSQL jsonb orders object keys by length then byte order and renders
	// punctuation with spaces.  This gives the database and server the same key
	// without relying on a caller's property insertion order.
	return jsonbStableText(normalized);
}

function jsonbStableText(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(jsonbStableText).join(', ')}]`;
	if (value && typeof value === 'object') {
		const row = value as Record<string, unknown>;
		return `{${Object.keys(row).sort((a, b) => a.length - b.length || a.localeCompare(b)).map((key) => `${JSON.stringify(key)}: ${jsonbStableText(row[key])}`).join(', ')}}`;
	}
	return JSON.stringify(value);
}

/** Scheduler scopes end at the last completed Chicago gallery day, including across DST. */
export function standardIntelligenceScopes(now = new Date()): IntelligenceScope[] {
	const end = new Date(`${dateOnly(now)}T12:00:00Z`);
	end.setUTCDate(end.getUTCDate() - 1);
	const gallery: IntelligenceScope[] = ([30, 90] as const).map((period) => {
		const start = new Date(end); start.setUTCDate(start.getUTCDate() - period + 1);
		return { kind: 'gallery' as const, query: { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10), measure: 'photo_opens' as const, scope: 'all' as const, albumKeys: [], compare: 'previous' as const, traffic: 'conservative' as const } };
	});
	return [...gallery, ...STANDARD_SITE_INTELLIGENCE_SCOPES];
}

/** Home's scope: every recent launch. */
export const GALLERY_LAUNCH_SCOPE: IntelligenceScope = { kind: 'launch', albumKey: null };

/** One album's launch scope. */
export function launchScope(albumKey: string): IntelligenceScope {
	return { kind: 'launch', albumKey };
}

export function isLaunchScope(scope: IntelligenceScope): scope is Extract<IntelligenceScope, { kind: 'launch' }> {
	return scope.kind === 'launch';
}

export function declaredComparison(scope: IntelligenceScope) {
	return scope.kind === 'gallery' ? comparisonWindow(scope.query) : null;
}
