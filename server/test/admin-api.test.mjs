import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createHash, scryptSync } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { createAdminServer } from '../admin-app.mjs';
import { createPublisher } from '../publisher.mjs';

import { IMAGE_PIPELINE_VERSION } from '../image-pipeline.mjs';
import { blogDate } from '../../src/scripts/blog-date.mjs';

const post = { title: 'Test title', slug: 'first', date: '2026-09-09', description: 'Test description', body: '# Test body' };

const fixture = async (t, { authenticated = true, media = [], accessKeys, accessEnv = {} } = {}) => {
	const root = await fs.mkdtemp(join(tmpdir(), 'blog-admin-api-'));
	const postsDir = join(root, 'src/content/posts');
	const distDir = join(root, 'dist');
	await fs.mkdir(postsDir, { recursive: true });
	await fs.mkdir(distDir);
	await fs.writeFile(join(distDir, 'index.html'), 'original deployment');
	if (media.length) {
		await fs.mkdir(join(root, 'server/data'), { recursive: true });
		await fs.writeFile(join(root, 'server/data/media-library.json'), JSON.stringify(media));
	}
	const mode = { builds: 0, failBuild: false, failPublish: false, failRecovery: false };
	const publish = createPublisher({
		root, distDir, platform: 'linux',
		build: async (outDir) => {
			mode.builds++;
			if (mode.failBuild) throw new Error('injected build failure');
			await fs.mkdir(outDir, { recursive: true });
			await fs.writeFile(join(outDir, 'index.html'), (await fs.readdir(postsDir)).filter((name) => name.endsWith('.md')).sort().join(','));
			return 'fixture build complete';
		},
		fs: { ...fs, rename: async (source, target) => {
			if (target === distDir && ((mode.failPublish && source.endsWith(`${sep}dist`)) || mode.failRecovery)) {
				throw Object.assign(new Error('injected publish failure'), { code: 'EIO' });
			}
			return fs.rename(source, target);
		} },
	});
	const salt = Buffer.from('fixture-salt');
	const passwordHash = `scrypt$16384$8$1$${salt.toString('base64url')}$${scryptSync('fixture-password', salt, 64).toString('base64url')}`;
	const server = await createAdminServer({ root, publish, accessKeys, env: {
		...accessEnv,
		ADMIN_AUTH_DISABLED: String(authenticated), CONTENT_GIT_ENABLED: 'false',
		ADMIN_USERNAME: 'fixture-admin', ADMIN_PASSWORD_HASH: passwordHash, SESSION_SECRET: 'fixture-session-secret',
	} });
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.after(async () => {
		await new Promise((done, reject) => {
			server.close((error) => error ? reject(error) : done());
			server.closeAllConnections();
		});
		assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep));
		await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});
	const request = async (path, method = 'GET', body, cookie, headers = {}) => {
		const response = await fetch(`http://127.0.0.1:${server.address().port}/admin-api${path}`, {
			method, headers: { ...headers, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: response.status, cookie: response.headers.get('set-cookie'), data: await response.json() };
	};
	return { root, postsDir, distDir, mode, request };
};

test('admin HTTP API requires login and issues a working session cookie', async (t) => {
	const { request } = await fixture(t, { authenticated: false });
	assert.equal((await request('/posts')).status, 401);
	assert.equal((await request('/posts', 'POST', post)).status, 401);
	assert.equal((await request('/login', 'POST', { username: 'fixture-admin', password: 'wrong' })).status, 401);
	const login = await request('/login', 'POST', { username: 'fixture-admin', password: 'fixture-password' });
	assert.equal(login.status, 200);
	assert.match(login.cookie, /HttpOnly/);
	assert.equal((await request('/posts', 'GET', undefined, login.cookie.split(';')[0])).status, 200);
	assert.match((await request('/logout', 'POST', {})).cookie, /Max-Age=0/);
});

test('admin HTTP API publishes, edits, renames and deletes articles with collision protection', async (t) => {
	const { request, postsDir, distDir, root } = await fixture(t);
	assert.equal((await request('/posts', 'POST', { ...post, title: '' })).status, 400);
	assert.equal((await request('/posts', 'POST', post)).status, 201);
	assert.equal((await request('/posts', 'POST', post)).status, 409);
	assert.equal((await request('/posts/first', 'PUT', { ...post, title: '<img src=x onerror="alert(1)">' })).status, 200);
	assert.equal((await request('/posts/first')).data.post.title, '<img src=x onerror="alert(1)">');
	assert.equal((await request('/posts', 'POST', { ...post, slug: 'other' })).status, 201);
	assert.equal((await request('/posts/first', 'PUT', { ...post, slug: 'other' })).status, 409);
	assert.equal((await request('/posts/first', 'PUT', { ...post, slug: 'renamed' })).status, 200);
	await assert.rejects(fs.access(join(postsDir, 'first.md')), { code: 'ENOENT' });
	assert.equal((await request('/posts/renamed', 'DELETE')).status, 200);
	assert.equal(await fs.readFile(join(distDir, 'index.html'), 'utf8'), 'other.md');
	assert.equal((await fs.readdir(join(root, 'server/trash/posts'))).length, 3);
});

test('failed builds roll back article creation, edit, rename and deletion through HTTP', async (t) => {
	const { request, mode, postsDir, distDir } = await fixture(t);
	await request('/posts', 'POST', post);
	const previous = await fs.readFile(join(postsDir, 'first.md'), 'utf8');
	mode.failBuild = true;
	assert.equal((await request('/posts', 'POST', { ...post, slug: 'new' })).status, 500);
	assert.equal((await request('/posts/first', 'PUT', { ...post, body: 'changed' })).status, 500);
	assert.equal((await request('/posts/first', 'PUT', { ...post, slug: 'renamed' })).status, 500);
	assert.equal((await request('/posts/first', 'DELETE')).status, 500);
	// Windows can keep a delete-pending temporary directory entry for a few milliseconds.
	if (process.platform === 'win32') {
		for (let retry = 0; retry < 5 && (await fs.readdir(postsDir)).length !== 1; retry++) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	assert.deepEqual(await fs.readdir(postsDir), ['first.md']);
	assert.equal(await fs.readFile(join(postsDir, 'first.md'), 'utf8'), previous);
	assert.equal(await fs.readFile(join(distDir, 'index.html'), 'utf8'), 'first.md');
	mode.failBuild = false;
	assert.equal((await request('/posts/first', 'PUT', { ...post, body: 'recovered' })).status, 200);
});

test('HTTP publish failures preserve the last deployment even if automatic recovery fails', async (t) => {
	const { request, mode, root, postsDir, distDir } = await fixture(t);
	await request('/posts', 'POST', post);
	mode.failPublish = true;
	assert.equal((await request('/posts/first', 'DELETE')).status, 500);
	assert.equal(await fs.readFile(join(distDir, 'index.html'), 'utf8'), 'first.md');
	mode.failRecovery = true;
	const result = await request('/posts/first', 'DELETE');
	assert.equal(result.status, 500);
	assert.match(result.data.error, /恢复文件保留在/);
	await fs.access(join(postsDir, 'first.md'));
	const [transaction] = await fs.readdir(join(root, '.admin-tmp'));
	assert.equal(await fs.readFile(join(root, '.admin-tmp', transaction, 'previous-dist/index.html'), 'utf8'), 'first.md');
});

test('concurrent creates for the same slug cannot overwrite each other', async (t) => {
	const { request } = await fixture(t);
	const results = await Promise.all([request('/posts', 'POST', post), request('/posts', 'POST', { ...post, body: 'second request' })]);
	assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
});

test('blog calendar changes at midnight in Hong Kong', () => {
	assert.equal(blogDate(new Date('2026-12-31T15:59:59Z')), '2026-12-31');
	assert.equal(blogDate(new Date('2026-12-31T16:00:00Z')), '2027-01-01');
});

test('matching media bypasses decoding only for the same collection and pipeline', async (t) => {
	// A non-image sentinel makes an accidental call to Sharp observable.
	const bytes = Buffer.from('decoder sentinel');
	const item = {
		id: 'cached', pipelineVersion: IMAGE_PIPELINE_VERSION, collection: 'photos', filename: 'test.jpg',
		hash: createHash('sha256').update(bytes).digest('hex'), key: 'photos/test.jpg',
		url: 'https://img.example/photos/test.jpg', createdAt: '2026-01-01T00:00:00Z',
	};
	const { request } = await fixture(t, { media: [item] });
	const body = { filename: item.filename, collection: 'photos', data: bytes.toString('base64') };
	const hit = await request('/upload', 'POST', body);
	assert.equal(hit.status, 200);
	assert.equal(hit.data.item.id, item.id);
	assert.equal(hit.data.reused, true);
	assert.equal(hit.data.built, false);
	assert.equal((await request('/upload', 'POST', { ...body, collection: 'blog' })).status, 400);
	const stale = await fixture(t, { media: [{ ...item, pipelineVersion: IMAGE_PIPELINE_VERSION - 1 }] });
	assert.equal((await stale.request('/upload', 'POST', body)).status, 400);
});

test('versions preserve YAML, reject collisions and roll back failed restores', async (t) => {
	const { request, mode, postsDir } = await fixture(t);
	const file = join(postsDir, 'first.md');
	await fs.writeFile(file, '---\ntitle: First\ndescription: |\n  Line one\n  Line two\ntags: [example]\n---\nOld');
	assert.match((await request('/posts/first')).data.post.description, /Line two/);
	assert.equal((await request('/posts/first', 'PUT', post)).status, 200);
	assert.match(await fs.readFile(file, 'utf8'), /example/);
	const [{ id }] = (await request('/versions')).data.items;
	const path = '/versions/' + id;
	assert.equal((await request(path)).data.post.body, 'Old');
	assert.equal((await request(path, 'POST', {})).status, 409);
	mode.failBuild = true;
	assert.equal((await request(path, 'POST', { replace: true })).status, 500);
	assert.equal((await request('/posts/first')).data.post.body, post.body);
	mode.failBuild = false;
	await request('/posts/first', 'DELETE');
	assert.equal((await request(path, 'POST', {})).status, 200);
	assert.equal((await request('/posts/first')).data.post.body, 'Old');
});

test('photo batches publish once, preserve pending work on failure and allow recovery', async (t) => {
	const media = ['a', 'b'].map((id) => ({
		id, collection: 'photos', key: id, filename: id, url: 'https://img.example/' + id, photo: { pending: true },
	}));
	const { request, mode } = await fixture(t, { media });
	const change = (action, ids, fields) => request('/photos', 'POST', { action, ids, ...fields });
	const get = async () => (await request('/media?collection=photos')).data.items;
	mode.failBuild = true;
	assert.equal((await change('publish', ['a', 'b'])).status, 500);
	assert.ok((await get()).every((item) => item.photo.pending));
	mode.failBuild = false;
	assert.equal((await change('publish', ['a', 'b'])).data.changed, 2);
	assert.equal((await change('publish', ['a'])).data.changed, 0);
	assert.equal(mode.builds, 2);
	assert.equal((await change('edit', ['a'], { takenOn: '2026-02-30' })).status, 400);
	await change('edit', ['a'], { title: 'Example', takenOn: '2025-12-01' });
	await change('remove', ['a']);
	assert.equal((await get()).find((item) => item.id === 'a').photo.removed, true);
	await change('restore', ['a']);
	const restored = (await get()).find((item) => item.id === 'a');
	assert.equal(restored.photo.title, 'Example');
	assert.equal(restored.photo.removed, false);
});

test('Access-only mode verifies signed user identity and ignores legacy password and cookie auth', async (t) => {
	const { privateKey, publicKey } = await generateKeyPair('RS256');
	const issuer = 'https://fixture.cloudflareaccess.com';
	const audience = 'a'.repeat(64);
	const email = 'editor@example.org';
	const accessEnv = { ADMIN_AUTH_MODE: 'cloudflare', CF_ACCESS_ISSUER: issuer, CF_ACCESS_AUD: audience, CF_ACCESS_EMAIL: email };
	const { request } = await fixture(t, { accessKeys: publicKey, accessEnv });
	const token = (overrides = {}, key = privateKey) => new SignJWT({ type: 'app', email, iss: issuer,
		aud: [audience], sub: 'fixture', exp: Math.floor(Date.now() / 1000) + 120, ...overrides })
		.setProtectedHeader({ alg: 'RS256' }).sign(key);
	const headers = { 'cf-access-jwt-assertion': await token() };
	const legacy = await fixture(t, { authenticated: false });
	const credentials = { username: 'fixture-admin', password: 'fixture-password' };
	const { cookie } = await legacy.request('/login', 'POST', credentials);
	assert.equal((await request('/posts', 'GET', undefined, cookie)).status, 401);
	assert.equal((await request('/login', 'POST', credentials)).status, 401);
	assert.equal((await request('/login', 'POST', credentials, null, headers)).status, 404);
	for (const bad of [{ email: 'other@example.org' }, { aud: ['wrong'] }, { iss: 'wrong' }, { exp: 1 }, { type: 'meta' }]) {
		assert.equal((await request('/me', 'GET', undefined, null, { 'cf-access-jwt-assertion': await token(bad) })).status, 401);
	}
	const wrong = await generateKeyPair('RS256');
	assert.equal((await request('/me', 'GET', undefined, null, { 'cf-access-jwt-assertion': await token({}, wrong.privateKey) })).status, 401);
	const me = await request('/me', 'GET', undefined, null, headers);
	assert.equal(me.data.authenticated, true);
	assert.equal(me.data.authDisabled, false);
	assert.equal((await request('/posts', 'POST', post, null, { ...headers, origin: 'https://other.test' })).status, 403);
	assert.equal((await request('/posts', 'POST', post, null, { ...headers, origin: 'https://blog.linjinmu.com' })).status, 201);
	await assert.rejects(createAdminServer({ env: { ADMIN_AUTH_MODE: 'cloudflare' } }), /Access configuration/);
});
