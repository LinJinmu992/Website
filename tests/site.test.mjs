import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.BLOG_DIST_DIR || 'dist');
const origin = 'https://blog.test';

test('article cards stagger above the fold and fade in when scrolled into view', async (t) => {
	const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
	t.after(() => browser.close());
	const page = await browser.newPage({ reducedMotion: 'no-preference' });
	page.setDefaultTimeout(5000);
	// The public repository has no private posts. Keep the built grid's Astro scope.
	const html = (await readFile(resolve(dist, 'articles/index.html'), 'utf8'))
		.replace(/(<div class="article-grid"[^>]*>)/, (grid) => {
			const scope = grid.match(/data-astro-cid-[\w-]+/)?.[0] ?? '';
			return grid + Array.from({ length: 14 }, (_, i) =>
				`<article ${scope} class="card-enter" data-category="笔记" style="--card-delay:${360 + i * 60}ms">Sample ${i}</article>`).join('');
		});
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		if (url.pathname === '/articles/') return route.fulfill({ contentType: 'text/html', body: html });
		return route.fulfill({ path: resolve(dist, '.' + url.pathname) });
	});
	const cards = page.locator('.article-grid article');
	for (const width of [1280, 390]) {
		await page.setViewportSize({ width, height: 820 });
		await page.goto(origin + '/articles/');
		await page.waitForFunction(() => document.querySelector('[data-count]').textContent);
		assert.equal(await cards.first().evaluate((el) => getComputedStyle(el).animationName.includes('card-enter')), true);
		assert.equal(await cards.nth(9).evaluate((el) => getComputedStyle(el).opacity), '0');
		await cards.nth(9).scrollIntoViewIfNeeded();
		await page.waitForFunction(() => document.querySelectorAll('.article-grid article')[9].getAnimations().length > 0);
		await cards.nth(9).evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
		assert.equal(await cards.nth(9).evaluate((el) => getComputedStyle(el).opacity), '1');
		await page.click('[data-more]');
		await cards.nth(13).scrollIntoViewIfNeeded();
		await page.waitForFunction(() => getComputedStyle(document.querySelectorAll('.article-grid article')[13]).opacity === '1');
		await page.click('[data-filter="日常"]');
		assert.equal(await cards.first().isVisible(), false);
	}
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.goto(origin + '/articles/');
	assert.equal(await cards.first().evaluate((el) => getComputedStyle(el).animationName), 'none');
	assert.equal(await cards.nth(9).evaluate((el) => getComputedStyle(el).opacity), '1');
});

test('article images, fetched previews and photos use the same lightbox', async (t) => {
	const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
	t.after(() => browser.close());
	const page = await browser.newPage({ reducedMotion: 'reduce' });
	page.setDefaultTimeout(6000);
	const article = `<article class="post"><div class="prose">
		<a href="large.svg" target="_blank"><img src="large.svg" alt="Lake"></a>
		<picture><img src="/sky.svg" alt="Sky"></picture>
		<a href="/articles/"><img src="/link.svg" alt="Link"></a>
	</div></article>`;
	const home = (await readFile(resolve(dist, 'index.html'), 'utf8'))
		.replace(/<div class="post-list"[^>]*>/, '$&<article data-post="sample"><a href="/posts/sample/" data-preview-link="sample">Sample</a></article>')
		.replace(/<aside class="article-preview"[^>]*>/, '$&<article class="preview-content" data-preview="sample" hidden><div class="preview-prose"></div></article>');
	const photos = (await readFile(resolve(dist, 'photos/index.html'), 'utf8'))
		.replace(/<body[^>]*>/, '$&<figure class="photo-card"><a data-photo-open data-photo-name="Sea" href="/full.svg"><img src="/thumb.svg" alt="Sea"></a></figure>');
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (path === '/detail/') return route.fulfill({ contentType: 'text/html', body: home.replace(/<body[^>]*>/, '$&' + article) });
		if (path === '/posts/sample/') return route.fulfill({ contentType: 'text/html', body: article });
		if (path === '/photos/' || path === '/') return route.fulfill({ contentType: 'text/html', body: path === '/' ? home : photos });
		if (path.endsWith('.svg')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1200"/>' });
		return route.fulfill({ path: resolve(dist, '.' + path) });
	});
	const dialog = page.locator('dialog[data-photo-lightbox]');
	const checkImage = async (selector, name, path) => {
		const image = page.locator(selector);
		await image.scrollIntoViewIfNeeded();
		const before = await page.evaluate(() => [location.href, scrollY]);
		await image.click();
		await dialog.waitFor();
		const full = dialog.locator('img');
		await full.evaluate((img) => img.decode());
		assert.equal(await full.evaluate((img) => img.src), origin + path);
		assert.equal(await dialog.locator('p').textContent(), name);
		const box = await full.boundingBox();
		assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= page.viewportSize().width && box.y + box.height <= page.viewportSize().height);
		if (name === 'Lake') await page.keyboard.press('Escape');
		else if (name === 'Sky') await page.mouse.click(3, 3);
		else await dialog.locator('button').click();
		await dialog.waitFor({ state: 'hidden' });
		assert.deepEqual(await page.evaluate(() => [location.href, scrollY]), before);
	};
	await page.goto(origin);
	await page.click('[data-preview-link="sample"]');
	await checkImage('.preview-prose img[alt="Lake"]', 'Lake', '/posts/sample/large.svg');
	await page.setViewportSize({ width: 375, height: 812 });
	await page.goto(origin + '/detail/');
	await checkImage('.prose img[alt="Lake"]', 'Lake', '/detail/large.svg');
	await checkImage('.prose img[alt="Sky"]', 'Sky', '/sky.svg');
	assert.equal(await page.locator('.prose a[href="/articles/"]').getAttribute('aria-haspopup'), null);
	await page.goto(origin + '/photos/');
	await checkImage('img[src="/thumb.svg"]', 'Sea', '/full.svg');
});

test('theme follows local 07:00 and 19:00 boundaries and expires manual overrides', async (t) => {
	const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
	t.after(() => browser.close());
	const page = await browser.newPage({ timezoneId: 'Asia/Hong_Kong', reducedMotion: 'reduce' });
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) return route.abort();
		return route.fulfill({ path: resolve(dist, url.pathname === '/' ? 'index.html' : '.' + url.pathname) });
	});
	await page.clock.install({ time: new Date('2026-12-12T06:58:00+08:00') });
	await page.clock.pauseAt(new Date('2026-12-12T06:59:59+08:00'));
	await page.goto(origin);
	const theme = () => page.locator('html').getAttribute('data-theme');
	assert.equal(await theme(), 'dark');
	await page.clock.fastForward(1000);
	assert.equal(await theme(), 'light');
	await page.clock.fastForward('12:00:00');
	assert.equal(await theme(), 'dark');
	await page.locator('.theme-toggle').dispatchEvent('click');
	assert.equal(await theme(), 'light');
	await page.reload();
	assert.equal(await theme(), 'light');
	await page.clock.fastForward('12:00:00');
	assert.equal(await theme(), 'light');
	await page.clock.fastForward('12:00:00');
	assert.equal(await theme(), 'dark');
});

test('built pages expose valid feeds, search, preview and a single mobile batch publication', async (t) => {
	const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
	t.after(() => browser.close());
	const page = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
	page.setDefaultTimeout(6000);
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	const publications = [];
	let uploads = 0;
	await page.route('**/*', async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== origin) return route.abort();
		const path = url.pathname;
		if (path.startsWith('/admin-api/')) {
			if (path.endsWith('/photos')) publications.push(request.postDataJSON());
			if (path.endsWith('/upload')) {
				assert.equal(request.headers()['x-photo-batch'], '1');
				return route.fulfill({ json: { item: { id: String(++uploads), photo: { pending: true } } } });
			}
			return route.fulfill({ json: { ok: true, authenticated: true, items: [], posts: [] } });
		}
		const file = resolve(dist, '.' + path + (path.endsWith('/') ? 'index.html' : ''));
		await route.fulfill({ path: file });
	});
	await page.goto(origin + '/articles/');
	const feed = new URL('/rss.xml', process.env.BLOG_SITE_URL || 'https://blog.linjinmu.com').href;
	const rss = page.locator('[data-copy-rss]');
	assert.equal(await rss.getAttribute('href'), feed);
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', { value: {
			writeText: async (text) => { window.copiedFeed = text; },
		} });
	});
	await rss.click();
	assert.equal(await page.evaluate(() => window.copiedFeed), feed);
	assert.equal(await rss.textContent(), '已复制');
	assert.equal(page.url(), origin + '/articles/');
	await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('Denied'); }; });
	const prompt = page.waitForEvent('dialog').then(async (dialog) => {
		const value = dialog.defaultValue();
		await dialog.dismiss();
		return value;
	});
	await rss.click();
	assert.equal(await prompt, feed);
	const xml = await Promise.all(['rss.xml', 'sitemap.xml'].map((name) => readFile(resolve(dist, name), 'utf8')));
	assert.ok(await page.evaluate((docs) => docs.every((source) => !new DOMParser().parseFromString(source, 'application/xml').querySelector('parsererror')), xml));
	assert.doesNotMatch(xml[1], /\/admin/);
	assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), new URL('/articles/', process.env.BLOG_SITE_URL || 'https://blog.linjinmu.com').href);
	await page.fill('[data-search]', 'unlikely-search-test-926343');
	assert.equal(await page.locator('.article-grid article:visible').count(), 0);
	await page.goto(origin + '/admin/');
	if (process.env.ADMIN_AUTH_MODE === 'cloudflare') {
		assert.equal(await page.locator('input[type=password]').count(), 0);
		await page.getByText('退出 Access').waitFor();
	}
	await page.click('[data-new-post]');
	await page.fill('[name=body]', '## Preview\n\n<img src=x onerror=alert(1)>');
	await page.click('[data-preview] summary');
	await page.waitForSelector('.markdown-preview h2');
	assert.equal(await page.locator('.markdown-preview img').count(), 0);
	page.on('dialog', (dialog) => dialog.accept());
	await page.goto(origin + '/admin/photos/');
	await page.waitForSelector('[data-photo-manager]:visible');
	const buffer = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
	await page.setInputFiles('[data-photo-image]', ['a.png', 'b.png'].map((name) => ({ name, mimeType: 'image/png', buffer })));
	await page.getByText('处理完成', { exact: false }).waitFor();
	assert.deepEqual(publications, [{ action: 'publish', ids: ['1', '2'] }]);
	assert.deepEqual(errors, []);
});
