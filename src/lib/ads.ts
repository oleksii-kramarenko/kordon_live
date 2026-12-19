// Google AdSense placements. Config: src/data/ads.json (validated by adsConfigSchema before every build).
// While `enabled` is false (the default until AdSense approves the site) nothing is rendered: no frame,
// no «Реклама» label, no loader script. The home page has no slot on purpose: nothing may cover the map.
import raw from '../data/ads.json';
import type { AdsConfig } from './schemas.ts';

export const ADS = raw as AdsConfig;
export type AdPlacement = keyof AdsConfig['slots'];

/**
 * Reserved height of the ad box (CSS px), the same before and after the ad loads, filled or not: CLS stays 0.
 * Mobile gets a 300×250-class unit, md+ a leaderboard-class one.
 */
export const AD_BOX_HEIGHT = { mobile: 280, desktop: 120 } as const;

/** AdSense unit id for a placement, or null when ads are off or the placement has no unit yet. */
export function adUnit(placement: AdPlacement): { client: string; slot: string } | null {
  const slot = ADS.slots[placement];
  return ADS.enabled && ADS.publisher_id && slot ? { client: ADS.publisher_id, slot } : null;
}
