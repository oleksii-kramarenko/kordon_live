import { describe, expect, it } from 'vitest';
import { joinUa, staleNote, uncoveredCountries } from '../../src/lib/freshness.ts';
import { sanitizeLiveData } from '../../src/lib/live.ts';
import { classifyWait } from '../../src/lib/status.ts';
import type { LiveData } from '../../src/lib/status.ts';
import { NOW, ago } from './fixtures.ts';

const file = (generatedMinAgo: number): LiveData => ({ demo: false, generated_at: ago(generatedMinAgo), stale_after_min: 120, items: [] });

describe('staleNote', () => {
  it('is null while the file is fresh', () => {
    expect(staleNote(file(30), NOW)).toBeNull();
    expect(staleNote(file(120), NOW)).toBeNull();
  });
  it('names the exact Kyiv time of the last collection and the age', () => {
    const n = staleNote(file(185), NOW)!;
    expect(n.ageMin).toBe(185);
    // NOW = 2026-12-16T20:40Z → 185 min earlier = 17:35Z = 19:35 in Kyiv (UTC+2 in December).
    expect(n.text).toBe('Останнє оновлення: 16.12.2026 о 19:35 (Київ) — дані застаріли понад 185 хв');
  });
});

describe('uncoveredCountries', () => {
  it('lists only countries where every checkpoint has no value at all', () => {
    const r = uncoveredCountries([
      { country: 'PL', kind: 'no_data' },
      { country: 'PL', kind: 'no_data' },
      { country: 'HU', kind: 'measured' },
      { country: 'SK', kind: 'no_data' },
      { country: 'RO', kind: 'no_data' },
      { country: 'RO', kind: 'stale' }, // a source exists there, it is just old
      { country: 'MD', kind: 'no_data' },
    ]);
    expect(r).toEqual(['PL', 'SK', 'MD']);
  });
  it('joins names the Ukrainian way', () => {
    expect(joinUa([])).toBe('');
    expect(joinUa(['Польщею'])).toBe('Польщею');
    expect(joinUa(['Польщею', 'Словаччиною', 'Молдовою'])).toBe('Польщею, Словаччиною та Молдовою');
  });
});

describe('backward compatibility: items without wait_kind', () => {
  it('are kept and classified from the numbers (never dropped, never a fake 0)', () => {
    const d = sanitizeLiveData({
      generated_at: ago(5),
      items: [
        { checkpoint_id: 'ua-pl-05', slug: 'shehyni-medyka', vehicle_type: 'car', official_vehicles_cnt: null, official_wait_min: 0, source_name: 'Straż Graniczna RP (виїзд з Польщі)', updated_at: ago(10) },
        { checkpoint_id: 'ua-hu-01', slug: 'chop-zahony', vehicle_type: 'truck', official_vehicles_cnt: 40, official_wait_min: 0, source_name: 'єЧерга', updated_at: ago(10) },
        { checkpoint_id: 'ua-hu-02', slug: 'dzvinkove-lonya', vehicle_type: 'car', official_vehicles_cnt: 3, official_wait_min: 45, source_name: 'Rendőrség — Határinfó (вʼїзд до Угорщини)', updated_at: ago(10) },
      ],
    })!;
    expect(d.items).toHaveLength(3);
    expect(d.items.every((i) => i.wait_kind === undefined)).toBe(true);
    const kinds = d.items.map((i) => classifyWait(i, { staleAfterMin: 120, now: NOW }));
    expect(kinds).toEqual(['under_one_hour', 'unknown', 'measured']);
    // Missing direction is derived from the source name.
    expect(d.items.map((i) => i.direction)).toEqual(['entry', 'exit', 'exit']);
  });
});
