// Great-circle distance and "nearest alternative crossing" helpers (build time).
import type { Checkpoint } from './schemas.ts';

const R_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;

/** Haversine distance in km. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(h));
}

/** Up to `n` nearest other checkpoints of the same corridor, closest first. */
export function nearestInCorridor(c: Checkpoint, all: Checkpoint[], n = 3): { kpp: Checkpoint; km: number }[] {
  return all
    .filter((x) => x.corridor_slug === c.corridor_slug && x.slug !== c.slug)
    .map((kpp) => ({ kpp, km: distanceKm(c, kpp) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, n);
}

/** Radius for alternatives across a neighbouring border (e.g. Zakarpattia: HU ↔ SK ↔ RO crossings 20–60 km apart). */
export const CROSS_CORRIDOR_RADIUS_KM = 80;

export interface CrossAlt<T> {
  kpp: T;
  km: number;
}

/**
 * Up to `n` nearest checkpoints of OTHER corridors within `radiusKm` (straight line), closest first. They lead into a
 * different country, so the caller must label them and remind about documents (insurance, vignette, visas).
 */
export function nearestAcrossCorridors<T extends { slug: string; lat: number; lon: number }>(
  c: T,
  all: T[],
  corridorOf: (x: T) => string,
  radiusKm = CROSS_CORRIDOR_RADIUS_KM,
  n = 2,
): CrossAlt<T>[] {
  const own = corridorOf(c);
  return all
    .filter((x) => x.slug !== c.slug && corridorOf(x) !== own)
    .map((kpp) => ({ kpp, km: distanceKm(c, kpp) }))
    .filter((x) => x.km <= radiusKm)
    .sort((a, b) => a.km - b.km)
    .slice(0, n);
}

/** Same corridor first (as before), then neighbouring corridors within the radius: candidates for «Швидші альтернативи». */
export function alternativeCandidates<T extends { slug: string; lat: number; lon: number }>(
  c: T,
  all: T[],
  corridorOf: (x: T) => string,
  radiusKm = CROSS_CORRIDOR_RADIUS_KM,
): (CrossAlt<T> & { cross: boolean })[] {
  const own = corridorOf(c);
  return all
    .filter((x) => x.slug !== c.slug)
    .map((kpp) => ({ kpp, km: distanceKm(c, kpp), cross: corridorOf(kpp) !== own }))
    .filter((x) => !x.cross || x.km <= radiusKm);
}
