// Block 5: active region config, visitor-country guess (never a redirect), «Звідки → Куди» hook.
import { describe, expect, it, vi } from 'vitest';
import regionsRaw from '../../src/data/regions.json';
import { REGION, ORIGINS } from '../../src/lib/regions.ts';
import { regionsSchema } from '../../src/lib/schemas.ts';
import { DIRECTION } from '../../src/lib/status.ts';
import { FROM_KEY, detectCountry, fetchGeo, guessFromBrowser, readStored, storeChoice } from '../../src/lib/geoCountry.ts';
import { updateCorridorAd } from '../../src/scripts/route-switcher.ts';
import { GUIDES } from '../../src/lib/guides.ts';
import { DESC_MAX, DESC_MIN, TITLE_MAX } from '../../src/lib/seo.ts';

const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('regions.json', () => {
  it('is valid and keeps the Ukrainian labels exactly as before', () => {
    expect(regionsSchema.safeParse(regionsRaw).success).toBe(true);
    expect(REGION.country).toBe('UA');
    expect(DIRECTION.exit.arrow).toBe('UA → EU');
    expect(DIRECTION.entry.text).toBe('вʼїзд в Україну');
    expect(REGION.direction.exit.chip).toBe('UA → EU (виїзд)');
    expect(REGION.address_country).toBe('UA');
    expect(REGION.destinations).toEqual(['PL', 'SK', 'HU', 'RO', 'MD']);
    expect(ORIGINS).toEqual([{ code: 'UA', name: 'Україна' }]);
  });

  it('the native corridor ad hook is off by default and then renders nothing', () => {
    expect(REGION.native_corridor_ads).toBe(false);
    const el = { hidden: false, dataset: {} as Record<string, string>, removeAttribute: vi.fn() } as unknown as HTMLElement;
    updateCorridorAd(el, { from: 'UA', to: 'PL' });
    expect(el.hidden).toBe(true);
    updateCorridorAd(el, { from: 'UA', to: 'PL' }, true);
    expect(el.dataset.route).toBe('UA-PL');
  });

  it('rejects a broken region file', () => {
    expect(regionsSchema.safeParse({ ...regionsRaw, active: 'xx' }).success).toBe(false);
  });
});

describe('geoCountry', () => {
  it('a stored choice wins and is validated', () => {
    expect(readStored(mem({ [FROM_KEY]: 'PL' }))).toBe('PL');
    expect(readStored(mem({ [FROM_KEY]: '<x>' }))).toBeNull();
    const s = mem();
    storeChoice('UA', s);
    storeChoice('bad', s);
    expect(s.m.get(FROM_KEY)).toBe('UA');
    const throwing = { getItem: () => { throw new Error('blocked'); } };
    expect(readStored(throwing)).toBeNull();
  });

  it('browser hints: language region, language, then time zone', () => {
    expect(guessFromBrowser(['ro-MD', 'en'], 'Europe/Kyiv')).toEqual({ country: 'MD', source: 'language' });
    expect(guessFromBrowser(['uk'], undefined)).toEqual({ country: 'UA', source: 'language' });
    expect(guessFromBrowser(['en-US'], 'Europe/Warsaw')).toEqual({ country: 'PL', source: 'timezone' });
    expect(guessFromBrowser(['en-US'], 'America/New_York')).toBeNull();
  });

  it('no endpoint configured → no network request at all', async () => {
    const f = vi.fn();
    const g = await detectCountry({ api: null, storage: mem(), languages: ['en'], timeZone: 'Asia/Tokyo', fetchImpl: f as never });
    expect(f).not.toHaveBeenCalled();
    expect(g).toEqual({ country: 'UA', source: 'default' });
  });

  it('a configured endpoint is used, and any failure falls through quietly', async () => {
    const ok = vi.fn(async () => new Response('{"country":"HU"}', { status: 200 }));
    expect(await detectCountry({ api: '/api/geo', storage: mem(), fetchImpl: ok as never })).toEqual({ country: 'HU', source: 'api' });
    const notFound = vi.fn(async () => new Response('nope', { status: 404 }));
    expect(await fetchGeo('/api/geo', notFound as never)).toBeNull();
    const bad = vi.fn(async () => new Response('{"country":"<b>"}', { status: 200 }));
    expect(await fetchGeo('/api/geo', bad as never)).toBeNull();
    const boom = vi.fn(async () => { throw new TypeError('offline'); });
    const g = await detectCountry({ api: '/api/geo', storage: mem(), languages: ['sk'], fetchImpl: boom as never });
    expect(g).toEqual({ country: 'SK', source: 'language' });
  });
});

describe('commercial guides', () => {
  it('both guides are registered within the SEO limits', () => {
    for (const slug of ['zelena-kartka-dlya-vyizdu-za-kordon', 'e-vinyetky-platni-dorohy-eu']) {
      const g = GUIDES.find((x) => x.slug === slug)!;
      expect(g, slug).toBeDefined();
      expect(g.title.length).toBeLessThanOrEqual(TITLE_MAX);
      expect(g.description.length).toBeGreaterThanOrEqual(DESC_MIN);
      expect(g.description.length).toBeLessThanOrEqual(DESC_MAX);
    }
  });
});
