<script lang="ts">
	// Never include the current URL. It can contain a private share token or search terms.
	let { reference, album = false }: { reference: string; album?: boolean } = $props();
	let dialog: HTMLDialogElement;
	const email = 'nino@ninochavez.co';
	const message = $derived(album
		? `Please remove photos from this album: ${reference}\r\nPhotos to remove: `
		: `Please remove this photo: ${reference}`);
	const mailto = $derived(`mailto:${email}?subject=Photo%20removal%20request&body=${encodeURIComponent(message)}`);
</script>

<button
	type="button"
	class="min-h-11 text-sm underline underline-offset-4 hover:text-gold-400 focus-visible:outline-2"
	onclick={(event) => { event.stopPropagation(); dialog.showModal(); }}
>Request photo removal</button>

<dialog bind:this={dialog} aria-label="Request photo removal" class="m-auto w-[min(26rem,92vw)] border border-charcoal-700 bg-charcoal-950 p-5 text-left text-base font-normal text-white backdrop:bg-black/80">
	<h2 class="text-xl font-semibold">Request photo removal</h2>
	<p class="mt-3">Anyone pictured, or their parent or guardian, can request removal. No name or reason is needed.</p>
	<p class="mt-3">Open the draft and send it in your email app. You can also email {email} with this {album ? 'album' : 'photo'} reference.</p>
	<p class="my-3 select-text break-all text-sm text-charcoal-200">{reference}</p>
	{#if album}
		<p>Describe which photos to remove. For one photo, open it and choose “Request photo removal” to include its reference.</p>
	{/if}
	<div class="mt-5 flex flex-wrap items-center gap-5">
		<a class="inline-flex min-h-11 items-center bg-gold-500 px-4 font-medium text-charcoal-950" href={mailto}>Open email draft</a>
		<button type="button" class="min-h-11 underline underline-offset-4" onclick={(event) => { event.stopPropagation(); dialog.close(); }}>Close</button>
	</div>
</dialog>
