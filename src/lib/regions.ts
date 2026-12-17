// Active region of the site (src/data/regions.json). Today only «ua»: direction labels, schema.org country,
// map bounds and destinations come from here instead of being hard-coded, so another origin country can be added
// later without touching the pages. The Ukrainian site must look exactly as before (checked by the E2E tests).
import raw from '../data/regions.json' with { type: 'json' };

type LngLat = [number, number];
export interface Region {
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
export const REGIONS = raw as unknown as { active: string; regions: Record<string, Region> };
export const REGION: Region = REGIONS.regions[REGIONS.active];
/** Origin countries the «Звідки» switcher offers (one today: UA). */
export const ORIGINS: { code: string; name: string }[] = Object.values(REGIONS.regions).map((r) => ({ code: r.country, name: r.name_ua }));
