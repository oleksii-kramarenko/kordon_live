// data/global/: sources_registry.json against schema-v2.ts, and the catalog ↔ registry ↔ regions.json cross-check
// (checkGlobalConsistency, also run by `npm run validate`).
import { describe, expect, it } from 'vitest';
import catalog from '../../data/global/crossings_catalog.json' with { type: 'json' };
import registry from '../../data/global/sources_registry.json' with { type: 'json' };
import regionsRaw from '../../src/data/regions.json' with { type: 'json' };
import { checkGlobalConsistency, sourcesRegistrySchema } from '../../src/lib/schema-v2.ts';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const regions = regionsRaw.regions as never;

describe('data/global consistency', () => {
  it('sources_registry.json is valid against schema-v2', () => {
    const r = sourcesRegistrySchema.safeParse(registry);
    expect(r.success, JSON.stringify(r.error?.issues.slice(0, 3))).toBe(true);
  });

  it('the committed catalog, registry and regions.json agree', () => {
    expect(checkGlobalConsistency(catalog as never, registry as never, regions)).toEqual([]);
  });

  it('the registry schema rejects an unknown metric, a working adapter without a path and a duplicate id', () => {
    const bad = clone(registry);
    bad.sources[0].metrics = ['minutes' as never];
    expect(sourcesRegistrySchema.safeParse(bad).success).toBe(false);
    const noAdapter = clone(registry);
    const ro = noAdapter.sources.find((s) => s.id === 'ro_traficonline_ext')!;
    (ro as { adapter: string | null }).adapter = null;
    expect(sourcesRegistrySchema.safeParse(noAdapter).success).toBe(false);
    const dup = clone(registry);
    dup.sources.push(clone(dup.sources[0]));
    expect(sourcesRegistrySchema.safeParse(dup).success).toBe(false);
  });

  it('catches drift: registry state, unknown source, stale stats, a live queue, a region switched off elsewhere', () => {
    const reg = clone(registry);
    reg.sources.find((s) => s.id === 'us_cbp_bwt')!.adapter_status = 'planned';
    expect(checkGlobalConsistency(catalog as never, reg as never, regions).some((m) => m.includes('adapter_status'))).toBe(true);

    const cat = clone(catalog) as typeof catalog;
    cat.crossings[0].source_ids = ['nope_source'];
    (cat.crossings[1].catalog as { live_queue: boolean }).live_queue = true;
    cat.pairs['US-MX'].crossings += 1;
    const issues = checkGlobalConsistency(cat as never, registry as never, regions);
    expect(issues.some((m) => m.includes('nope_source'))).toBe(true);
    expect(issues.some((m) => m.includes('live_queue'))).toBe(true);
    expect(issues.some((m) => m.includes('stats of US-MX'))).toBe(true);

    const r2 = clone(regionsRaw.regions) as Record<string, { pairs: string[] }>;
    r2.na.pairs = ['US-MX'];
    expect(checkGlobalConsistency(catalog as never, registry as never, r2 as never).some((m) => m.includes('pairs differ'))).toBe(true);
  });
});
