import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * Getting one photo onto a phone, and finding it by number or play. Reads published content through
 * the local preview; nothing is written. The share sheet is a stand-in: what a real phone's sheet
 * offers can only be checked on the phone.
 */
const album = '/photography/albums/college-womens-vb-millikin-at-north-central-09-23-2026-DWdCET';

test.beforeEach(async ({ page, baseURL }) => {
	expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname);
	await page.route('**/*', (route) =>
		['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) ? route.continue() : route.fulfill({ status: 204 })
	);
});

async function photoPath(page: Page): Promise<string> {
	await page.goto(album);
	return (await page.locator('.album-photo-grid .photo-card').first().getAttribute('href'))!;
}

async function expectOnScreen(page: Page, sizes: Locator) {
	await expect(sizes).toBeVisible();
	await sizes.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
	const { width, height } = page.viewportSize()!;
	await expect.poll(async () => { const box = (await sizes.boundingBox())!; return Math.round(box.y + box.height); }).toBeLessThanOrEqual(height);
	const box = (await sizes.boundingBox())!;
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.x + box.width).toBeLessThanOrEqual(width);
	// Inside the viewport is not enough: nothing may cover or clip a size.
	for (const name of [/Original Quality/, /Web Quality/, /Thumbnail/]) await sizes.getByRole('button', { name }).click({ trial: true });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 390, height: 664 }, { width: 844, height: 390 }, { width: 1440, height: 900 }]) {
	test(`every download size is on screen at ${viewport.width}x${viewport.height}`, async ({ page }) => {
		await page.setViewportSize(viewport);
		const sizes = page.getByRole('group', { name: 'Download sizes' });

		await page.goto(await photoPath(page));
		await page.waitForLoadState('networkidle');
		await page.getByRole('button', { name: 'Download photo' }).click();
		await expectOnScreen(page, sizes);

		const close = page.getByRole('button', { name: 'Close download sizes' });
		if (viewport.width === 1440) await expect(close).toHaveCount(0);
		else {
			await close.click();
			await expect(sizes).toBeHidden();
		}

		await page.goto(album);
		await page.locator('.album-photo-grid .photo-card').first().click();
		const viewer = page.getByRole('dialog', { name: 'Photo lightbox' });
		await viewer.getByRole('button', { name: 'Download photo' }).click();
		await expectOnScreen(page, sizes);
		await page.keyboard.press('Escape');
		await expect(sizes).toBeHidden();
		await expect(viewer).toBeVisible();
	});
}

test.describe('on a phone that can share files', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

	/** Installs a share sheet that answers each call with the next outcome. */
	async function open(page: Page, outcomes: Array<'ok' | 'AbortError' | 'NotAllowedError'>) {
		const path = await photoPath(page);
		await page.addInitScript((answers) => {
			const shared: string[] = [];
			Object.assign(window, { shared });
			Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
			Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => {
				const answer = answers.shift();
				shared.push(`${data.files?.[0].name} ${data.files?.[0].type} ${data.files![0].size > 1000}`);
				if (answer !== 'ok') throw new DOMException('', answer);
			} });
		}, outcomes);
		await page.goto(path);
		await page.waitForLoadState('networkidle');
		await page.getByRole('button', { name: 'Download photo' }).tap();
		await page.getByRole('button', { name: /Web Quality/ }).tap();
	}
	const shared = (page: Page) => page.evaluate(() => (window as unknown as { shared: string[] }).shared);
	const oneJpeg = /^\S+_web\.jpg image\/jpeg true$/;

	test('a size opens the share sheet with the image file', async ({ page }) => {
		await open(page, ['ok']);
		await expect.poll(() => shared(page)).toEqual([expect.stringMatching(oneJpeg)]);
		await expect(page.getByRole('group', { name: 'Download sizes' })).toBeHidden();
	});

	test('a photo that outlasts the tap is offered with one more tap', async ({ page }) => {
		await open(page, ['NotAllowedError', 'ok']);
		await page.getByRole('button', { name: 'Save or share photo' }).tap();
		await expect.poll(async () => (await shared(page)).length).toBe(2);
		await expect(page.getByRole('group', { name: 'Download sizes' })).toBeHidden();
	});

	test('a photo still loading is not offered over the next one', async ({ page }) => {
		let release = () => {};
		const held = new Promise<void>((resolve) => { release = resolve; });
		await page.route('**/api/download?**', async (route) => { await held; await route.continue(); });
		await page.addInitScript(() => {
			Object.assign(window, { shared: [] });
			Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
			Object.defineProperty(navigator, 'share', { configurable: true, value: async () => {
				(window as unknown as { shared: string[] }).shared.push('shared');
				throw new DOMException('', 'NotAllowedError');
			} });
		});
		await page.goto(album);
		await page.locator('.album-photo-grid .photo-card').first().tap();
		const viewer = page.getByRole('dialog', { name: 'Photo lightbox' });
		await viewer.getByRole('button', { name: 'Download photo' }).tap();
		await page.getByRole('button', { name: /Web Quality/ }).tap();
		await page.getByRole('button', { name: 'Close download sizes' }).tap();
		await page.keyboard.press('ArrowRight');
		await expect(viewer.getByText(/^2 \/ /).filter({ visible: true })).toBeVisible();
		const arrived = page.waitForResponse('**/api/download?**');
		release();
		await (await arrived).finished();
		await expect(viewer.getByRole('button', { name: 'Download photo' })).toBeEnabled();
		await expect(page.getByText('Your photo is ready.')).toHaveCount(0);
		expect(await shared(page)).toEqual([]);
	});

	test('closing the share sheet keeps the sizes open and reports no failure', async ({ page }) => {
		await open(page, ['AbortError']);
		await expect.poll(async () => (await shared(page)).length).toBe(1);
		await expect(page.getByRole('button', { name: /Web Quality/ })).toBeEnabled();
		await expect(page.getByText('Download failed')).toHaveCount(0);
	});
});

test('a phone that cannot share files still downloads', async ({ browser, baseURL }) => {
	const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
	const page = await context.newPage();
	await page.addInitScript(() => Object.defineProperty(navigator, 'canShare', { value: undefined }));
	await page.goto(await photoPath(page));
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Download photo' }).tap();
	const download = page.waitForEvent('download');
	await page.getByRole('button', { name: /Thumbnail/ }).tap();
	expect((await download).suggestedFilename()).toMatch(/_thumb\.jpg$/);
	await context.close();
});

test('a shared photo link leads to its event', async ({ page }) => {
	await page.goto(await photoPath(page));
	const shared = page.url();
	const newcomer = await page.context().newPage();
	await newcomer.goto(shared);
	await newcomer.waitForLoadState('networkidle');
	await expect(newcomer.getByRole('button', { name: '← Back' })).toHaveCount(0);
	await newcomer.getByRole('link', { name: 'See all photos from this event' }).click();
	await expect(newcomer).toHaveURL(/\/albums\/.*DWdCET$/);
	await expect(newcomer.locator('.album-photo-grid .photo-card').first()).toBeVisible();
});

test('a number with a play or a category finds fewer photos than the number alone', async ({ page }) => {
	const total = async (query: string) => {
		await page.goto(`/photography/explore?${query}`);
		return Number((await page.locator('meta[name="description"]').getAttribute('content'))!.match(/Browse ([\d,]+)/)![1].replace(/,/g, ''));
	};
	const [all, dig, cheer] = [await total('q=number+12'), await total('q=number+12+dig'), await total('jersey=12&category=celebration')];
	expect(dig).toBeGreaterThan(0);
	expect(cheer).toBeGreaterThan(0);
	expect(dig).toBeLessThan(all);
	expect(cheer).toBeLessThan(all);
	expect(await total('jersey=12&play_type=dig')).toBe(dig);
});

test('a number whose play finds nothing shows the number and says so', async ({ page }) => {
	await page.goto('/photography/explore?q=number+12+dig');
	await expect(page.getByText('No photos match')).toHaveCount(0);
	await page.goto('/photography/explore?q=number+98+serve');
	await expect(page.getByText('No photos match Jersey #98 · Serve. Showing Jersey #98.')).toBeVisible();
});

test('the Attack filter shows the attacks', async ({ page }) => {
	await page.goto('/photography/explore');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Play Type' }).first().click();
	const attack = page.locator('label', { hasText: 'Attack' }).first();
	await expect(attack.getByRole('radio')).toBeEnabled();
	await attack.click();
	await expect(page).toHaveURL(/play_type=spike/);
	await expect(page.getByText('Play: Attack')).toBeVisible();
});

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1440, height: 900 }]) {
	test(`the album download menu is on screen at ${viewport.width}x${viewport.height}`, async ({ page }) => {
		await page.setViewportSize(viewport);
		await page.goto(album);
		await page.waitForLoadState('networkidle');
		await page.getByRole('button', { name: 'Download all photos' }).click();
		const menu = page.locator('.bulk-download-menu');
		await menu.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
		const box = (await menu.boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.y).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
		expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
		for (const name of [/Web Quality/, /Original/]) await menu.getByRole('button', { name }).click({ trial: true });
		await page.mouse.click(5, 5);
		await expect(menu).toBeHidden();
	});
}

test('removal drafts identify the right frame, and public downloads share terms without a licensing offer', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const path = await photoPath(page);
	const request = page.getByRole('button', { name: 'Request photo removal' });
	const dialog = page.getByRole('dialog', { name: 'Request photo removal' });
	async function draft(button: Locator) {
		await button.click();
		const draftLink = dialog.getByRole('link', { name: 'Open email draft' });
		const link = new URL((await draftLink.getAttribute('href'))!);
		await dialog.locator('p.select-text').click();
		await page.keyboard.press('ArrowRight');
		await expect(draftLink).toHaveAttribute('href', link.href);
		expect(link.protocol).toBe('mailto:');
		expect(link.pathname).toBe('nino@ninochavez.co');
		expect(link.searchParams.get('subject')).toBe('Photo removal request');
		const body = link.searchParams.get('body')!;
		expect(body).not.toContain('private-query');
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();
		await expect(button).toBeFocused();
		return body;
	}
	await page.waitForLoadState('networkidle');
	expect(await draft(request)).toContain('DWdCET');
	await page.getByRole('button', { name: 'Download all photos' }).click();
	const terms = await page.locator('.bulk-download-menu').getByText(/Personal use and recruiting/).innerText();
	expect(terms).toContain('written permission');
	await page.mouse.click(5, 5);
	await page.getByRole('button', { name: 'Share', exact: true }).click();
	const menu = page.getByRole('menu', { name: 'Share options' });
	await expect(menu.getByText(terms)).toBeInViewport();
	await menu.getByRole('menuitem', { name: 'Pinterest' }).click({ trial: true });
	await menu.getByRole('button', { name: 'Close share menu' }).click();
	await page.locator('.album-photo-grid .photo-card').first().click();
	const viewer = page.getByRole('dialog', { name: 'Photo lightbox' });
	for (let i = 0; i < 2; i++) {
		if (i) await page.keyboard.press('ArrowRight');
		await expect(viewer.getByText(new RegExp('^' + (i + 1) + ' / ')).filter({ visible: true })).toBeVisible();
		const id = await viewer.locator('img[data-analytics-photo-id]').getAttribute('data-analytics-photo-id');
		expect(id).toBeTruthy();
		expect(await draft(viewer.getByRole('button', { name: 'Request photo removal' }))).toContain(id);
		await expect(viewer).toBeVisible();
	}
	// The viewer's Next arrow must not intercept the close button on phones.
	await viewer.getByRole('button', { name: 'Share', exact: true }).click();
	await expect(viewer.getByText(terms)).toBeInViewport();
	await viewer.getByRole('button', { name: 'Close share menu' }).click();
	await viewer.getByRole('button', { name: 'Save photograph' }).click();
	await page.goto('/photography/favorites');
	await expect(page.getByText(terms)).toBeVisible();
	await page.goto(path + '?src=private-query');
	await page.waitForLoadState('networkidle');
	const schema = await page.locator('script[type="application/ld+json"]').evaluateAll(nodes =>
		nodes.map(node => JSON.parse(node.textContent!)).find(item => item['@type'] === 'Photograph'));
	expect(schema.url).toContain('/photography/photo/');
	expect(schema).not.toHaveProperty('offers');
	expect(await draft(request)).toContain(schema.url);
	await page.getByRole('button', { name: 'Download photo' }).click();
	await expect(page.getByText(terms)).toBeVisible();
});
