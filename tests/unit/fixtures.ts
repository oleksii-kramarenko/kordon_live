// Shared builders for unit tests.
import type { LiveItem } from '../../src/lib/status.ts';

export const NOW = Date.parse('2026-12-16T20:40:00Z');
export const PL = 'Straż Graniczna RP (виїзд з Польщі)';
export const RO_OUT = 'Poliția de Frontieră Română (виїзд з Румунії)';
export const RO_IN = 'Poliția de Frontieră Română (вʼїзд до Румунії)';
export const HU_IN = 'Rendőrség — Határinfó (вʼїзд до Угорщини)';

/** Minutes before NOW as ISO. */
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString().replace('.000Z', 'Z');

export function item(p: Partial<LiveItem> & Pick<LiveItem, 'slug'>): LiveItem {
  return {
    checkpoint_id: 'ua-pl-01',
    vehicle_type: 'car',
    official_vehicles_cnt: null,
    official_wait_min: 30,
    source_name: 'єЧерга',
    updated_at: ago(10),
    direction: 'exit',
    trend: 'stable',
    ...p,
  };
}
