<script lang="ts">
	import { Download, Check, X } from 'lucide-svelte';
	import Typography from '$lib/components/ui/Typography.svelte';
	import { toast } from '$lib/stores/toast.svelte';
	import { untrack } from 'svelte';
	import { base } from '$app/paths';
	import { cfImageUrl } from '$lib/utils/cloudflare-images';
	import { startDownloadLifecycle, trackEngagement, trackDownloadDiagnostic } from '$lib/analytics/client';
	import { isDownloadableImageResponse } from '$lib/analytics/download-response';
	import { browserDevice, handOffPhoto, usesShareSheet } from '$lib/photo/save-photo';
	import type { Photo } from '$types/photo';

	interface Props {
		photo: Photo;
		variant?: 'default' | 'compact';
	}

	let { photo, variant = 'default' }: Props = $props();

	let showMenu = $state(false);
	/** A phone has no room beside the button, so there the sizes open at the bottom of the screen. */
	let sheet = $state(false);
	let downloading = $state(false);
	let downloadSuccess = $state(false);

	// Download size options via Cloudflare Images
	const downloadOptions = $derived([
		{
			label: 'Original Quality',
			description: 'Full resolution, best for print',
			url: cfImageUrl(photo.cf_image_id!, 'public'),
			filename: `${photo.image_key}_original.jpg`,
			size: '1-5 MB'
		},
		{
			label: 'Web Quality',
			description: 'Optimized for web and social media (1600px)',
			url: cfImageUrl(photo.cf_image_id!, 'large'),
			filename: `${photo.image_key}_web.jpg`,
			size: '200-400 KB'
		},
		{
			label: 'Thumbnail',
			description: 'Small preview size (400px)',
			url: cfImageUrl(photo.cf_image_id!, 'grid'),
			filename: `${photo.image_key}_thumb.jpg`,
			size: '20-40 KB'
		}
	]);

	/**
	 * Keep every size on screen. On a phone that is the browser's top layer, so no scrolling or
	 * blurred box around the button can clip or move the sheet. Beside the button on a larger
	 * screen, it is a scroll when the button sits near the bottom.
	 */
	function bringOnScreen(layer: HTMLElement) {
		const menu = layer.querySelector('.download-menu')!;
		// Once it has finished opening: until then it is drawn smaller than it will be.
		if (!sheet) Promise.all(menu.getAnimations().map((opening) => opening.finished)).then(() => menu.scrollIntoView({ block: 'nearest' }), () => {});
		else if (layer.showPopover) {
			layer.popover = 'manual';
			layer.showPopover();
		}
	}

	interface Prepared {
		file: File;
		photo: Photo;
		visit: number;
		lifecycle: ReturnType<typeof startDownloadLifecycle>;
	}
	/** A photo that arrived after the tap that asked for it had expired. One more tap hands it over. */
	let ready = $state.raw<Prepared | null>(null);
	/** Goes up when the visitor leaves a photo, so a slow one is never offered over the next. */
	let visit = 0;

	async function handleDownload(url: string, filename: string, event?: MouseEvent) {
		event?.stopPropagation();
		downloading = true;
		downloadSuccess = false;
		const asked = { photo, visit };
		const { id: photoId, album_key: albumKey } = photo;
		const lifecycle = startDownloadLifecycle('single_photo', { photoId, albumKey }, 1);

		try {
			lifecycle.itemRequested(photoId, albumKey);
			// Use our proxy endpoint to avoid CORS issues (include base path)
			const proxyUrl = `${base}/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}`;
			const response = await fetch(proxyUrl);
			if (!isDownloadableImageResponse(response)) {
				throw new Error('download_item_failed');
			}
			const blob = await response.blob();
			lifecycle.itemPrepared(photoId, albumKey, blob.size);
			lifecycle.prepared();
			await deliver({ ...asked, file: new File([blob], filename, { type: 'image/jpeg' }), lifecycle });
		} catch (error) {
			lifecycle.failed('request', 'client_request_failed');
			console.error('Download failed:', error);
			trackDownloadDiagnostic({ photoId, albumKey, source: 'download-button', status: 'failed', errorCode: 'client_request_failed' });
			if (asked.visit === visit) showMenu = false;
			toast.error('Download failed. Please try again.');
		} finally {
			downloading = false;
		}
	}

	async function deliver(prepared: Prepared) {
		const { file, lifecycle } = prepared;
		const { id: photoId, album_key: albumKey } = prepared.photo;
		const device = browserDevice();
		if (prepared.visit !== visit && usesShareSheet(device, file)) {
			lifecycle.cancelled('handoff');
			return;
		}
		const handoff = await handOffPhoto(device, file);
		const here = prepared.visit === visit;
		if (handoff === 'needs-tap' && here) {
			ready = prepared;
			showMenu = true;
			return;
		}
		if (here) ready = null;
		if (handoff === 'cancelled' || handoff === 'needs-tap') {
			lifecycle.cancelled('handoff');
			return;
		}
		lifecycle.handedOff();

		// Capture the download for the popularity engine (fire-and-forget; the server
		// dedups per session/day, so multiple size picks don't inflate the count).
		trackEngagement('download', { photoId, albumKey, source: 'download-button' });
		trackDownloadDiagnostic({ photoId, albumKey, source: 'download-button', status: 'requested' });
		if (!here) return;

		// The share sheet showed the person what happened, and does not say whether they saved it.
		if (handoff === 'shared') {
			showMenu = false;
			return;
		}
		// The browser accepted a download request; it cannot prove the transfer completed.
		downloadSuccess = true;
		setTimeout(() => {
			if (prepared.visit !== visit) return;
			downloadSuccess = false;
			showMenu = false;
		}, 2000);
	}

	async function handOverReady(event: MouseEvent) {
		event.stopPropagation();
		if (ready) await deliver(ready);
	}

	function closeMenu() {
		showMenu = false;
		ready?.lifecycle.cancelled('handoff');
		ready = null;
	}

	// The viewer keeps this button while it moves between photos.
	$effect(() => {
		void photo.id;
		return () => untrack(() => {
			visit += 1;
			downloadSuccess = false;
			closeMenu();
		});
	});

	function toggleMenu(event: MouseEvent) {
		event.stopPropagation();
		if (showMenu) closeMenu();
		else {
			sheet = matchMedia('(max-width: 640px), (max-height: 500px)').matches;
			showMenu = true;
		}
	}

	function handleClickOutside(event: MouseEvent) {
		const target = event.target as HTMLElement;
		if (showMenu && !target.closest('.download-menu-container')) closeMenu();
	}

	/** Escape closes the sizes first, not the viewer behind them. */
	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !showMenu) return;
		event.stopPropagation();
		closeMenu();
	}
</script>

<svelte:window onclick={handleClickOutside} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="relative download-menu-container" onkeydown={handleKeydown}>
	{#if variant === 'compact'}
		<!-- Compact Icon Button -->
		<button
			onclick={toggleMenu}
			class="p-2.5 rounded-lg bg-charcoal-900 border border-charcoal-800 hover:border-gold-500/50 hover:bg-gold-500/10 transition-colors group"
			aria-label="Download photo"
			aria-expanded={showMenu}
			title="Download photo"
			disabled={downloading}
		>
			{#if downloadSuccess}
				<Check class="w-4 h-4 text-green-500" />
			{:else if downloading}
				<div class="w-4 h-4 border-2 border-gold-500 border-t-transparent rounded-full animate-spin"></div>
			{:else}
				<Download class="w-4 h-4 text-charcoal-300 group-hover:text-gold-500" />
			{/if}
		</button>
	{:else}
		<!-- Full Button -->
		<button
			onclick={toggleMenu}
			class="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-gold-500 hover:bg-gold-400 text-charcoal-950 font-medium transition-colors"
			aria-label="Download photo"
			aria-expanded={showMenu}
			disabled={downloading}
		>
			{#if downloadSuccess}
				<Check class="w-5 h-5" />
				<span>Downloaded!</span>
			{:else if downloading}
				<div class="w-5 h-5 border-2 border-charcoal-950 border-t-transparent rounded-full animate-spin"></div>
				<span>Downloading...</span>
			{:else}
				<Download class="w-5 h-5" />
				<span>Download</span>
			{/if}
		</button>
	{/if}

	<!-- Download Options Menu (CSS animation instead of svelte-motion) -->
	{#if showMenu}
		<div class="download-layer" class:sheet {@attach bringOnScreen}>
		<!-- A tap beside the sheet only closes it. -->
		<div class="download-scrim" role="presentation" onclick={(event) => { event.stopPropagation(); closeMenu(); }}></div>
		<div
			role="group"
			aria-label="Download sizes"
			class="download-menu download-menu-animate absolute {variant === 'compact' ? 'right-0' : 'left-0'} top-full mt-2 w-72 bg-charcoal-900 border border-charcoal-800 rounded-lg shadow-xl z-50 overflow-hidden"
		>
				<!-- Header -->
				<div class="flex min-h-[44px] items-center justify-between pl-4 border-b border-charcoal-800 {sheet ? '' : 'pr-4'}">
					<Typography variant="h3" class="text-sm">Choose Download Size</Typography>
					{#if sheet}
						<button onclick={(event) => { event.stopPropagation(); closeMenu(); }} aria-label="Close download sizes" class="flex h-11 w-11 items-center justify-center text-charcoal-300 transition-colors hover:text-white">
							<X class="h-5 w-5" aria-hidden="true" />
						</button>
					{/if}
				</div>

				{#if ready}
					<div class="p-4">
						<Typography variant="body" class="mb-3 text-sm">Your photo is ready.</Typography>
						<button
							onclick={handOverReady}
							class="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-gold-500 px-4 py-2.5 font-medium text-charcoal-950 transition-colors hover:bg-gold-400"
						>
							<Download class="w-5 h-5" />
							<span>Save or share photo</span>
						</button>
					</div>
				{:else}
				<!-- Options -->
				<div class="py-2">
					{#each downloadOptions as option}
						<button
							onclick={(e) => handleDownload(option.url, option.filename, e)}
							disabled={downloading}
							class="w-full px-4 py-3 hover:bg-charcoal-800 transition-colors text-left group disabled:opacity-50 disabled:cursor-not-allowed"
						>
							<div class="flex items-start justify-between gap-3">
								<div class="flex-1">
									<div class="flex items-center gap-2 mb-1">
										<Download class="w-4 h-4 text-gold-500" />
										<Typography variant="body" class="font-medium group-hover:text-gold-500 transition-colors">
											{option.label}
										</Typography>
									</div>
									<Typography variant="caption" class="text-charcoal-400 text-xs">
										{option.description}
									</Typography>
								</div>
								<Typography variant="caption" class="text-charcoal-400 text-xs whitespace-nowrap">
									{option.size}
								</Typography>
							</div>
						</button>
					{/each}
				</div>
				{/if}

				<!-- Footer Note -->
				<div class="px-4 py-3 bg-charcoal-950/50 border-t border-charcoal-800">
					<Typography variant="caption" class="text-charcoal-400 text-xs">
						Photos are for personal use and recruiting purposes only.
					</Typography>
				</div>
		</div>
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

	.download-scrim {
		display: none;
	}

	.download-layer {
		display: contents;
	}

	.sheet {
		display: block;
		position: fixed;
		inset: 0;
		z-index: 50;
		width: auto;
		height: auto;
		max-width: none;
		max-height: none;
		margin: 0;
		padding: 0;
		border: 0;
		background: transparent;
	}

	.sheet .download-scrim {
		display: block;
		position: absolute;
		inset: 0;
		background: rgb(0 0 0 / 0.6);
	}

	.sheet .download-menu {
		inset: auto 12px calc(12px + env(safe-area-inset-bottom));
		width: auto;
		max-width: 480px;
		max-height: calc(100% - 24px - env(safe-area-inset-bottom));
		margin-inline: auto;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	/* PERFORMANCE: CSS animation instead of svelte-motion */
	@keyframes download-menu-appear {
		from {
			opacity: 0;
			transform: translateY(-10px) scale(0.95);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.download-menu-animate {
		animation: download-menu-appear 0.15s ease-out forwards;
	}

	@media (prefers-reduced-motion: reduce) {
		.download-menu-animate {
			animation: none;
		}
	}
</style>
