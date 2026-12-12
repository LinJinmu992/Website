import { load, dump } from 'js-yaml';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const metadata = (source) => {
	const raw = header.exec(source)?.[1];
	const fields = raw ? load(raw) : {};
	if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('文章元数据格式错误');
	return fields;
};

export function parseMarkdownPost(slug, source) {
	const fields = metadata(source);
	return {
		slug, title: fields.title ?? slug, date: fields.date ?? '', description: fields.description ?? '',
		readTime: fields.readTime ?? '', category: fields.category === '笔记' ? '笔记' : '日常',
		body: source.replace(header, '').trim(),
	};
}

export function buildMarkdown({ body, ...fields }, previous = '', oldSlug, slug) {
	const meta = metadata(previous);
	for (const [key, value] of Object.entries(fields)) meta[key] = String(value).trim();
	if (oldSlug && oldSlug !== slug) {
		const aliases = Array.isArray(meta.previousSlugs) ? meta.previousSlugs : [];
		meta.previousSlugs = [...new Set([...aliases, oldSlug])].filter((alias) => alias !== slug);
	}
	return '---\n' + dump(meta, { lineWidth: -1 }) + '---\n\n' + String(body).trim() + '\n';
}

export const versionPattern = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(\d{13})-[a-f0-9]{8}\.md$/;
export async function listVersions(dir) {
	const files = await readdir(dir).catch((error) => {
		if (error.code === 'ENOENT') return [];
		throw error;
	});
	return Promise.all(files.filter((id) => versionPattern.test(id)).map(async (id) => {
		const [, slug, timestamp] = versionPattern.exec(id);
		const { title } = parseMarkdownPost(slug, await readFile(join(dir, id), 'utf8'));
		return { id, slug, title, timestamp: Number(timestamp) };
	})).then((items) => items.sort((a, b) => b.timestamp - a.timestamp));
}
