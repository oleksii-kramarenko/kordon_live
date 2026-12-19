// Static sitemap: prerendered to dist/sitemap.xml at build time (no server code at runtime).
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { CORRIDOR_SLUGS } from '../lib/schemas.ts';
import { GUIDES, GUIDES_PATH, guidePath } from '../lib/guides.ts';
import { SITE_URL } from '../lib/site.ts';

export const prerender = true;

export const GET: APIRoute = async ({ site }) => {
  const base = site ?? new URL(SITE_URL);
  const lastmod = new Date().toISOString().slice(0, 10);
  const checkpoints = (await getCollection('checkpoints')).map((e) => e.data).sort((a, b) => a.id.localeCompare(b.id));

  // changefreq describes the HTML, not the queues: statuses are loaded in the browser, so the pages themselves change
  // about daily (registry, texts); guides and legal pages rarely.
  const urls: { path: string; changefreq: string; priority: string; lastmod?: string }[] = [
    { path: '/', changefreq: 'daily', priority: '1.0' },
    ...CORRIDOR_SLUGS.map((s) => ({ path: `/${s}`, changefreq: 'daily', priority: '0.9' })),
    ...checkpoints.map((c) => ({ path: `/${c.corridor_slug}/${c.slug}`, changefreq: 'daily', priority: '0.8' })),
    // «Довідник водія»: every guide registered in src/lib/guides.ts (validate-data checks each page is registered).
    { path: GUIDES_PATH, changefreq: 'monthly', priority: '0.7', lastmod: GUIDES.map((g) => g.updated).sort().at(-1) },
    ...GUIDES.map((g) => ({ path: guidePath(g), changefreq: 'monthly', priority: '0.7', lastmod: g.updated })),
    { path: '/business', changefreq: 'monthly', priority: '0.5' },
    { path: '/advertise', changefreq: 'monthly', priority: '0.4' },
    { path: '/privacy', changefreq: 'monthly', priority: '0.2' },
    { path: '/terms', changefreq: 'monthly', priority: '0.2' },
  ];

  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls
      .map(
        (u) =>
          `  <url><loc>${new URL(u.path, base).href.replace(/\/$/, u.path === '/' ? '/' : '')}</loc><lastmod>${u.lastmod ?? lastmod}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
      )
      .join('\n') +
    '\n</urlset>\n';

  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
