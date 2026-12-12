import type { APIRoute } from 'astro';
import { posts } from '../data/posts';
import { documentXml, xml } from '../data/xml';

export const GET: APIRoute = ({ site }) => {
	const paths = ['/', '/articles/', '/archive/', '/about/', '/photos/', ...posts.map(({ slug }) => '/posts/' + slug + '/')];
	const urls = paths.map((path) => '<url><loc>' + xml(new URL(path, site).href) + '</loc></url>');
	return documentXml('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls.join('') + '</urlset>');
};
