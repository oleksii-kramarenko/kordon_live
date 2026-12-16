import { describe, expect, it } from 'vitest';
import {
  GRANICA_STALE_MIN,
  classifyWait,
  directionOf,
  formatWaitFor,
  inferWaitKind,
  isFresh,
  sortWait,
  staleAfterFor,
  statusOf,
  statusOfKind,
  waitKindMatches,
} from '../../src/lib/status.ts';
import { HU_IN, NOW, PL, RO_IN, RO_OUT, ago, item } from './fixtures.ts';

describe('inferWaitKind (files without wait_kind)', () => {
  it('granica.gov.pl «0 h» is under one hour, never 0 min', () => {
    expect(inferWaitKind(PL, null, 0)).toBe('under_one_hour');
    expect(inferWaitKind(PL, null, 120)).toBe('measured');
  });
  it('vehicles in the queue with 0 min is ambiguous', () => {
    expect(inferWaitKind('єЧерга', 126, 0)).toBe('unknown');
  });
  it('єЧерга 0 vehicles / 0 min is not a confirmed empty crossing', () => {
    expect(inferWaitKind('єЧерга', 0, 0)).toBe('unknown');
  });
  it('police stating 0 minutes is a confirmed zero', () => {
    expect(inferWaitKind(RO_OUT, null, 0)).toBe('confirmed_zero');
    expect(inferWaitKind(HU_IN, null, 0)).toBe('confirmed_zero');
  });
  it('missing values', () => {
    expect(inferWaitKind('єЧерга', null, null)).toBe('no_data');
    expect(inferWaitKind('єЧерга', 12, null)).toBe('unknown');
  });
});

describe('classifyWait', () => {
  const opts = { now: NOW, staleAfterMin: 120 };

  it('uses the published kind when present', () => {
    expect(classifyWait(item({ slug: 'a', official_wait_min: 0, source_name: PL, wait_kind: 'under_one_hour' }), opts)).toBe('under_one_hour');
    expect(classifyWait(item({ slug: 'a', official_wait_min: 0, official_vehicles_cnt: 40, wait_kind: 'unknown' }), opts)).toBe('unknown');
  });

  it('missing item or value → no_data', () => {
    expect(classifyWait(undefined, opts)).toBe('no_data');
    expect(classifyWait(item({ slug: 'a', official_wait_min: null }), opts)).toBe('no_data');
  });

  it('granica.gov.pl stays fresh for 210 min, other sources for 120 min', () => {
    const pl = item({ slug: 'a', source_name: PL, direction: 'entry', official_wait_min: 60, updated_at: ago(180) });
    const ech = item({ slug: 'a', source_name: 'єЧерга', official_wait_min: 60, updated_at: ago(180) });
    expect(classifyWait(pl, opts)).toBe('measured');
    expect(classifyWait(ech, opts)).toBe('stale');
    expect(classifyWait({ ...pl, updated_at: ago(211) }, opts)).toBe('stale');
    expect(staleAfterFor(pl)).toBe(GRANICA_STALE_MIN);
    expect(staleAfterFor(ech)).toBe(120);
    // An explicit per-item threshold wins.
    expect(staleAfterFor({ ...ech, stale_after_min: 300 })).toBe(300);
  });

  it('a stale item whose source reports an error is "error"', () => {
    const stale = item({ slug: 'a', updated_at: ago(500) });
    const sources = [{ id: 'echerha', name: 'єЧерга', status: 'error' as const, items_count: 0, duration_ms: 10, last_success_at: null }];
    expect(classifyWait(stale, { ...opts, sources })).toBe('error');
    expect(classifyWait(stale, opts)).toBe('stale');
  });
});

describe('status colour and display', () => {
  it('never a green for stale, unknown or missing data', () => {
    expect(statusOf(item({ slug: 'a', official_wait_min: 10, updated_at: ago(130) }), 120, NOW)).toBe('gray');
    expect(statusOf(item({ slug: 'a', official_wait_min: 0, official_vehicles_cnt: 50 }), 120, NOW)).toBe('gray');
    expect(statusOf(undefined, 120, NOW)).toBe('gray');
    expect(isFresh(item({ slug: 'a', official_wait_min: 0, official_vehicles_cnt: 0 }), 120, NOW)).toBe(false);
  });
  it('thresholds < 60 / 60–180 / > 180', () => {
    expect(statusOf(item({ slug: 'a', official_wait_min: 59 }), 120, NOW)).toBe('green');
    expect(statusOf(item({ slug: 'a', official_wait_min: 60 }), 120, NOW)).toBe('yellow');
    expect(statusOf(item({ slug: 'a', official_wait_min: 180 }), 120, NOW)).toBe('yellow');
    expect(statusOf(item({ slug: 'a', official_wait_min: 181 }), 120, NOW)).toBe('red');
  });
  it('«< 1 год» for under_one_hour; it sorts as 59 min', () => {
    const it0 = item({ slug: 'a', source_name: PL, official_wait_min: 0 });
    expect(formatWaitFor(it0, 'under_one_hour')).toBe('< 1 год');
    expect(statusOfKind(it0, 'under_one_hour')).toBe('green');
    expect(sortWait(it0, 'under_one_hour')).toBe(59);
    expect(sortWait(it0, 'unknown')).toBe(Number.POSITIVE_INFINITY);
    expect(formatWaitFor(item({ slug: 'a', official_wait_min: 45 }), 'measured')).toBe('45 хв');
  });
  it('rejects a published kind that contradicts the numbers', () => {
    expect(waitKindMatches('confirmed_zero', null, 120)).toBe(false);
    expect(waitKindMatches('under_one_hour', null, 0)).toBe(true);
    expect(waitKindMatches('measured', null, 0)).toBe(false);
  });
});

describe('directionOf', () => {
  it('єЧерга is UA → EU; neighbour exit is EU → UA; «вʼїзд до …» is UA → EU', () => {
    expect(directionOf('єЧерга')).toBe('exit');
    expect(directionOf(PL)).toBe('entry');
    expect(directionOf(RO_OUT)).toBe('entry');
    expect(directionOf(RO_IN)).toBe('exit');
    expect(directionOf(HU_IN)).toBe('exit');
  });
});
