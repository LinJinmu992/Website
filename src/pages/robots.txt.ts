import type { APIRoute } from 'astro';
export const GET: APIRoute = ({ site }) => new Response(`User-agent: *\nDisallow: /admin-api/\nSitemap: ${site}sitemap.xml\n`);
