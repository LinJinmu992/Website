import { buildMarkdown, parseMarkdownPost, listVersions, versionPattern } from './post-store.mjs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { access, copyFile, mkdir, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createAccessVerifier } from './access.mjs';
import { createAuth } from './auth.mjs';
import { createR2Client } from './r2-client.mjs';

import { IMAGE_PIPELINE_VERSION, MAX_IMAGE_BYTES, optimizeUploadedImage } from './image-pipeline.mjs';
import { ContentGit, getContentGitConfig } from './content-git.mjs';
import { MediaStore } from './media-store.mjs';

import { createPublisher } from './publisher.mjs';
import { blogDate } from '../src/scripts/blog-date.mjs';

export const createAdminServer = async ({ root = process.cwd(), env = process.env, publish, accessKeys } = {}) => {
	const postsDir = resolve(root, 'src/content/posts');
	const postsDataFile = resolve(root, 'src/data/posts.ts');
	const photosDataFile = resolve(root, 'src/data/photos.ts');
	const serverDataDir = resolve(root, 'server/data');
	const trashPostsDir = resolve(root, 'server/trash/posts');
	const mediaLibraryFile = resolve(serverDataDir, 'media-library.json');
	const mediaDatabaseFile = resolve(serverDataDir, 'blog.db');
	const adminTmpDir = resolve(dirname(postsDir), '.admin-tmp');
	const distDir = resolve(root, env.BLOG_DIST_DIR ?? 'dist');
	const username = env.ADMIN_USERNAME;
	const passwordHash = env.ADMIN_PASSWORD_HASH;
	const sessionSecret = env.SESSION_SECRET;
	const autoBuild = env.BLOG_AUTO_BUILD !== 'false';
	const mode = env.ADMIN_AUTH_MODE ?? 'password';
	if (!['cloudflare', 'password'].includes(mode)) throw new Error('Invalid ADMIN_AUTH_MODE');
	const verifyAccess = mode === 'cloudflare' ? createAccessVerifier(env, accessKeys) : null;
	const authDisabled = !verifyAccess && env.ADMIN_AUTH_DISABLED === 'true';
	const siteOrigin = new URL(env.BLOG_SITE_URL || 'https://blog.linjinmu.com').origin;
	const uploadBodyLimit = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1024 * 1024;
	const mediaStore = await MediaStore.open({
		dbPath: mediaDatabaseFile,
		legacyJsonPath: mediaLibraryFile,
	});
	const contentGit = new ContentGit({
		config: getContentGitConfig({ root, env }),
		postsDir,
	});

	let mutationQueue = Promise.resolve();

	const withMutationLock = (task) => {
		const result = mutationQueue.then(task, task);
		mutationQueue = result.catch(() => undefined);
		return result;
	};

	const syncContentAfterMutation = async (message) => {
		if (!contentGit.config.enabled) return { enabled: false, synced: false, changed: false };
		try {
			return await contentGit.pushSnapshot(message);
		} catch (error) {
			console.error(JSON.stringify({
				message: 'Private article repository sync failed',
				error: error instanceof Error ? error.message : String(error),
			}));
			return {
				enabled: true,
				synced: false,
				changed: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	};

	const json = (res, status, body, headers = {}) => {
		res.writeHead(status, {
			'content-type': 'application/json; charset=utf-8',
			...headers,
		});
		res.end(JSON.stringify(body));
	};

	const readBody = async (req, limit = 12 * 1024 * 1024) => {
		const chunks = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > limit) {
				const error = new Error('图片过大，请上传小于 45 MB 的图片');
				error.statusCode = 413;
				throw error;
			}
			chunks.push(chunk);
		}

		return Buffer.concat(chunks);
	};

	const readJson = async (req, limit = 12 * 1024 * 1024) => {
		const buffer = await readBody(req, limit);
		if (!buffer.length) return {};
		return JSON.parse(buffer.toString('utf8'));
	};

	const decodeUploadFilename = (value) => {
		try {
			return decodeURIComponent(String(value ?? ''));
		} catch {
			const error = new Error('Invalid upload filename');
			error.statusCode = 400;
			throw error;
		}
	};

	const { isAllowed, verifyPassword, createSession } = createAuth({ username, passwordHash, sessionSecret, authDisabled });

	const slugify = (value) => {
		const slug = String(value ?? '')
			.trim()
			.toLowerCase()
			.replace(/['"]/g, '')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '');

		return slug || `post-${blogDate()}-${Date.now().toString(36)}`;
	};

	const pathExists = async (path) => access(path).then(() => true, () => false);

	const createTransactionDir = async (prefix) => {
		const directory = resolve(adminTmpDir, `${prefix}-${Date.now()}-${randomBytes(6).toString('hex')}`);
		await mkdir(directory, { recursive: true });
		return directory;
	};

	const atomicWriteFile = async (target, content, options = {}) => {
		const transactionDir = await createTransactionDir('write');
		const temporary = resolve(transactionDir, 'next');
		try {
			await writeFile(temporary, content, options);
			await rename(temporary, target);
		} finally {
			await rm(transactionDir, { recursive: true, force: true }).catch(() => undefined);
		}
	};

	const archiveVersion = async (slug, source) => {
		await mkdir(trashPostsDir, { recursive: true });
		await copyFile(source, resolve(trashPostsDir, `${slug}-${Date.now()}-${randomBytes(4).toString('hex')}.md`));
	};

	const runBuild = publish ?? createPublisher({ root, distDir });

	const safePostPath = (slug) => {
		const file = `${slugify(slug)}.md`;
		const target = resolve(postsDir, file);
		if (!target.startsWith(postsDir)) throw new Error('Invalid post path');
		return target;
	};

	const readPost = async (slug) => {
		const normalized = slugify(slug);
		const source = await readFile(safePostPath(normalized), 'utf8');
		return parseMarkdownPost(normalized, source);
	};

	const listPosts = async () => {
		await mkdir(postsDir, { recursive: true });
		const files = await readdir(postsDir);
		const posts = await Promise.all(
			files
				.filter((file) => file.endsWith('.md'))
				.map(async (file) => {
					const slug = file.replace(/\.md$/, '');
					const source = await readFile(resolve(postsDir, file), 'utf8');
					const post = parseMarkdownPost(slug, source);
					return {
						slug: post.slug,
						title: post.title,
						date: post.date,
						description: post.description,
						category: post.category,
						readTime: post.readTime,
						url: `/posts/${post.slug}`,
					};
				}),
		);

		return posts.sort((a, b) => String(b.date).localeCompare(String(a.date)));
	};

	const rebuildIfNeeded = async () => {
		await touchDevWatcher();
		if (!autoBuild) return '';
		return runBuild();
	};

	const touchDevWatcher = async () => {
		const now = new Date();
		await utimes(postsDataFile, now, now).catch(() => null);
		await utimes(photosDataFile, now, now).catch(() => null);
	};

	const normalizeMediaCollection = (value) => (value === 'photos' ? 'photos' : 'blog');

	const readMediaLibrary = async () => mediaStore.list();

	const { sha256, createR2Key, uploadToR2, deleteFromR2 } = createR2Client(env, slugify, normalizeMediaCollection);

	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, `http://${req.headers.host}`);

			res.setHeader('Cache-Control', 'private, no-store');
			const me = req.method === 'GET' && url.pathname === '/admin-api/me';
			const login = req.method === 'POST' && url.pathname === '/admin-api/login';
			const logout = req.method === 'POST' && url.pathname === '/admin-api/logout';
			if (verifyAccess) {
				if (!await verifyAccess(req.headers['cf-access-jwt-assertion'])) {
					return json(res, 401, { error: 'Cloudflare Access 验证失败，请刷新页面重新验证。' });
				}
				if (login || logout) return json(res, 404, { error: '请使用 Cloudflare Access' });
				if (req.method !== 'GET' && req.headers.origin !== siteOrigin) {
					return json(res, 403, { error: '请求来源无效' });
				}
			} else if (!me && !login && !logout && !isAllowed(req)) {
				return json(res, 401, { ok: false, error: 'Unauthorized' });
			}
			if (me) {
				json(res, 200, { ok: true, authenticated: Boolean(verifyAccess) || isAllowed(req), authDisabled, mode });
				return;
			}

			if (req.method === 'GET' && url.pathname === '/admin-api/git/status') {
				json(res, 200, { ok: true, ...contentGit.publicStatus() });
				return;
			}

			if (req.method === 'POST' && url.pathname === '/admin-api/git/test') {
				const config = await contentGit.testConnection();
				json(res, 200, {
					ok: true,
					connected: true,
					repository: config.repository,
					branch: config.branch,
				});
				return;
			}

			if (req.method === 'POST' && url.pathname === '/admin-api/git/sync') {
				const gitSync = await withMutationLock(() => contentGit.pushSnapshot('Manual blog content sync'));
				json(res, 200, { ok: true, gitSync });
				return;
			}

			if (login) {
				if (authDisabled) {
					json(res, 200, { ok: true, authDisabled });
					return;
				}

				const body = await readJson(req);
				if (body.username !== username || !(await verifyPassword(body.password))) {
					json(res, 401, { ok: false, error: '用户名或密码不正确' });
					return;
				}

				const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
				json(res, 200, { ok: true }, {
					'set-cookie': `blog_admin=${encodeURIComponent(createSession(username))}; HttpOnly; Path=/; Max-Age=604800; SameSite=Lax${secure}`,
				});
				return;
			}

			if (logout) {
				json(res, 200, { ok: true }, {
					'set-cookie': 'blog_admin=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax',
				});
				return;
			}

			if (req.method === 'GET' && url.pathname === '/admin-api/media') {
				const collection = url.searchParams.get('collection');
				const items = (await readMediaLibrary())
					.filter((item) => !collection || normalizeMediaCollection(item.collection) === normalizeMediaCollection(collection));
				if (collection === 'photos' && items.length) {
					const files = (await readdir(postsDir)).filter((file) => file.endsWith('.md'));
					const refs = new Map();
					for (const file of files) {
						const body = await readFile(resolve(postsDir, file), 'utf8');
						for (const url of new Set(body.match(/https?:\/\/[^\s"'<>\])]+/g) ?? [])) {
							refs.set(url, (refs.get(url) ?? 0) + 1);
						}
					}
					for (const item of items) item.references = (refs.get(item.url) ?? 0) + (refs.get(item.thumbnailUrl) ?? 0);
				}
				json(res, 200, { ok: true, items });
				return;
			}

			if (req.method === 'GET' && url.pathname === '/admin-api/posts') {
				json(res, 200, { ok: true, posts: await listPosts() });
				return;
			}

			const version = url.pathname.match(/^\/admin-api\/versions(?:\/([^/]+))?$/);
			if (version && ['GET', 'POST'].includes(req.method)) {
				const id = version[1];
				if (!id && req.method === 'GET') {
					json(res, 200, { items: await listVersions(trashPostsDir) });
					return;
				}
				const match = versionPattern.exec(id);
				if (!match) return json(res, 400, { error: '版本编号无效' });
				const slug = match[1];
				const file = resolve(trashPostsDir, id);
				if (req.method === 'GET') {
					json(res, 200, { post: parseMarkdownPost(slug, await readFile(file, 'utf8')) });
					return;
				}
				const { replace } = await readJson(req, 1024);
				await withMutationLock(async () => {
					const target = safePostPath(slug);
					const source = await readFile(file, 'utf8');
					const exists = await pathExists(target);
					if (exists && replace !== true) throw Object.assign(new Error('已有同名文章'), { statusCode: 409 });
					const previous = exists ? await readFile(target) : null;
					if (exists) await archiveVersion(slug, target);
					await mkdir(postsDir, { recursive: true });
					await atomicWriteFile(target, source);
					try { await rebuildIfNeeded(); }
					catch (error) {
						if (previous) await atomicWriteFile(target, previous);
						else await rm(target, { force: true });
						throw error;
					}
				});
				const gitSync = await withMutationLock(() => syncContentAfterMutation(`Restore post: ${slug}`));
				json(res, 200, { ok: true, slug, gitSync });
				return;
			}

			const postMatch = url.pathname.match(/^\/admin-api\/posts\/([^/]+)$/);
			if (postMatch && req.method === 'GET') {
				const slug = decodeURIComponent(postMatch[1]);
				json(res, 200, { ok: true, post: await readPost(slug) });
				return;
			}

			if (postMatch && req.method === 'PUT') {
				const currentSlug = slugify(decodeURIComponent(postMatch[1]));
				const body = await readJson(req, 2 * 1024 * 1024);
				const nextSlug = slugify(body.slug || body.title || currentSlug);
				const category = body.category === '笔记' ? '笔记' : '日常';
				const date = body.date || blogDate();

				if (!body.title || !body.description || !body.body) {
					json(res, 400, { ok: false, error: '标题、描述和正文不能为空' });
					return;
				}

				const changes = {
					title: body.title,
					date,
					description: body.description,
					readTime: body.readTime || '3 分钟',
					category,
					body: body.body,
				};

				const buildOutput = await withMutationLock(async () => {
					const currentPath = safePostPath(currentSlug);
					const nextPath = safePostPath(nextSlug);
					const transactionDir = await createTransactionDir('post-update');
					const backupPath = resolve(transactionDir, `${currentSlug}.md`);
					let succeeded = false;
					const previous = await readFile(currentPath, 'utf8');
					const markdown = buildMarkdown(changes, previous, currentSlug, nextSlug);

					try {
						if (nextSlug === currentSlug) {
							await copyFile(currentPath, backupPath);
							await archiveVersion(currentSlug, backupPath);
							await atomicWriteFile(currentPath, markdown, 'utf8');
							try {
								const output = await rebuildIfNeeded();
								succeeded = true;
								return output;
							} catch (error) {
								await atomicWriteFile(currentPath, await readFile(backupPath));
								throw error;
							}
						}

						if (await pathExists(nextPath)) {
							const error = new Error('新的 Slug 已经存在');
							error.statusCode = 409;
							throw error;
						}

						await atomicWriteFile(nextPath, markdown, 'utf8');
						try {
							await rename(currentPath, backupPath);
							await mkdir(trashPostsDir, { recursive: true });
							await copyFile(backupPath, resolve(trashPostsDir, `${currentSlug}-${Date.now()}-${randomBytes(4).toString('hex')}.md`));
							const output = await rebuildIfNeeded();
							succeeded = true;
							return output;
						} catch (error) {
							await rm(nextPath, { force: true }).catch(() => undefined);
							if (await pathExists(backupPath)) await rename(backupPath, currentPath);
							throw error;
						}
					} finally {
						if (succeeded) await rm(transactionDir, { recursive: true, force: true }).catch(() => undefined);
					}
				});
				const gitSync = await withMutationLock(() => syncContentAfterMutation(`Update post: ${nextSlug}`));
				json(res, 200, {
					ok: true,
					slug: nextSlug,
					url: `/posts/${nextSlug}`,
					built: autoBuild,
					buildOutput,
					gitSync,
				});
				return;
			}

			if (postMatch && req.method === 'DELETE') {
				const slug = slugify(decodeURIComponent(postMatch[1]));
				const buildOutput = await withMutationLock(async () => {
					const source = safePostPath(slug);
					const transactionDir = await createTransactionDir('post-delete');
					const backupPath = resolve(transactionDir, `${slug}.md`);
					let succeeded = false;
					await rename(source, backupPath);
					try {
						await mkdir(trashPostsDir, { recursive: true });
						await copyFile(backupPath, resolve(trashPostsDir, `${slug}-${Date.now()}-${randomBytes(4).toString('hex')}.md`));
						const output = await rebuildIfNeeded();
						succeeded = true;
						return output;
					} catch (error) {
						if (await pathExists(backupPath)) await rename(backupPath, source);
						throw error;
					} finally {
						if (succeeded) await rm(transactionDir, { recursive: true, force: true }).catch(() => undefined);
					}
				});
				const gitSync = await withMutationLock(() => syncContentAfterMutation(`Delete post: ${slug}`));
				json(res, 200, { ok: true, slug, built: autoBuild, buildOutput, gitSync });
				return;
			}

			if (req.method === 'POST' && url.pathname === '/admin-api/posts') {
				const body = await readJson(req, 2 * 1024 * 1024);
				const category = body.category === '笔记' ? '笔记' : '日常';
				const date = body.date || blogDate();
				const slug = slugify(body.slug || body.title);

				if (!body.title || !body.description || !body.body) {
					json(res, 400, { ok: false, error: '标题、描述和正文不能为空' });
					return;
				}

				const markdown = buildMarkdown({
					title: body.title,
					date,
					description: body.description,
					readTime: body.readTime || '3 分钟',
					category,
					body: body.body,
				});
				const target = safePostPath(slug);
				const buildOutput = await withMutationLock(async () => {
					await mkdir(postsDir, { recursive: true });
					if (await pathExists(target)) {
						const error = new Error('Slug 已经存在');
						error.statusCode = 409;
						throw error;
					}

					await atomicWriteFile(target, markdown, 'utf8');
					try {
						return await rebuildIfNeeded();
					} catch (error) {
						await rm(target, { force: true }).catch(() => undefined);
						throw error;
					}
				});
				const gitSync = await withMutationLock(() => syncContentAfterMutation(`Publish post: ${slug}`));
				json(res, 201, {
					ok: true,
					slug,
					url: `/posts/${slug}`,
					path: target,
					built: autoBuild,
					buildOutput,
					gitSync,
				});
				return;
			}

			if (req.method === 'POST' && url.pathname === '/admin-api/photos') {
				const { ids, action, title, description, takenOn } = await readJson(req, 128 * 1024);
				if (!Array.isArray(ids) || !ids.length || !['publish', 'remove', 'restore', 'edit'].includes(action)
					|| (action !== 'publish' && ids.length !== 1)
					|| (takenOn && (!/^\d{4}-\d{2}-\d{2}$/.test(takenOn) || !Number.isFinite(Date.parse(takenOn)) || new Date(takenOn).toISOString().slice(0, 10) !== takenOn))) {
					return json(res, 400, { error: '请检查照片和拍摄日期' });
				}
				const changed = await withMutationLock(async () => {
					const wanted = new Set(ids);
					const photos = mediaStore.list('photos').filter((item) => wanted.has(item.id));
					if (photos.length !== wanted.size) throw Object.assign(new Error('照片不存在'), { statusCode: 404 });
					const previous = photos.filter(({ photo }) => action !== 'publish' || photo.pending);
					if (!previous.length) return 0;
					const next = previous.map(({ id, photo }) => {
						if (action === 'edit') return { id, photo: { ...photo, title: String(title ?? '').trim().slice(0, 120),
							description: String(description ?? '').trim().slice(0, 1000), takenOn: takenOn || '' } };
						return { id, photo: { ...photo, pending: false, removed: action === 'remove' } };
					});
					mediaStore.updatePhotos(next);
					try { await rebuildIfNeeded(); }
					catch (error) {
						mediaStore.updatePhotos(previous);
						throw error;
					}
					return next.length;
				});
				json(res, 200, { ok: true, changed, built: autoBuild && !!changed });
				return;
			}

			if (req.method === 'POST' && url.pathname === '/admin-api/upload') {
				const requestContentType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
				const isLegacyJsonUpload = requestContentType === 'application/json';
				const body = isLegacyJsonUpload
					? await readJson(req, uploadBodyLimit)
					: {
						filename: decodeUploadFilename(req.headers['x-upload-filename']),
						contentType: requestContentType,
						collection: req.headers['x-upload-collection'],
					};
				const buffer = isLegacyJsonUpload
					? Buffer.from(String(body.data ?? ''), 'base64')
					: await readBody(req, MAX_IMAGE_BYTES);
				if (!body.filename || !buffer.length) {
					json(res, 400, { ok: false, error: '缺少文件' });
					return;
				}

				const hash = sha256(buffer);
				const collection = normalizeMediaCollection(body.collection);
				const pending = collection === 'photos' && req.headers['x-photo-batch'] === '1';
				// Wait for any pending photo build to commit or roll back before reusing its row.
				const findExisting = () => mediaStore.findReusable(hash, collection, IMAGE_PIPELINE_VERSION);
				const cached = await withMutationLock(findExisting);
				const optimized = cached ? null : await optimizeUploadedImage(buffer, { collection });

				const result = cached ? { reused: true, item: cached, buildOutput: '' } : await withMutationLock(async () => {
					const existing = findExisting();
					if (existing) return { reused: true, item: existing, buildOutput: '' };

					const fullKey = createR2Key({ filename: body.filename, hash, collection });
					const thumbnailKey = optimized.thumbnail
						? createR2Key({ filename: body.filename, hash, collection, suffix: '-thumb' })
						: null;
					let uploaded = null;
					let thumbnail = null;

					try {
						if (optimized.thumbnail && thumbnailKey) {
							thumbnail = await uploadToR2({
								key: thumbnailKey,
								contentType: optimized.thumbnail.contentType,
								buffer: optimized.thumbnail.buffer,
							});
						}

						uploaded = await uploadToR2({
							key: fullKey,
							contentType: optimized.full.contentType,
							buffer: optimized.full.buffer,
						});

						const item = {
							id: randomBytes(8).toString('hex'),
							pipelineVersion: IMAGE_PIPELINE_VERSION,
							photo: pending ? { pending: true } : {},
							collection,
							filename: body.filename,
							contentType: optimized.full.contentType,
							size: optimized.full.size,
							originalSize: optimized.original.size,
							width: optimized.full.width,
							height: optimized.full.height,
							hash,
							key: uploaded.key,
							url: uploaded.url,
							thumbnailKey: thumbnail?.key,
							thumbnailUrl: thumbnail?.url,
							thumbnailWidth: optimized.thumbnail?.width,
							thumbnailHeight: optimized.thumbnail?.height,
							createdAt: new Date().toISOString(),
						};
						const replacedItems = mediaStore.upsert(item);

						try {
							const buildOutput = collection === 'photos' && !pending ? await rebuildIfNeeded() : '';
							return { reused: false, item, buildOutput };
						} catch (error) {
							mediaStore.rollbackUpsert(item.id, replacedItems);
							throw error;
						}
					} catch (error) {
						await deleteFromR2(uploaded?.key);
						await deleteFromR2(thumbnail?.key);
						throw error;
					}
				});

				json(res, result.reused ? 200 : 201, {
					ok: true,
					reused: result.reused,
					item: result.item,
					url: result.item.url,
					built: !result.reused && collection === 'photos' && !pending && autoBuild,
					buildOutput: result.buildOutput,
				});
				return;
			}

			json(res, 404, { ok: false, error: 'Not found' });
		} catch (error) {
			json(res, error.statusCode ?? 500, { ok: false, error: error.message ?? String(error) });
		}
	});
	server.once('close', () => mediaStore.close());
	return server;
};
