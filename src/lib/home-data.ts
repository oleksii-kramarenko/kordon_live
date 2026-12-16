// Compact data shape passed from the homepage HTML to the map script.
import type { Checkpoint, Corridor } from './schemas.ts';

export interface KppLite {
  id: string;
  slug: string;
  corridor: Checkpoint['corridor_slug'];
  country: Checkpoint['country_to'];
  title: string;
  name_ua: string;
  name_neighbor: string;
  name_neighbor_ua: string;
  lat: number;
  lon: number;
  vehicles: Checkpoint['vehicles'];
  hours: string;
  notes?: string;
  /** Vehicle categories or hours not yet checked against ДПСУ / Мінвідновлення (source.*_verified = false). */
  unverified?: true;
}

export interface CorridorLite {
  slug: Corridor['slug'];
  country: Corridor['country_to'];
  country_ua: string;
  bounds: Corridor['bounds'];
  sources: Corridor['official_sources'];
}

export interface HomeData {
  checkpoints: KppLite[];
  corridors: CorridorLite[];
}

export const toKppLite = (c: Checkpoint): KppLite => ({
  id: c.id,
  slug: c.slug,
  corridor: c.corridor_slug,
  country: c.country_to,
  title: c.title_ua,
  name_ua: c.name_ua,
  name_neighbor: c.name_neighbor,
  name_neighbor_ua: c.name_neighbor_ua,
  lat: c.lat,
  lon: c.lon,
  vehicles: c.vehicles,
  hours: c.working_hours,
  ...(c.notes_ua ? { notes: c.notes_ua } : {}),
  ...(c.source.vehicles_verified && c.source.hours_verified ? {} : { unverified: true as const }),
});

/** Shown in the checkpoint card (block 1) while vehicle categories or hours are unverified. */
export const UNVERIFIED_NOTE = 'Довідкові дані; уточнюйте перед виїздом';
export const UNVERIFIED_TITLE = 'Дозволений транспорт і графік роботи ще не звірені з ДПСУ / Мінвідновлення';

export const toCorridorLite = (c: Corridor): CorridorLite => ({
  slug: c.slug,
  country: c.country_to,
  country_ua: c.country_to_ua,
  bounds: c.bounds,
  sources: c.official_sources,
});

export type TransportFilter = 'all' | 'car' | 'truck' | 'bus';

/** Does the checkpoint serve the chosen transport type? */
export function servesTransport(v: Checkpoint['vehicles'], t: TransportFilter): boolean {
  if (t === 'car') return v.car;
  if (t === 'bus') return v.bus;
  if (t === 'truck') return v.truck_under_7_5t || v.truck_over_7_5t;
  return true;
}

export const hoursLabel = (h: string) => (h === '24/7' ? 'Цілодобово' : h);
