// Contract between the collector and the site: the file scripts/fetch_queues.py writes must pass all three validators
// with nothing lost. tests/fixtures/live_status_contract.json is checked against the Python generator in
// scripts/test_fetch_queues.py → ContractTest (regenerate with UPDATE_CONTRACT=1); here: Zod + sanitizeLiveData.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sanitizeLiveData } from '../../src/lib/live.ts';
import { liveStatusSchema } from '../../src/lib/schemas.ts';
import { inferWaitKind } from '../../src/lib/status.ts';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const contract = read('../fixtures/live_status_contract.json');
const { cases } = read('../fixtures/live_status_cases.json') as {
  cases: { name: string; valid: boolean; zod?: boolean; sanitize?: boolean; item: Record<string, unknown> }[];
};
const doc = (items: unknown[]) => ({ demo: false, generated_at: '2026-12-16T20:40:00Z', stale_after_min: 120, items });

describe('live_status.json contract (Python ↔ Zod ↔ browser)', () => {
  it('collector output passes Zod', () => {
    const r = liveStatusSchema.safeParse(contract);
    expect(r.success, JSON.stringify(r.error?.issues?.slice(0, 3))).toBe(true);
  });

  it('collector output passes sanitizeLiveData with every item and source kept', () => {
    const d = sanitizeLiveData(contract)!;
    expect(d).not.toBeNull();
    expect(d.items).toHaveLength(contract.items.length);
    expect(d.sources).toHaveLength(contract.sources.length);
    for (const [i, raw] of contract.items.entries()) {
      const it = d.items[i];
      expect(it.slug).toBe(raw.slug);
      expect(it.direction).toBe(raw.direction);
      expect(it.official_wait_min).toBe(raw.official_wait_min);
      expect(it.official_vehicles_cnt).toBe(raw.official_vehicles_cnt);
      // The collector's wait_kind is always consistent with its numbers, so the browser keeps it as is.
      expect(it.wait_kind).toBe(raw.wait_kind);
      expect(it.stale_after_min).toBe(raw.stale_after_min);
    }
  });

  it('the browser fallback classifier agrees with the collector (files without wait_kind)', () => {
    for (const raw of contract.items.filter((i: { status?: string }) => i.status !== 'no_data')) {
      expect(inferWaitKind(raw.source_name, raw.official_vehicles_cnt, raw.official_wait_min), raw.slug).toBe(raw.wait_kind);
    }
  });

  it('the committed public/data/live_status.json passes Zod and keeps every item in the browser', () => {
    const live = read('../../public/data/live_status.json');
    expect(liveStatusSchema.safeParse(live).success).toBe(true);
    expect(sanitizeLiveData(live)!.items).toHaveLength(live.items.length);
  });

  for (const c of cases) {
    it(`shared case: ${c.name}`, () => {
      expect(liveStatusSchema.safeParse(doc([c.item])).success).toBe(c.zod ?? c.valid);
      expect(sanitizeLiveData(doc([c.item]))!.items.length === 1).toBe(c.sanitize ?? c.valid);
    });
  }
});
