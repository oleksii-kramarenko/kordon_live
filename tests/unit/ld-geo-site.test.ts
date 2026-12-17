import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { articleLd, breadcrumbLd, faqLd, itemListLd, placeLd, websiteLd } from '../../src/lib/ld.ts';
import { distanceKm, nearestInCorridor } from '../../src/lib/geo.ts';
import { BRAND, DEFAULT_SITE_URL, SITE_URL, absUrl, resolveSiteUrl } from '../../src/lib/site.ts';
import { jsonForScript } from '../../src/lib/seo.ts';
import type { Checkpoint, Corridor } from '../../src/lib/schemas.ts';

const checkpoints: Checkpoint[] = JSON.parse(readFileSync(new URL('../../src/data/checkpoints.json', import.meta.url), 'utf8'));
const corridors: Corridor[] = JSON.parse(readFileSync(new URL('../../src/data/corridors.json', import.meta.url), 'utf8'));
const site = new URL('https://kordon.live');
const shehyni = checkpoints.find((c) => c.slug === 'shehyni-medyka')!;
const pl = corridors.find((c) => c.slug === 'ua-pl')!;

describe('site config', () => {
  it('falls back to the production origin, accepts only http(s) origins', () => {
    expect(resolveSiteUrl(undefined)).toBe(DEFAULT_SITE_URL);
    expect(resolveSiteUrl('https://preview.example.com/some/path/')).toBe('https://preview.example.com');
    expect(resolveSiteUrl('javascript:alert(1)')).toBe(DEFAULT_SITE_URL);
    expect(resolveSiteUrl('not a url')).toBe(DEFAULT_SITE_URL);
    expect(SITE_URL).toMatch(/^https?:\/\/[^/]+$/);
    expect(BRAND).toBe('Kordon Live');
    expect(absUrl('/ua-pl', site)).toBe('https://kordon.live/ua-pl');
  });
});

describe('JSON-LD', () => {
  it('WebSite', () => {
    const w = websiteLd(site);
    expect(w['@type']).toBe('WebSite');
    expect(w.url).toBe('https://kordon.live/');
    expect(w.name).toBe(BRAND);
    expect(w.inLanguage).toBe('uk');
  });
  it('BreadcrumbList: positions from 1, absolute URLs', () => {
    const b = breadcrumbLd(site, [
      { name: 'Головна', href: '/' },
      { name: pl.name_ua, href: '/ua-pl' },
      { name: shehyni.title_ua, href: '/ua-pl/shehyni-medyka' },
    ]);
    expect(b.itemListElement.map((i) => [i.position, i.item])).toEqual([
      [1, 'https://kordon.live/'],
      [2, 'https://kordon.live/ua-pl'],
      [3, 'https://kordon.live/ua-pl/shehyni-medyka'],
    ]);
  });
  it('Place with coordinates and opening hours', () => {
    const p = placeLd(site, shehyni, pl);
    expect(p['@type']).toBe('Place');
    expect(p.url).toBe('https://kordon.live/ua-pl/shehyni-medyka');
    expect(p.geo).toEqual({ '@type': 'GeoCoordinates', latitude: shehyni.lat, longitude: shehyni.lon });
    expect(p.openingHoursSpecification.dayOfWeek).toHaveLength(7);
    expect(p.openingHoursSpecification.opens).toMatch(/^\d{2}:\d{2}$/);
  });
  it('FAQPage mirrors the checkpoint FAQ', () => {
    const f = faqLd(shehyni.faq);
    expect(f.mainEntity).toHaveLength(shehyni.faq.length);
    expect(f.mainEntity[0].acceptedAnswer.text).toBe(shehyni.faq[0].a);
  });
  it('ItemList of a corridor and Article of a guide', () => {
    const list = checkpoints.filter((c) => c.corridor_slug === 'ua-pl');
    const il = itemListLd(site, pl, list);
    expect(il.numberOfItems).toBe(9);
    const a = articleLd(site, { path: '/guides/x', headline: 'h'.repeat(130), description: 'd', published: '2026-12-01', updated: '2026-12-16' });
    expect(a.headline.length).toBeLessThanOrEqual(110);
    expect(a.dateModified).toBe('2026-12-16T09:00:00+02:00');
    expect(a.publisher.name).toBe(BRAND);
  });
  it('is safe inside <script>', () => {
    expect(jsonForScript({ q: '</script><script>alert(1)</script>' })).not.toContain('</script>');
  });
});

describe('geo', () => {
  it('haversine distance', () => {
    expect(distanceKm({ lat: 50, lon: 24 }, { lat: 50, lon: 24 })).toBe(0);
    // One degree of latitude ≈ 111.2 km.
    expect(distanceKm({ lat: 49, lon: 23 }, { lat: 50, lon: 23 })).toBeCloseTo(111.19, 1);
  });
  it('nearest checkpoints stay in the same corridor, closest first, never itself', () => {
    const n = nearestInCorridor(shehyni, checkpoints, 3);
    expect(n).toHaveLength(3);
    expect(n.every((x) => x.kpp.corridor_slug === 'ua-pl' && x.kpp.slug !== shehyni.slug)).toBe(true);
    expect(n.map((x) => x.km)).toEqual([...n.map((x) => x.km)].sort((a, b) => a - b));
  });
});
