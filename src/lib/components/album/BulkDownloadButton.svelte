<script lang="ts">
	import DownloadTerms from '$lib/components/photo/DownloadTerms.svelte';
	import { Download, X } from 'lucide-svelte';
	import { base } from '$app/paths';
	import { cfImageUrl } from '$lib/utils/cloudflare-images';
	import { slugify } from '$lib/utils';
	import { startDownloadLifecycle, trackEngagement, trackDownloadDiagnostic } from '$lib/analytics/client';
	import { isDownloadableImageResponse } from '$lib/analytics/download-response';
	import type { CFVariant } from '$lib/utils/cloudflare-images';

	interface Props {
		albumKey: string;
		albumName: string;
		photoCount: number;
	}

	let { albumKey, albumName, photoCount }: Props = $props();

	let showMenu = $state(false);
	let downloading = $state(false);
	let workerMode = $state(false);
	let progress = $state({ current: 0, total: 0 });
	let abortController: AbortController | null = null;
	let activeLifecycle: ReturnType<typeof startDownloadLifecycle> | null = null;

	// `slugify` comes from $lib/utils rather than a local copy. The copy that lived here skipped
	// the trim and the leading/trailing-hyphen strip, so an album name with an edge space
	// produced `-bell-pepper-.zip`. The two download paths — this ZIP and a single video clip —
	// now name their files the same way.

	// Bulk zip downloads previously recorded no engagement signal at all — every
	// per-photo download in an album's ZIP was invisible to the popularity engine
	// and to Album Reach. Album-scoped (photo_id is inherently ambiguous for a
	// whole-album archive); the per-day dedup index still caps repeat clicks.
	function trackBulkDownload(): void {
		trackEngagement('download', { albumKey, source: 'bulk-zip' });
		trackDownloadDiagnostic({ albumKey, source: 'bulk-zip', status: 'requested' });
	}

	function triggerBrowserDownload(blob: Blob, filename: string): void {
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = filename;
		document.body.appendChild(link);
		link.click();
		document.body.removeChild(link);
		URL.revokeObjectURL(url);
	}

	/** Keep the cached edge ZIP path. Its contents are not observable item by item. */
	async function tryWorkerDownload(signal: AbortSignal): Promise<boolean> {
		try {
			const signed = await fetch(`${base}/api/zip-url?albumKey=${encodeURIComponent(albumKey)}&quality=large`, { signal });
			if (!signed.ok) return false;
			const { url } = await signed.json();
			const response = await fetch(url, { signal });
			if (!response.ok || !response.headers.get('content-type')?.includes('zip')) return false;
			const blob = await response.blob();
			if (signal.aborted || !blob.size) return false;
			activeLifecycle?.prepared(blob.size, false);
			triggerBrowserDownload(blob, `${slugify(albumName)}.zip`);
			activeLifecycle?.handedOff();
			trackBulkDownload();
			return true;
		} catch { return false; }
	}

	async function startDownload(quality: CFVariant) {
		showMenu = false;
		downloading = true;
		workerMode = false;
		progress = { current: 0, total: 0 };
		abortController = new AbortController();
		let preparedEntries = 0;
		activeLifecycle = startDownloadLifecycle('album_zip', { albumKey }, photoCount);

		try {
			// Prefer the existing edge cache; preserve client preparation as fallback.
			if (quality === 'large') {
				workerMode = true;
				const success = await tryWorkerDownload(abortController.signal);
				if (abortController?.signal.aborted || success) return;
				workerMode = false;
			}
			const res = await fetch(`${base}/api/album-photos?albumKey=${encodeURIComponent(albumKey)}`);
			if (!res.ok) throw new Error('manifest_failed');
			const { photos } = await res.json() as { photos: Array<{ photo_id: string; cf_image_id: string; image_key: string }> };

			if (!photos || photos.length === 0) {
				throw new Error('empty_manifest');
			}

			progress.total = photos.length;

			// Dynamic import client-zip for tree-shaking
			const { downloadZip } = await import('client-zip');

			// Concurrent generator — keeps CONCURRENCY fetches in flight, yields in order
			const CONCURRENCY = 6;

			async function* fileEntries() {
				const signal = abortController!.signal;
				type Entry = { name: string; data: Blob };

				function fetchPhoto(p: (typeof photos)[number]): Promise<Entry | null> {
					activeLifecycle?.itemRequested(p.photo_id, albumKey);
					const url = cfImageUrl(p.cf_image_id, quality);
					const proxy = `${base}/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(p.image_key + '.jpg')}`;
					return fetch(proxy, { signal })
						.then((r) => { if (!isDownloadableImageResponse(r)) throw new Error('download_item_failed'); return r.blob(); })
						.then((data) => { activeLifecycle?.itemPrepared(p.photo_id, albumKey, data.size); return { name: `${p.image_key}.jpg`, data }; })
						.catch(() => null);
				}

				let next = 0;
				const inflight = new Map<number, Promise<Entry | null>>();

				// Seed the window
				while (next < photos.length && inflight.size < CONCURRENCY) {
					inflight.set(next, fetchPhoto(photos[next]));
					next++;
				}

				// Yield in order
				for (let i = 0; i < photos.length; i++) {
					if (signal.aborted) return;
					const result = await inflight.get(i)!;
					inflight.delete(i);

					// Refill the window
					if (next < photos.length) {
						inflight.set(next, fetchPhoto(photos[next]));
						next++;
					}

					progress.current++;
					progress = { ...progress };
					if (result) { preparedEntries++; yield { name: result.name, input: result.data }; }
				}
			}

			// Stream into zip
			const blob = await downloadZip(fileEntries()).blob();

			if (abortController?.signal.aborted) return;
			if (preparedEntries === 0) throw new Error('no_downloadable_items');
			activeLifecycle.prepared(blob.size);

			triggerBrowserDownload(blob, `${slugify(albumName)}.zip`);
			activeLifecycle.handedOff();
			trackBulkDownload();
		} catch (err) {
			if ((err as Error).name === 'AbortError') {
				activeLifecycle?.cancelled('item_fetch');
			} else {
				activeLifecycle?.failed('item_fetch', 'zip_request_failed');
				console.error('[BulkDownload] Error:', err);
			}
		} finally {
			downloading = false;
			workerMode = false;
			abortController = null;
			activeLifecycle = null;
		}
	}

	function cancelDownload() {
		abortController?.abort();
		activeLifecycle?.cancelled('item_fetch');
		activeLifecycle = null;
		downloading = false;
		abortController = null;
	}

	function toggleMenu(event: MouseEvent) {
		event.stopPropagation();
		if (downloading) return;
		showMenu = !showMenu;
	}

	function handleClickOutside(event: MouseEvent) {
		const target = event.target as HTMLElement;
		if (!target.closest('.bulk-download-container')) {
			showMenu = false;
		}
	}
</script>

<svelte:window onclick={handleClickOutside} />

<div class="relative bulk-download-container">
	{#if downloading}
		<!-- Progress indicator -->
		<div class="flex items-center gap-3">
			<div class="flex items-center gap-2 px-3 py-2 rounded-lg bg-charcoal-900 border border-charcoal-800 text-sm text-charcoal-300">
				<div class="w-4 h-4 border-2 border-gold-500 border-t-transparent rounded-full animate-spin"></div>
				{#if workerMode}
					<span>Preparing download...</span>
				{:else if progress.total > 0}
					<span>{progress.current} / {progress.total}</span>
				{:else}
					<span>Loading...</span>
				{/if}
			</div>
			<button
				onclick={cancelDownload}
				class="p-2 rounded-lg bg-charcoal-900 border border-charcoal-800 hover:border-red-500/50 hover:bg-red-500/10 transition-colors"
				aria-label="Cancel download"
			>
				<X class="w-4 h-4 text-charcoal-400 hover:text-red-400" />
			</button>
		</div>
	{:else}
		<!-- Download button -->
		<button
			onclick={toggleMenu}
			class="flex items-center gap-2 px-3 py-2 rounded-lg bg-charcoal-900 border border-charcoal-800 hover:border-gold-500/50 hover:bg-gold-500/10 transition-colors text-sm text-charcoal-300 hover:text-gold-500"
			aria-label="Download all photos"
		>
			<Download class="w-4 h-4" />
			<span class="hidden sm:inline">Download All</span>
		</button>
	{/if}

	{#if showMenu}
		<div class="bulk-download-menu absolute right-0 top-full mt-2 w-64 bg-charcoal-900 border border-charcoal-800 rounded-lg shadow-xl z-50 overflow-hidden">
			<div class="px-4 py-3 border-b border-charcoal-800">
				<p class="text-sm font-medium text-white">Download {photoCount} photos</p>
				<p class="text-xs text-charcoal-400 mt-0.5">Choose quality</p>
			</div>
			<div class="py-1">
				<button
					onclick={() => startDownload('large')}
					class="w-full px-4 py-3 hover:bg-charcoal-800 transition-colors text-left"
				>
					<p class="text-sm text-white font-medium">Web Quality</p>
					<p class="text-xs text-charcoal-400">1600px, best for sharing</p>
				</button>
				<button
					onclick={() => startDownload('public')}
					class="w-full px-4 py-3 hover:bg-charcoal-800 transition-colors text-left"
				>
					<p class="text-sm text-white font-medium">Original</p>
					<p class="text-xs text-charcoal-400">Full resolution, larger file</p>
				</button>
			</div>
			<div class="border-t border-charcoal-800 px-4 py-3"><DownloadTerms /></div>
		</div>
	{/if}
</div>

<style>
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.animate-spin {
		animation: spin 1s linear infinite;
	}

	@keyframes bulk-menu-appear {
		from {
			opacity: 0;
			transform: translateY(-8px) scale(0.95);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.bulk-download-menu {
		animation: bulk-menu-appear 0.15s ease-out forwards;
	}

	/* On a small screen the button can sit anywhere in its row, so the menu opens along the bottom
	   of the screen instead of hanging from it. Same widths as the single-photo sizes. */
	@media (max-width: 640px), (max-height: 500px) {
		.bulk-download-menu {
			position: fixed;
			inset: auto 12px calc(12px + env(safe-area-inset-bottom));
			width: auto;
			max-width: 480px;
			max-height: calc(100% - 24px - env(safe-area-inset-bottom));
			margin: 0 auto;
			overflow-y: auto;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.bulk-download-menu {
			animation: none;
		}
	}
</style>
