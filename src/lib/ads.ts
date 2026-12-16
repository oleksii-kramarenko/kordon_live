// Google AdSense placements. Config: src/data/ads.json (validated by adsConfigSchema before every build).
// While `enabled` is false (the default until AdSense approves the site) nothing is rendered: no frame,
// no «Реклама» label, no loader script. The home page has no slot on purpose: nothing may cover the map.
import raw from '../data/ads.json';
import type { AdsConfig } from './schemas.ts';

export const ADS = raw as AdsConfig;
export type AdPlacement = keyof AdsConfig['slots'];

/** AdSense unit id for a placement, or null when ads are off or the placement has no unit yet. */
export function adUnit(placement: AdPlacement): { client: string; slot: string } | null {
  const slot = ADS.slots[placement];
  return ADS.enabled && ADS.publisher_id && slot ? { client: ADS.publisher_id, slot } : null;
}
