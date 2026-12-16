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
