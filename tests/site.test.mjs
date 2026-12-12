import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.BLOG_DIST_DIR || 'dist');
const origin = 'https://blog.test';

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
