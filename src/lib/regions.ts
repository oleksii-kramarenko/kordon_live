// Active region of the site (src/data/regions.json). Today only «ua»: direction labels, schema.org country,
// map bounds and destinations come from here instead of being hard-coded, so another origin country can be added
// later without touching the pages. The Ukrainian site must look exactly as before (checked by the E2E tests).
import raw from '../data/regions.json' with { type: 'json' };

type LngLat = [number, number];
export interface Region {
  enabled: true;
  status: 'live';
  label_ua: string;
  pairs: string[];
  country: string;
  name_ua: string;
  name_genitive_ua: string;
  lang: string;
  address_country: string;
  contained_in_ua: string;
  destinations: string[];
  direction: Record<'exit' | 'entry', { arrow: string; text: string; chip: string }>;
  map: { overview: [LngLat, LngLat]; max_bounds: [LngLat, LngLat] };
  /** Hook for a native ad block per corridor («from → to»). Off by default: nothing renders while false. */
  native_corridor_ads: boolean;
}
// No Zod here: this module ships to the browser (status.ts, home-map.ts). The file is checked by
// regionsSchema (src/lib/schemas.ts) in `npm run validate`.
/** A region prepared in data/global/ but not live: never rendered, only its scope is known. */
export interface PlannedRegion {
  enabled: false;
  status: 'planned' | 'beta';
  label_ua: string;
  short_ua?: string;
  pairs: string[];
  countries: string[];
  catalog: string;
  queue_source_ids: string[];
  launch_criteria_ua: string;
}
export type AnyRegion = Region | PlannedRegion;

export const REGIONS = raw as unknown as { active: string; regions: Record<string, AnyRegion> };

/** Live regions only. Switching a planned region on = enabled: true + the full Region fields in regions.json. */
export function liveRegions(regions: Record<string, AnyRegion> = REGIONS.regions): [string, Region][] {
  return Object.entries(regions).filter((e): e is [string, Region] => e[1].enabled === true);
}
/** Regions prepared but not yet live (eu_external, na …). */
export function plannedRegions(regions: Record<string, AnyRegion> = REGIONS.regions): [string, PlannedRegion][] {
  return Object.entries(regions).filter((e): e is [string, PlannedRegion] => e[1].enabled === false);
}

/** The active region; falls back to the first live one if the active id is missing or not live (never a planned one). */
export function activeRegion(r: { active: string; regions: Record<string, AnyRegion> } = REGIONS): Region {
  const a = r.regions[r.active];
  if (a?.enabled === true) return a;
  const first = liveRegions(r.regions)[0];
  if (!first) throw new Error('regions.json: no live region');
  return first[1];
}

export const REGION: Region = activeRegion();
/** Origin countries the «Звідки» switcher offers: live regions only (one today: UA). */
export const ORIGINS: { code: string; name: string }[] = liveRegions().map(([, r]) => ({ code: r.country, name: r.name_ua }));

/**
 * Which region covers a country: a live region whose origin or destinations include it first, then a planned one.
 * → { id, enabled } or null. Used to tell a visitor from e.g. Serbia that their region is planned, never to redirect.
 */
export function regionForCountry(country: string, regions: Record<string, AnyRegion> = REGIONS.regions): { id: string; enabled: boolean } | null {
  const c = country.toUpperCase();
  for (const [id, r] of liveRegions(regions)) if (r.country === c || r.destinations.includes(c)) return { id, enabled: true };
  for (const [id, r] of plannedRegions(regions)) if (r.countries.includes(c)) return { id, enabled: false };
  return null;
}

/** Prefix of a preview region in the «Звідки» select («region:eu_external»): never an ISO country, never remembered. */
export const PREVIEW_PREFIX = 'region:';
/**
 * Regions the «Звідки» switcher offers as a draft preview (enabled: false): only the catalog of pairs / crossings is
 * shown, without queues, and the Ukrainian map, list and TOP-3 stay as they are.
 */
export const PREVIEW_ORIGINS: { value: string; id: string; label: string; status: PlannedRegion['status'] }[] = plannedRegions().map(([id, r]) => ({
  value: `${PREVIEW_PREFIX}${id}`,
  id,
  label: r.short_ua ?? r.label_ua,
  status: r.status,
}));
export const previewRegionId = (value: string): string | null => (value.startsWith(PREVIEW_PREFIX) ? value.slice(PREVIEW_PREFIX.length) : null);
