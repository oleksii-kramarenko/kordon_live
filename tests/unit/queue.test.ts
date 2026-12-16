import { describe, expect, it } from 'vitest';
import { indexLive, type LiveRow } from '../../src/lib/live.ts';
import { basisFor, fasterAlternatives, itemsFor, rankLeast } from '../../src/lib/queue.ts';
import type { LiveItem } from '../../src/lib/status.ts';
import { NOW, PL, ago, item } from './fixtures.ts';

const opts = { now: NOW, staleAfterMin: 120 };
const rowOf = (items: LiveItem[]): LiveRow =>
  indexLive({ demo: false, generated_at: ago(0), stale_after_min: 120, items }).get(items[0].slug) ?? {};

// Shehyni-like crossing: trucks UA → EU red (єЧерга), cars EU → UA green (granica), nothing for cars UA → EU.
const shehyni = rowOf([
  item({ slug: 's', vehicle_type: 'truck', direction: 'exit', official_vehicles_cnt: 400, official_wait_min: 2000 }),
  item({ slug: 's', vehicle_type: 'car', direction: 'entry', source_name: PL, official_wait_min: 0 }),
]);

describe('direction filter', () => {
  it('itemsFor returns only the chosen direction', () => {
    expect(itemsFor(shehyni, 'car', 'exit')).toEqual([]);
    expect(itemsFor(shehyni, 'car', 'entry')).toHaveLength(1);
    expect(itemsFor(shehyni, 'car', 'all')).toHaveLength(1);
  });

  it('a combination without data is neutral: no other type or direction is borrowed', () => {
    const b = basisFor(shehyni, ['car'], 'exit', opts);
    expect(b.status).toBe('gray');
    expect(b.kind).toBe('no_data');
    expect(b.item).toBeUndefined();
  });

  it('UA → EU for all types takes only the exit truck queue', () => {
    const b = basisFor(shehyni, ['car', 'truck', 'bus'], 'exit', opts);
    expect([b.status, b.type, b.direction]).toEqual(['red', 'truck', 'exit']);
  });

  it('EU → UA cars: granica «0 h» is green «< 1 год»', () => {
    const b = basisFor(shehyni, ['car'], 'entry', opts);
    expect([b.status, b.kind, b.direction]).toEqual(['green', 'under_one_hour', 'entry']);
  });

  it('all directions: the worst usable status wins', () => {
    expect(basisFor(shehyni, ['car', 'truck'], 'all', opts).status).toBe('red');
  });
});

describe('«Найменша черга зараз» (rankLeast)', () => {
  const entries = [
    { id: 'unknown', basis: basisFor(rowOf([item({ slug: 'u', official_vehicles_cnt: 0, official_wait_min: 0 })]), ['car'], 'exit', opts) },
    { id: 'ambiguous', basis: basisFor(rowOf([item({ slug: 'x', official_vehicles_cnt: 126, official_wait_min: 0 })]), ['car'], 'exit', opts) },
    { id: 'stale', basis: basisFor(rowOf([item({ slug: 't', official_wait_min: 5, updated_at: ago(300) })]), ['car'], 'exit', opts) },
    { id: 'no_data', basis: basisFor({}, ['car'], 'exit', opts) },
    { id: 'm45', basis: basisFor(rowOf([item({ slug: 'm', official_wait_min: 45 })]), ['car'], 'exit', opts) },
    { id: 'lt1h', basis: basisFor(rowOf([item({ slug: 'p', source_name: PL, official_wait_min: 0 })]), ['car'], 'exit', opts) },
    { id: 'm200', basis: basisFor(rowOf([item({ slug: 'r', official_wait_min: 200 })]), ['car'], 'exit', opts) },
  ];

  it('excludes unknown, ambiguous zeros, stale and missing data', () => {
    expect(rankLeast(entries).map((e) => e.id)).toEqual(['m45', 'lt1h', 'm200']);
  });

  it('a confirmed zero ranks first', () => {
    const zero = { id: 'zero', basis: basisFor(rowOf([item({ slug: 'z', source_name: 'Poliția de Frontieră Română (вʼїзд до Румунії)', official_wait_min: 0 })]), ['car'], 'exit', opts) };
    expect(rankLeast([...entries, zero])[0].id).toBe('zero');
  });
});

describe('fasterAlternatives', () => {
  it('compares only the same type and direction, shorter waits, nearest first', () => {
    const cands = [
      { kpp: 'far', km: 80, row: rowOf([item({ slug: 'f', official_wait_min: 30 })]) },
      { kpp: 'near', km: 20, row: rowOf([item({ slug: 'n', official_wait_min: 40 })]) },
      { kpp: 'other-dir', km: 5, row: rowOf([item({ slug: 'o', direction: 'entry', source_name: PL, official_wait_min: 60 })]) },
      { kpp: 'slower', km: 10, row: rowOf([item({ slug: 'w', official_wait_min: 500 })]) },
      { kpp: 'ambiguous', km: 1, row: rowOf([item({ slug: 'a', official_vehicles_cnt: 10, official_wait_min: 0 })]) },
    ];
    const res = fasterAlternatives(cands, 'car', 'exit', 120, opts);
    expect(res.map((r) => r.kpp)).toEqual(['near', 'far']);
  });
});
