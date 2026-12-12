// @ts-check
import { defineConfig } from 'astro/config';

// https://astro.build/config
export default defineConfig({
	site: process.env.BLOG_SITE_URL || 'https://blog.linjinmu.com/',
	outDir: process.env.BLOG_DIST_DIR || './dist',
	vite: {
		server: {
			proxy: {
				'/admin-api': 'http://127.0.0.1:4322',
			},
		},
	},
});
