// Sprint 17.12.2026, block 3: international catalog (data/global/crossings_catalog.json) and planned regions.
import { describe, expect, it } from 'vitest';
import catalog from '../../data/global/crossings_catalog.json';
import registry from '../../data/global/sources_registry.json';
import regionsRaw from '../../src/data/regions.json';
import checkpoints from '../../src/data/checkpoints.json';
import { globalDocumentSchema } from '../../src/lib/schema-v2.ts';
import { regionsSchema } from '../../src/lib/schemas.ts';
import { ORIGINS, REGION, activeRegion, liveRegions, plannedRegions, regionForCountry, type AnyRegion } from '../../src/lib/regions.ts';
import { detectRegion, guessFromBrowser } from '../../src/lib/geoCountry.ts';

const PAIRS = ['RO-MD', 'RO-BG', 'HU-RS', 'HR-BA', 'HR-RS', 'BG-TR', 'US-MX', 'US-CA'];
type Cat = typeof catalog;

describe('crossings_catalog.json', () => {
  it('is a valid v2 document (crossings + empty observations)', () => {
    const r = globalDocumentSchema.safeParse(catalog);
    expect(r.success, JSON.stringify(r.error?.issues.slice(0, 3))).toBe(true);
    expect(catalog.observations).toEqual([]);
  });

  it('covers the priority pairs, keeps Ukraine out and the stats consistent', () => {
    expect(Object.keys(catalog.pairs).sort()).toEqual([...PAIRS].sort());
    const ids = new Set(checkpoints.map((c) => c.id));
    for (const c of catalog.crossings) {
      expect([c.country_a, c.country_b]).not.toContain('UA');
      expect(ids.has(c.id)).toBe(false);
      expect(['road', 'bridge', 'tunnel', 'ferry']).toContain(c.catalog.type);
      expect(c.catalog.live_queue).toBe(false);
    }
    const s = catalog.stats as Cat['stats'];
    expect(s.crossings).toBe(catalog.crossings.length);
    expect(Object.values(s.by_pair).reduce((a, b) => a + b, 0)).toBe(s.crossings);
    expect(Object.values(s.by_type).reduce((a, b) => a + b, 0)).toBe(s.crossings);
  });

  it('never invents coordinates: an anchor or sides only with a named real source', () => {
    for (const c of catalog.crossings as Array<Cat['crossings'][number] & { side_a?: { source: string } }>) {
      const v = c.catalog.verification;
      if (c.anchor === null && !c.side_a) expect(v.coordinates).toBe('none');
      if (c.side_a) expect(c.side_a.source).toBe('osm_odbl');
      if (c.anchor) expect((c.anchor as { precision: string }).precision).toBe('source_feed');
    }
  });

  it('every queue source of the catalog is in the sources registry', () => {
    const known = new Set(registry.sources.map((s) => s.id));
    for (const c of catalog.crossings) for (const q of c.catalog.queue_sources) expect(known.has(q.id)).toBe(true);
    expect(JSON.stringify(catalog).toLowerCase()).not.toContain('tomtom');
  });
});

describe('regions.json: live and planned regions', () => {
  it('ua stays the only live region; eu_external and na are prepared with enabled: false', () => {
    expect(regionsSchema.safeParse(regionsRaw).success).toBe(true);
    expect(liveRegions().map(([id]) => id)).toEqual(['ua']);
    expect(plannedRegions().map(([id]) => id).sort()).toEqual(['eu_external', 'na']);
    expect(REGION.country).toBe('UA');
    expect(ORIGINS).toEqual([{ code: 'UA', name: 'Україна' }]);
    for (const [, r] of plannedRegions()) for (const p of r.pairs) expect(catalog.pairs).toHaveProperty(p);
  });

  it('a planned region can never become active by accident', () => {
    expect(regionsSchema.safeParse({ ...regionsRaw, active: 'na' }).success).toBe(false);
    const broken = { active: 'na', regions: regionsRaw.regions as unknown as Record<string, AnyRegion> };
    expect(activeRegion(broken).country).toBe('UA'); // falls back to the live region, never to a planned one
    const enabledWithoutFields = { ...regionsRaw, regions: { ...regionsRaw.regions, na: { ...regionsRaw.regions.na, enabled: true } } };
    expect(regionsSchema.safeParse(enabledWithoutFields).success).toBe(false);
  });

  it('maps a visitor country to a live or planned region (never a redirect)', async () => {
    expect(regionForCountry('PL')).toEqual({ id: 'ua', enabled: true });
    expect(regionForCountry('UA')).toEqual({ id: 'ua', enabled: true });
    expect(regionForCountry('RS')).toEqual({ id: 'eu_external', enabled: false });
    expect(regionForCountry('mx')).toEqual({ id: 'na', enabled: false });
    expect(regionForCountry('JP')).toBeNull();
    expect(guessFromBrowser(['sr-RS'], undefined)).toEqual({ country: 'RS', source: 'language' });
    expect(guessFromBrowser(['en-US'], 'America/Toronto')).toEqual({ country: 'CA', source: 'timezone' });
    const g = await detectRegion(regionForCountry, { api: null, storage: { getItem: () => null }, languages: ['bg'], timeZone: 'UTC' });
    expect(g).toMatchObject({ country: 'BG', region: 'eu_external', live: false });
  });
});
