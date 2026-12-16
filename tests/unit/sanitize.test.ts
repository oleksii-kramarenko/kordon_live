import { describe, expect, it } from 'vitest';
import { esc } from '../../src/lib/html.ts';
import { indexLive, rebaseDemo, sanitizeLiveData } from '../../src/lib/live.ts';

const base = {
  checkpoint_id: 'ua-pl-05',
  slug: 'shehyni-medyka',
  vehicle_type: 'car',
  official_vehicles_cnt: null,
  official_wait_min: 60,
  source_name: 'Straż Graniczna RP (виїзд з Польщі)',
  updated_at: '2026-12-16T19:15:00Z',
  trend: 'stable',
};
const file = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  demo: false,
  generated_at: '2026-12-16T20:40:00Z',
  stale_after_min: 120,
  items,
  ...extra,
});

describe('sanitizeLiveData', () => {
  it('rejects unusable files', () => {
    expect(sanitizeLiveData(null)).toBeNull();
    expect(sanitizeLiveData('<script>')).toBeNull();
    expect(sanitizeLiveData({ generated_at: 'yesterday', items: [] })).toBeNull();
    expect(sanitizeLiveData({ generated_at: '2026-12-16T20:40:00Z', items: 'x' })).toBeNull();
  });

  it('drops items with markup in slug / ids, invalid numbers or enums', () => {
    const bad = [
      { ...base, slug: '<img src=x onerror=alert(1)>' },
      { ...base, checkpoint_id: 'ua-pl-05"><script>' },
      { ...base, vehicle_type: 'plane' },
      { ...base, official_wait_min: -5 },
      { ...base, official_wait_min: 1.5 },
      { ...base, official_wait_min: '60' },
      { ...base, official_vehicles_cnt: 1e9 },
      { ...base, updated_at: 'not a date' },
      { ...base, source_name: 'x' },
      { ...base, source_name: 'y'.repeat(500) },
      { ...base, direction: 'sideways' },
    ];
    const d = sanitizeLiveData(file([...bad, base]))!;
    expect(d.items).toHaveLength(1);
    expect(d.items[0].slug).toBe('shehyni-medyka');
  });

  it('keeps only known keys and fills the direction from the source name', () => {
    const d = sanitizeLiveData(file([{ ...base, evil: '<script>', lanes: [{ label: '<b>' }] }]))!;
    expect(Object.keys(d.items[0])).not.toContain('evil');
    expect(Object.keys(d.items[0])).not.toContain('lanes');
    expect(d.items[0].direction).toBe('entry');
  });

  it('keeps a consistent wait_kind, drops a contradictory one', () => {
    const ok = sanitizeLiveData(file([{ ...base, official_wait_min: 0, wait_kind: 'under_one_hour' }]))!;
    expect(ok.items[0].wait_kind).toBe('under_one_hour');
    const lie = sanitizeLiveData(file([{ ...base, official_wait_min: 300, wait_kind: 'confirmed_zero' }]))!;
    expect(lie.items[0].wait_kind).toBeUndefined();
    const weird = sanitizeLiveData(file([{ ...base, wait_kind: '<script>' }]))!;
    expect(weird.items[0].wait_kind).toBeUndefined();
  });

  it('two directions of one type are kept; a duplicate of the same direction is dropped', () => {
    const exit = { ...base, source_name: 'єЧерга', direction: 'exit' };
    const d = sanitizeLiveData(file([base, exit, { ...exit, official_wait_min: 5 }]))!;
    expect(d.items).toHaveLength(2);
    const row = indexLive(d).get('shehyni-medyka')!;
    expect(row.car?.exit?.official_wait_min).toBe(60);
    expect(row.car?.entry?.source_name).toMatch(/^Straż/);
  });

  it('clamps stale_after_min and per-item thresholds', () => {
    expect(sanitizeLiveData(file([], { stale_after_min: 99999 }))!.stale_after_min).toBe(120);
    expect(sanitizeLiveData(file([{ ...base, stale_after_min: 210 }]))!.items[0].stale_after_min).toBe(210);
    expect(sanitizeLiveData(file([{ ...base, stale_after_min: -1 }]))!.items[0].stale_after_min).toBeUndefined();
  });

  it('normalises sources and ignores malformed ones', () => {
    const d = sanitizeLiveData(
      file([], { sources: [{ id: 'granica', name: 'Straż Graniczna RP', ok: true, items: 3 }, { id: '<x>', name: 'bad' }, 'junk'] }),
    )!;
    expect(d.sources).toEqual([{ id: 'granica', name: 'Straż Graniczna RP', status: 'ok', items_count: 3, duration_ms: null, last_success_at: null }]);
  });

  it('demo data is rebased, real data is not', () => {
    const real = sanitizeLiveData(file([base]))!;
    expect(rebaseDemo(real, Date.parse('2026-12-17T00:00:00Z'))).toBe(real);
    const demo = { ...real, demo: true };
    expect(rebaseDemo(demo, Date.parse('2026-12-16T21:40:00Z')).items[0].updated_at).toBe('2026-12-16T20:15:00.000Z');
  });
});

describe('esc', () => {
  it('escapes HTML-significant characters', () => {
    expect(esc(`<a href="x" onclick='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    expect(esc(null)).toBe('');
  });
});
