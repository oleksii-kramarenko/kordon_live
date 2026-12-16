// Static sitemap: prerendered to dist/sitemap.xml at build time (no server code at runtime).
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { CORRIDOR_SLUGS } from '../lib/schemas.ts';

export const prerender = true;

export const GET: APIRoute = async ({ site }) => {
  const base = site ?? new URL('https://kordon.live');
  const lastmod = new Date().toISOString().slice(0, 10);
  const checkpoints = (await getCollection('checkpoints')).map((e) => e.data).sort((a, b) => a.id.localeCompare(b.id));

  const urls: { path: string; changefreq: string; priority: string }[] = [
    { path: '/', changefreq: 'hourly', priority: '1.0' },
    ...CORRIDOR_SLUGS.map((s) => ({ path: `/${s}`, changefreq: 'hourly', priority: '0.9' })),
    ...checkpoints.map((c) => ({ path: `/${c.corridor_slug}/${c.slug}`, changefreq: 'hourly', priority: '0.8' })),
    { path: '/advertise', changefreq: 'monthly', priority: '0.4' },
    { path: '/privacy', changefreq: 'yearly', priority: '0.2' },
    { path: '/terms', changefreq: 'yearly', priority: '0.2' },
  ];

  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls
      .map(
        (u) =>
          `  <url><loc>${new URL(u.path, base).href.replace(/\/$/, u.path === '/' ? '/' : '')}</loc><lastmod>${lastmod}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
      )
      .join('\n') +
    '\n</urlset>\n';

  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
