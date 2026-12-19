// «Звідки → Куди» with draft regions: the preview is built from data/global/ only, carries no queue value and is
// never mixed with the Ukrainian live data.
import { describe, expect, it } from 'vitest';
import catalog from '../../data/global/crossings_catalog.json' with { type: 'json' };
import registry from '../../data/global/sources_registry.json' with { type: 'json' };
import { buildGlobalPreview, pairLabel } from '../../src/lib/global-preview.ts';
import { ORIGINS, PREVIEW_ORIGINS, plannedRegions, previewRegionId } from '../../src/lib/regions.ts';
import { previewHtml } from '../../src/scripts/region-preview.ts';
import { updateCorridorAd } from '../../src/scripts/route-switcher.ts';

const preview = buildGlobalPreview(plannedRegions(), catalog as never, registry as never);

describe('draft regions in the «Звідки» switcher', () => {
  it('offers every planned region as region:<id>, live origins stay UA only', () => {
    expect(ORIGINS).toEqual([{ code: 'UA', name: 'Україна' }]);
    expect(PREVIEW_ORIGINS.map((o) => o.value).sort()).toEqual(['region:eu_external', 'region:na']);
    expect(previewRegionId('region:na')).toBe('na');
    expect(previewRegionId('UA')).toBeNull();
  });

  it('preview = the catalog crossings of the region, no queue values, live: false', () => {
    const total = preview.regions.reduce((n, r) => n + r.crossings.length, 0);
    expect(total).toBe((catalog as { crossings: unknown[] }).crossings.length);
    for (const r of preview.regions) {
      expect(r.live).toBe(false);
      for (const c of r.crossings) expect(Object.keys(c).sort()).toEqual(['id', 'name', 'pair', 'sides', 'sources', 'type']);
      for (const p of r.pairs) expect(p.crossings).toBe(r.crossings.filter((c) => c.pair === p.pair).length);
    }
    const json = JSON.stringify(preview);
    expect(json).not.toMatch(/wait_min|official_wait|vehicles_cnt|"status":"(green|yellow|red)"/);
    // No crossing of the Ukrainian registry leaks in.
    expect(preview.regions.flatMap((r) => r.crossings.map((c) => c.pair)).some((p) => p.startsWith('UA-'))).toBe(false);
  });

  it('panel: draft badge, no «0 хв» / minutes, escaped text, pair filter', () => {
    const na = preview.regions.find((r) => r.id === 'na')!;
    const html = previewHtml(na);
    expect(html).toContain('Чернетка · попередній перегляд');
    expect(html).toContain('Немає живих даних');
    expect(html).not.toMatch(/\d\s*хв|0 хв|< 1 год/);
    expect(html).not.toMatch(/#16A34A|#D97706|#DC2626|emerald|amber-1|red-1/);
    const usmx = previewHtml(na, 'US-MX');
    expect((usmx.match(/Немає живих даних/g) ?? []).length).toBe(na.crossings.filter((c) => c.pair === 'US-MX').length);
    const evil = previewHtml({ ...na, label_ua: '<img src=x onerror=alert(1)>' });
    expect(evil).not.toContain('<img');
    expect(pairLabel('US-MX')).toBe('США — Мексика');
  });

  it('a draft region keeps the native corridor ad off even when the hook is enabled', () => {
    const ad = { hidden: false, dataset: {} as Record<string, string>, removeAttribute: () => {} };
    updateCorridorAd(ad as never, { from: 'region:na', to: 'US-CA', preview: 'na' }, true);
    expect(ad.hidden).toBe(true);
    expect(ad.dataset.route).toBeUndefined();
  });
});
