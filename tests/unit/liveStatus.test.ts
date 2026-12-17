import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cacheBucket, isNewer, liveSignature, subscribeLiveStatus } from '../../src/lib/liveStatus.ts';
import type { LiveData } from '../../src/lib/status.ts';

const data = (generated_at: string, wait = 30): LiveData => ({
  demo: false,
  generated_at,
  stale_after_min: 120,
  items: [
    {
      checkpoint_id: 'ua-pl-05',
      slug: 'shehyni-medyka',
      vehicle_type: 'car',
      official_vehicles_cnt: null,
      official_wait_min: wait,
      source_name: 'єЧерга',
      updated_at: generated_at,
      direction: 'exit',
      trend: 'stable',
    },
  ],
});

describe('isNewer', () => {
  it('only a strictly later generated_at replaces data', () => {
    expect(isNewer(data('2026-12-16T20:00:00Z'), null)).toBe(true);
    expect(isNewer(data('2026-12-16T20:30:00Z'), data('2026-12-16T20:00:00Z'))).toBe(true);
    expect(isNewer(data('2026-12-16T20:00:00Z'), data('2026-12-16T20:00:00Z'))).toBe(false);
    expect(isNewer(data('2026-12-16T19:00:00Z'), data('2026-12-16T20:00:00Z'))).toBe(false);
  });
});

describe('cacheBucket / liveSignature', () => {
  it('bucket changes every 5 minutes', () => {
    const t = Date.parse('2026-12-16T20:00:00Z');
    expect(cacheBucket(t)).toBe(cacheBucket(t + 299_999));
    expect(cacheBucket(t + 300_000)).toBe(cacheBucket(t) + 1);
  });
  it('signature changes when an item turns stale', () => {
    const d = data('2026-12-16T20:00:00Z');
    const t = Date.parse('2026-12-16T20:00:00Z');
    expect(liveSignature(d, t + 60 * 60_000)).toBe(liveSignature(d, t + 61 * 60_000));
    expect(liveSignature(d, t + 60 * 60_000)).not.toBe(liveSignature(d, t + 121 * 60_000));
  });
});

describe('subscribeLiveStatus', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refreshes every 5 minutes and never goes back in time', async () => {
    const responses = [data('2026-12-16T19:00:00Z'), data('2026-12-16T20:30:00Z', 90), data('2026-12-16T20:30:00Z', 5)];
    const load = vi.fn(async () => responses.shift()!);
    const seen: string[] = [];
    const sub = subscribeLiveStatus((d) => seen.push(`${d.generated_at}/${d.items[0].official_wait_min}`), undefined, {
      first: async () => data('2026-12-16T20:00:00Z'),
      load,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(['2026-12-16T20:00:00Z/30']);
    await vi.advanceTimersByTimeAsync(5 * 60_000); // older file: ignored
    await vi.advanceTimersByTimeAsync(5 * 60_000); // newer: applied
    await vi.advanceTimersByTimeAsync(5 * 60_000); // same generated_at: ignored
    expect(load).toHaveBeenCalledTimes(3);
    expect(seen).toEqual(['2026-12-16T20:00:00Z/30', '2026-12-16T20:30:00Z/90']);
    sub.stop();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('reports only a failed first load; later failures keep the data', async () => {
    const onError = vi.fn();
    const sub = subscribeLiveStatus(() => {}, onError, {
      first: async () => {
        throw new Error('offline');
      },
      load: async () => {
        throw new Error('still offline');
      },
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(onError).toHaveBeenCalledTimes(1);
    sub.stop();
  });
});

describe('manual refresh («Оновити дані»)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('applies only a newer file and reports the outcome', async () => {
    const responses = [data('2026-12-16T20:00:00Z'), data('2026-12-16T20:30:00Z', 90)];
    const load = vi.fn(async (manual?: boolean) => {
      expect(manual).toBe(true);
      return responses.shift()!;
    });
    const seen: string[] = [];
    const sub = subscribeLiveStatus((d) => seen.push(d.generated_at), undefined, { first: async () => data('2026-12-16T20:00:00Z'), load });
    await vi.advanceTimersByTimeAsync(0);
    expect(await sub.refresh()).toBe('unchanged');
    expect(await sub.refresh()).toBe('updated');
    expect(seen).toEqual(['2026-12-16T20:00:00Z', '2026-12-16T20:30:00Z']);
    sub.stop();
  });

  it('reports errors and overlapping calls', async () => {
    let release: (d: LiveData) => void = () => {};
    const sub = subscribeLiveStatus(() => {}, undefined, {
      first: async () => data('2026-12-16T20:00:00Z'),
      load: () => new Promise<LiveData>((r) => (release = r)),
    });
    await vi.advanceTimersByTimeAsync(0);
    const first = sub.refresh();
    expect(await sub.refresh()).toBe('busy');
    release(data('2026-12-16T21:00:00Z'));
    expect(await first).toBe('updated');
    const failing = subscribeLiveStatus(() => {}, undefined, {
      first: async () => data('2026-12-16T20:00:00Z'),
      load: async () => {
        throw new Error('offline');
      },
    });
    expect(await failing.refresh()).toBe('error');
    sub.stop();
    failing.stop();
  });
});
