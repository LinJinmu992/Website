import type { APIRoute } from 'astro';
import { posts } from '../data/posts';
import { documentXml, xml } from '../data/xml';

export const GET: APIRoute = ({ site }) => {
	const items = posts.slice(0, 30).map((post) => {
		const url = xml(new URL('/posts/' + post.slug + '/', site).href);
		const date = new Date(post.date + 'T00:00:00+08:00').toUTCString();
		return `<item><title>${xml(post.title)}</title><link>${url}</link><guid>${url}</guid><description>${xml(post.description)}</description><pubDate>${date}</pubDate></item>`;
	});
	return documentXml(`<rss version="2.0"><channel><title>林衿慕</title><link>${site}</link><description>技术与日常</description><language>zh-CN</language>${items.join('')}</channel></rss>`);
};
