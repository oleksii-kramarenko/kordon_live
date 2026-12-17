// Duty Free zones near checkpoints from OpenStreetMap (public/data/osm_amenities.json, written only by
// scripts/discover_osm_data.py from real OSM geometry; ODbL). Kept out of the page HTML: the browser loads the file
// after render. Every field is validated; names / operators / hours are plain text, inserted via esc() or textContent.

export type AmenitySide = 'ua' | 'neighbor' | 'neutral_zone' | 'unknown';

export interface PolygonGeometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: number[][][] | number[][][][];
}

export interface AmenityLite {
  id: string;
  slug: string;
  name?: string;
  operator?: string;
  hours?: string;
  side: AmenitySide;
  lat: number;
  lon: number;
  osm_id: string;
  /** Metres to the checkpoint or its nearest post (from the discovery script). */
  distance_m?: number;
  /** The side was taken from a post nearby, not from the element's own country data. */
  side_by_post?: boolean;
  /** Real outline of the zone (closed OSM way / multipolygon relation); absent for a shop mapped as a point. */
  geometry?: PolygonGeometry;
}

export const AMENITIES_RAW_URL: string =
  import.meta.env.PUBLIC_AMENITIES_URL ||
  'https://raw.githubusercontent.com/oleksii-kramarenko/kordon_live/main/public/data/osm_amenities.json';
export const AMENITIES_LOCAL_URL = '/data/osm_amenities.json';
export const OSM_NOTE = 'Дані OpenStreetMap — уточнюйте на місці';
export const OSM_ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';

export const SIDE_LABEL: Record<AmenitySide, string> = {
  ua: 'бік України',
  neighbor: 'бік сусідньої країни',
  neutral_zone: 'нейтральна зона',
  unknown: 'бік не визначено',
};

const SIDES: readonly AmenitySide[] = ['ua', 'neighbor', 'neutral_zone', 'unknown'];
const text = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string' || v.length > max * 2) return undefined;
  const t = v.replace(/[<>\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length >= 1 ? t.slice(0, max) : undefined;
};
const isLon = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;
const isLat = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
const ring = (r: unknown): r is number[][] =>
  Array.isArray(r) && r.length >= 4 && r.length <= 5000 && r.every((p) => Array.isArray(p) && p.length === 2 && isLon(p[0]) && isLat(p[1]));

export function sanitizeGeometry(g: unknown): PolygonGeometry | undefined {
  if (!g || typeof g !== 'object') return undefined;
  const r = g as Record<string, unknown>;
  if (r.type === 'Polygon' && Array.isArray(r.coordinates) && r.coordinates.length >= 1 && r.coordinates.length <= 50 && r.coordinates.every(ring)) {
    return { type: 'Polygon', coordinates: r.coordinates as number[][][] };
  }
  if (
    r.type === 'MultiPolygon' &&
    Array.isArray(r.coordinates) &&
    r.coordinates.length >= 1 &&
    r.coordinates.length <= 50 &&
    r.coordinates.every((poly) => Array.isArray(poly) && poly.length >= 1 && poly.every(ring))
  ) {
    return { type: 'MultiPolygon', coordinates: r.coordinates as number[][][][] };
  }
  return undefined;
}

/** Validated list (unknown keys dropped, bad entries skipped, duplicates by osm_id removed). */
export function sanitizeAmenities(x: unknown): AmenityLite[] {
  if (!x || typeof x !== 'object' || !Array.isArray((x as Record<string, unknown>).items)) return [];
  const seen = new Set<string>();
  const out: AmenityLite[] = [];
  for (const raw of ((x as Record<string, unknown>).items as unknown[]).slice(0, 2000)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const osm = typeof r.osm_id === 'string' && /^(node|way|relation)\/\d{1,15}$/.test(r.osm_id) ? r.osm_id : undefined;
    const slug = typeof r.checkpoint_slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r.checkpoint_slug) ? r.checkpoint_slug : undefined;
    const id = typeof r.id === 'string' && /^[a-z0-9_/-]{3,60}$/.test(r.id) ? r.id : undefined;
    if (!osm || !slug || !id || !isLat(r.lat) || !isLon(r.lon) || seen.has(osm) || r.source !== 'osm_odbl') continue;
    seen.add(osm);
    const a: AmenityLite = { id, slug, side: SIDES.includes(r.side as AmenitySide) ? (r.side as AmenitySide) : 'unknown', lat: r.lat, lon: r.lon, osm_id: osm };
    const name = text(r.name, 80);
    const op = text(r.operator, 80);
    const hours = text(r.hours, 80);
    if (name) a.name = name;
    if (op) a.operator = op;
    if (hours) a.hours = hours;
    if (typeof r.distance_m === 'number' && Number.isInteger(r.distance_m) && r.distance_m >= 0 && r.distance_m <= 10000) a.distance_m = r.distance_m;
    if (typeof r.side_evidence === 'string' && r.side_evidence.startsWith('nearest post')) a.side_by_post = true;
    const geom = sanitizeGeometry(r.geometry);
    if (geom) a.geometry = geom;
    out.push(a);
  }
  return out;
}

let pending: Promise<AmenityLite[]> | null = null;

/** GitHub Raw first (the OSM workflow commits with «[skip ci]»), the copy of the last deploy as fallback. Never throws. */
export function loadAmenities(): Promise<AmenityLite[]> {
  pending ??= (async () => {
    for (const url of [`${AMENITIES_RAW_URL}?v=${Math.floor(Date.now() / 3600_000)}`, AMENITIES_LOCAL_URL]) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      try {
        const r = await fetch(url, { signal: ctrl.signal });
        if (r.ok) return sanitizeAmenities(await r.json());
      } catch {
        /* next copy */
      } finally {
        clearTimeout(timer);
      }
    }
    return [];
  })();
  return pending;
}

export const amenitiesFor = (list: AmenityLite[], slug: string) => list.filter((a) => a.slug === slug);

/** «бік сусідньої країни (за найближчим постом)» — the side, and how sure it is. */
export const sideText = (a: Pick<AmenityLite, 'side' | 'side_by_post'>): string =>
  `${SIDE_LABEL[a.side] ?? SIDE_LABEL.unknown}${a.side_by_post && a.side !== 'unknown' ? ' (за найближчим постом)' : ''}`;

/** «≈ 350 м від КПП» / «≈ 1,2 км від КПП» */
export const distanceText = (m: number | undefined): string | undefined =>
  m === undefined ? undefined : m < 1000 ? `≈ ${Math.max(10, Math.round(m / 10) * 10)} м від КПП` : `≈ ${(m / 1000).toFixed(1).replace('.', ',')} км від КПП`;
