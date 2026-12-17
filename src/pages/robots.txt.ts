// robots.txt, prerendered to dist/robots.txt at build time: the Sitemap line follows the site URL (src/lib/site.ts),
// so a domain change needs no edit here. *.vercel.app previews are kept out of the index by X-Robots-Tag (vercel.json).
import type { APIRoute } from 'astro';
import { SITE_URL } from '../lib/site.ts';

export const prerender = true;

export const GET: APIRoute = ({ site }) => {
  const sitemap = new URL('/sitemap.xml', site ?? SITE_URL).href;
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${sitemap}\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
