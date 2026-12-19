// Shared MapLibre pieces of the 3-level map (home map and the lazy previews on corridor / checkpoint pages):
//  • runtime images drawn on a canvas (addImage): the status «pill» background and the «DF» icon — no external PNG,
//    nothing inline in the HTML, so the CSP stays strict;
//  • exact posts of both sides (side_a / side_b) as two badge pins with the country code (UA / PL / …), a ring in the
//    crossing's status colour, the post name under it, joined by a cased dashed connector with the queue on it
//    (zoom ≥ 13.5); a Duty Free icon right next to a post steps off its badge (dfNudge);
//  • one real point only: a two-part «UA | PL» badge at the point with the pill (both names + queue) above it;
//  • Duty Free zones from OpenStreetMap: icon from zoom 9.5, real outlines (fill + white casing + line) from zoom 11,
//    stacked above the whole basemap and below every checkpoint symbol (DF_BEFORE);
//  • popups built from DOM nodes with textContent (no HTML from data).
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import { OSM_NOTE, SIDE_LABEL, distanceText, sideText, type AmenityLite } from '../lib/amenities.ts';
import type { KppLite, SideLite } from '../lib/home-data.ts';
import { STATUS, type StatusKey } from '../lib/status.ts';

/** Zoom levels of the three render levels. */
// sides: the two exact posts are typically 200–1500 m apart; below zoom 13.5 their pins would sit on top of each other,
// so until then the crossing keeps its pill.
export const ZOOM = { pills: 8.5, crossing: 11, sides: 13.5, dfIcon: 9.5, dfOutline: 11 } as const;
/** Indigo / violet palette for Duty Free: distinct from the green / amber / red / grey queue statuses. */
export const DF_COLOR = { fill: '#7C3AED', line: '#5B21B6', icon: '#4338CA' } as const;

const PILL = { w: 64, h: 30, r: 15, dotX: 15, dotR: 5.5 } as const;

/** White rounded «pill» with a soft shadow and a status dot on the left; stretchable in the middle (icon-text-fit). */
function pillImage(color: string, ratio: number): { width: number; height: number; data: Uint8ClampedArray } | null {
  const pad = 4; // room for the shadow
  const W = (PILL.w + pad * 2) * ratio;
  const H = (PILL.h + pad * 2) * ratio;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.roundRect(pad, pad, PILL.w, PILL.h, PILL.r);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(pad + PILL.dotX, pad + PILL.h / 2, PILL.dotR, 0, Math.PI * 2);
  ctx.fill();
  return { width: W, height: H, data: ctx.getImageData(0, 0, W, H).data };
}

/** Square «DF» badge in indigo with white letters. */
function dfImage(ratio: number): { width: number; height: number; data: Uint8ClampedArray } | null {
  const S = 22 * ratio;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = DF_COLOR.icon;
  ctx.beginPath();
  ctx.roundRect(1, 1, 20, 20, 5);
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 10px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('DF', 11, 11.5);
  return { width: S, height: S, data: ctx.getImageData(0, 0, S, S).data };
}

/** Side colours: Ukrainian post brand navy, the neighbour's post accent sky-700 (both AA with white text). */
export const SIDE_COLOR = { a: '#0F2942', b: '#0369A1' } as const;
/** Country codes that get badge images (UA corridors + the international pairs prepared in data/global). */
export const BADGE_CODES = ['UA', 'PL', 'SK', 'HU', 'RO', 'MD'] as const;

type Img = { width: number; height: number; data: Uint8ClampedArray };

/** Round badge with a two-letter country code: the pin of one exact side post. */
function badgeImage(code: string, color: string, ratio: number): Img | null {
  const S = 30 * ratio;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.shadowColor = 'rgba(15, 23, 42, 0.3)';
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(15, 15, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(code, 15, 15.5);
  return { width: S, height: S, data: ctx.getImageData(0, 0, S, S).data };
}

/** Two-part «UA | PL» badge: one real point of a crossing whose posts are not separated yet. */
function dualImage(code: string, ratio: number): Img | null {
  const W = 50 * ratio;
  const H = 24 * ratio;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.shadowColor = 'rgba(15, 23, 42, 0.3)';
  ctx.shadowBlur = 3;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = SIDE_COLOR.b;
  ctx.beginPath();
  ctx.roundRect(2, 2, 46, 20, 10);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(2, 2, 46, 20, 10);
  ctx.clip();
  ctx.fillStyle = SIDE_COLOR.a;
  ctx.fillRect(2, 2, 23, 20);
  ctx.restore();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(2, 2, 46, 20, 10);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(25, 4);
  ctx.lineTo(25, 20);
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('UA', 14, 12.5);
  ctx.fillText(code, 36.5, 12.5);
  return { width: W, height: H, data: ctx.getImageData(0, 0, W, H).data };
}

/**
 * Registers once per map: `pill-green|yellow|red|gray|brand|neutral`, `df-icon`, `badge-a-UA`, `badge-b-PL` …
 * (side pins) and `dual-PL` … (one-point two-sided marker).
 */
export function addRuntimeImages(map: MLMap): void {
  const ratio = Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)));
  const pad = 4;
  // «neutral»: a pin whose queue is shown elsewhere (the map previews have no live data): navy dot, never grey —
  // grey means «no fresh data» and would mislead.
  const colors: Record<string, string> = {
    ...Object.fromEntries((Object.keys(STATUS) as StatusKey[]).map((k) => [k, STATUS[k].color])),
    brand: '#0369A1',
    neutral: '#0F2942',
  };
  for (const [key, color] of Object.entries(colors)) {
    const id = `pill-${key}`;
    if (map.hasImage(id)) continue;
    const img = pillImage(color, ratio);
    if (!img) continue;
    map.addImage(id, img, {
      pixelRatio: ratio,
      // Only the straight middle part stretches; the rounded ends and the dot keep their shape.
      stretchX: [[(pad + 26) * ratio, (pad + PILL.w - 16) * ratio]],
      // Two bands above and below the dot (it spans 9.5–20.5 px), so a two-line pill keeps a round dot.
      stretchY: [
        [(pad + 5) * ratio, (pad + 8) * ratio],
        [(pad + 22) * ratio, (pad + 25) * ratio],
      ],
      content: [(pad + 26) * ratio, (pad + 4) * ratio, (pad + PILL.w - 10) * ratio, (pad + PILL.h - 4) * ratio],
    });
  }
  if (!map.hasImage('df-icon')) {
    const img = dfImage(ratio);
    if (img) map.addImage('df-icon', img, { pixelRatio: ratio });
  }
  for (const code of BADGE_CODES) {
    for (const which of ['a', 'b'] as const) {
      const id = `badge-${which}-${code}`;
      if (map.hasImage(id)) continue;
      const img = badgeImage(code, SIDE_COLOR[which], ratio);
      if (img) map.addImage(id, img, { pixelRatio: ratio });
    }
    if (code !== 'UA' && !map.hasImage(`dual-${code}`)) {
      const img = dualImage(code, ratio);
      if (img) map.addImage(`dual-${code}`, img, { pixelRatio: ratio });
    }
  }
}

const statusColorExpr = [
  'match',
  ['get', 'status'],
  'green', STATUS.green.color,
  'yellow', STATUS.yellow.color,
  'red', STATUS.red.color,
  'gray', STATUS.gray.color,
  '#0F2942',
] as unknown as string;

/**
 * One-point crossings at the crossing zoom (≥ 11): the «UA | PL» badge exactly at the real coordinate. The pill with
 * both names and the queue sits above it (see pillAboveLayout). Features need `country` and `sided` = 0.
 */
export function addDualLayer(map: MLMap, source: string, id: string, extraFilter: unknown[] = []): void {
  map.addLayer({
    id,
    type: 'symbol',
    source,
    minzoom: ZOOM.crossing,
    filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'sided'], 0], ...extraFilter] as never,
    layout: {
      'icon-image': ['concat', 'dual-', ['get', 'country']],
      'icon-size': ['interpolate', ['linear'], ['zoom'], ZOOM.crossing, 1.1, 15, 1.35],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  });
}

/** Pill layout shifted above the anchor point, so the «UA | PL» badge under it stays visible. */
export const PILL_ABOVE = { 'text-anchor': 'bottom', 'text-offset': [0, -1.5] } as const;

// ---------- texts ----------
/** «Косино — Barabás» */
export const twoSided = (k: Pick<KppLite, 'name_ua' | 'name_neighbor'>) => `${k.name_ua} — ${k.name_neighbor}`;
/** «UA: Косино ↔ HU: Barabás» for the crossing zoom when only one real coordinate is known. */
export const bothSidesLabel = (k: Pick<KppLite, 'name_ua' | 'name_neighbor' | 'country'>) => `UA: ${k.name_ua} ↔ ${k.country}: ${k.name_neighbor}`;

// ---------- exact posts of both sides ----------
type Feature = { type: 'Feature'; geometry: { type: string; coordinates: unknown }; properties: Record<string, string | number> };
type FC = { type: 'FeatureCollection'; features: Feature[] };

/**
 * Two pins (+ connector) per crossing with exact posts. `statusOf` gives the crossing's queue status for the ring
 * around each badge ('neutral' when the page has no live data); the colour is never the only signal — the pill and
 * the card say the status in words.
 */
export function sidesGeoJSON(
  list: Pick<KppLite, 'slug' | 'country' | 'sides'>[],
  statusOf: (slug: string) => string = () => 'neutral',
  /** Queue text («4 год 30 хв», «немає свіжих даних») for a small pill on the connector; '' / absent → no pill. */
  subOf?: (slug: string) => string,
): FC {
  const features: Feature[] = [];
  for (const k of list) {
    const s = k.sides;
    if (!s) continue;
    const status = statusOf(k.slug);
    // Each label goes to the far side of its pin (away from the other post), so the two never cross.
    const dy = s.a.lat - s.b.lat;
    const dx = (s.a.lon - s.b.lon) * Math.cos((s.a.lat * Math.PI) / 180);
    const away = (sign: 1 | -1) =>
      Math.abs(dy) >= Math.abs(dx) ? (dy * sign > 0 ? 'bottom' : 'top') : dx * sign > 0 ? 'left' : 'right';
    const pin = (side: SideLite, which: 'a' | 'b', code: string): Feature => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [side.lon, side.lat] },
      properties: {
        slug: k.slug,
        which,
        code,
        icon: `badge-${which}-${(BADGE_CODES as readonly string[]).includes(code) ? code : which === 'a' ? 'UA' : 'PL'}`,
        status,
        label_anchor: away(which === 'a' ? 1 : -1),
        label: side.name,
        name: side.name,
        local: side.local ?? '',
        lat: side.lat,
        lon: side.lon,
      },
    });
    features.push(pin(s.a, 'a', 'UA'), pin(s.b, 'b', k.country));
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[s.a.lon, s.a.lat], [s.b.lon, s.b.lat]] },
      properties: { slug: k.slug, which: 'line', status },
    });
    // At the posts zoom the crossing's pill is gone: the queue text moves onto the connector, so the ring colour is
    // never the only signal. Dropped by the collision placement when the posts are too close on screen.
    const sub = subOf?.(k.slug);
    if (sub) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [(s.a.lon + s.b.lon) / 2, (s.a.lat + s.b.lat) / 2] },
        properties: { slug: k.slug, which: 'mid', status, sub },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

export function setSidesData(map: MLMap, data: FC): void {
  (map.getSource('sides') as GeoJSONSource | undefined)?.setData(data as never);
}

export const SIDE_LAYERS = ['side-pin'] as const;

export function addSidesLayers(map: MLMap, data: FC, beforeId?: string): void {
  map.addSource('sides', { type: 'geojson', data: data as never });
  const line = ['==', ['geometry-type'], 'LineString'];
  const point = ['all', ['==', ['geometry-type'], 'Point'], ['!=', ['get', 'which'], 'mid']];
  // White casing under the connector, so it reads on any basemap colour (fields, forest, roads).
  map.addLayer(
    {
      id: 'side-line-casing',
      type: 'line',
      source: 'sides',
      minzoom: ZOOM.sides,
      filter: line as never,
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': '#FFFFFF', 'line-width': 5, 'line-opacity': 0.9 },
    },
    beforeId,
  );
  map.addLayer(
    {
      id: 'side-line',
      type: 'line',
      source: 'sides',
      minzoom: ZOOM.sides,
      filter: line as never,
      paint: { 'line-color': '#0F2942', 'line-width': 2.5, 'line-dasharray': [1.5, 1.5] },
    },
    beforeId,
  );
  // Status ring (crossing's queue colour) behind the badge; also the 44 px-friendly hit target of the pin.
  map.addLayer(
    {
      id: 'side-pin',
      type: 'circle',
      source: 'sides',
      minzoom: ZOOM.sides,
      filter: point as never,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], ZOOM.sides, 15, 16, 18],
        'circle-color': '#FFFFFF',
        'circle-stroke-width': 3.5,
        'circle-stroke-color': statusColorExpr,
      },
    },
    beforeId,
  );
  // Queue pill on the connector (home map only). Added below the badges and labels, so it is placed after them and
  // gives way to both instead of pushing a post name out.
  map.addLayer({
    id: 'side-mid',
    type: 'symbol',
    source: 'sides',
    minzoom: ZOOM.sides,
    filter: ['==', ['get', 'which'], 'mid'] as never,
    layout: {
      'icon-image': ['concat', 'pill-', ['get', 'status']],
      'icon-text-fit': 'both',
      'text-field': ['get', 'sub'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
      'text-max-width': 14,
    },
    paint: { 'text-color': '#0F172A' },
  });
  map.addLayer({
    id: 'side-badge',
    type: 'symbol',
    source: 'sides',
    minzoom: ZOOM.sides,
    filter: point as never,
    // Always drawn (allow-overlap), but registered for collisions, so no label is placed over a badge.
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], ZOOM.sides, 0.95, 16, 1.15],
      'icon-allow-overlap': true,
      'icon-ignore-placement': false,
    },
  });
  map.addLayer({
    id: 'side-label',
    type: 'symbol',
    source: 'sides',
    minzoom: ZOOM.sides,
    filter: point as never,
    layout: {
      'text-field': ['format', ['get', 'code'], { 'text-color': '#0369A1' }, ' · ', {}, ['get', 'label'], {}],
      'text-font': ['Noto Sans Bold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], ZOOM.sides, 12, 16, 14],
      // On the far side of the pin (away from the other post); dropped rather than drawn over another symbol.
      'text-anchor': ['get', 'label_anchor'],
      'text-radial-offset': 1.6,
      'text-optional': true,
      'text-max-width': 14,
    },
    paint: { 'text-color': '#0F172A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 },
  });
}

// ---------- Duty Free ----------
/** A Duty Free point closer than this to a side post is nudged off the post's badge at the posts zoom. */
export const DF_NUDGE_RADIUS_M = 250;
/** Nudge of the DF icon, px (at icon-size 1), per compass direction from the nearest post. */
const NUDGE_PX = 20;
const DIRS8 = ['e', 'ne', 'n', 'nw', 'w', 'sw', 's', 'se'] as const;
export type NudgeDir = (typeof DIRS8)[number] | '';
const NUDGE_VEC: Record<(typeof DIRS8)[number], [number, number]> = Object.fromEntries(
  DIRS8.map((d, i) => {
    const a = (i * Math.PI) / 4;
    return [d, [Math.round(Math.cos(a) * NUDGE_PX), Math.round(-Math.sin(a) * NUDGE_PX)]];
  }),
) as never;

/**
 * Compass direction (from the nearest side post to the zone) in which the DF icon moves at the posts zoom, so it does
 * not sit under the post's badge; '' when no post is within DF_NUDGE_RADIUS_M (the icon stays exactly on the zone).
 */
export function dfNudge(a: Pick<AmenityLite, 'lat' | 'lon'>, sides: KppLite['sides'] | undefined): NudgeDir {
  if (!sides) return '';
  const k = Math.cos((a.lat * Math.PI) / 180);
  let best: { d: number; dx: number; dy: number } | null = null;
  for (const p of [sides.a, sides.b]) {
    const dx = (a.lon - p.lon) * k * 111_320;
    const dy = (a.lat - p.lat) * 110_574;
    const d = Math.hypot(dx, dy);
    if (!best || d < best.d) best = { d, dx, dy };
  }
  if (!best || best.d > DF_NUDGE_RADIUS_M) return '';
  if (best.d < 1) return 'ne';
  const i = Math.round(Math.atan2(best.dy, best.dx) / (Math.PI / 4));
  return DIRS8[((i % 8) + 8) % 8];
}

const nudgeMatch = (scale: (v: [number, number]) => [number, number]) =>
  ['match', ['get', 'nudge'], ...DIRS8.flatMap((d) => [d, ['literal', scale(NUDGE_VEC[d])]]), ['literal', scale([0, 0])]];
/** icon-offset / text-offset by zoom: none before the posts zoom, nudged while badge and zone overlap, none at 16.5. */
const nudgeByZoom = (scale: (v: [number, number]) => [number, number]) => [
  'interpolate', ['linear'], ['zoom'],
  ZOOM.sides - 0.01, ['literal', scale([0, 0])],
  ZOOM.sides, nudgeMatch(scale),
  15.5, nudgeMatch(scale),
  16.5, ['literal', scale([0, 0])],
];

export function dutyFreeGeoJSON(list: AmenityLite[], sidesOf?: (slug: string) => KppLite['sides'] | undefined): FC {
  const features: Feature[] = [];
  for (const a of list) {
    const props = {
      id: a.id,
      slug: a.slug,
      name: a.name ?? 'Duty Free',
      side: a.side,
      side_text: sideText(a),
      dist: distanceText(a.distance_m) ?? '',
      hours: a.hours ?? '',
      operator: a.operator ?? '',
      osm: a.osm_id,
      lat: a.lat,
      lon: a.lon,
      nudge: dfNudge(a, sidesOf?.(a.slug)),
    };
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] }, properties: { ...props, kind: 'point' } });
    if (a.geometry) features.push({ type: 'Feature', geometry: a.geometry, properties: { ...props, kind: 'area' } });
  }
  return { type: 'FeatureCollection', features };
}

export const DF_LAYERS = ['df-fill', 'df-outline-casing', 'df-outline', 'df-icon', 'df-label'] as const;
/** «Duty Free» text next to the icon from this zoom (closer than the crossing zoom, where pills already sit). */
export const DF_LABEL_ZOOM = 12.5;

/**
 * Where the Duty Free layers go in the layer stack: right below the lowest checkpoint symbol that exists (the pill on
 * the home map, the «UA | PL» badge in the page preview), i.e.
 * - above every basemap layer — roads, the state border, POIs and minor street / village labels — and above the
 *   overview markers; the fill is translucent and the outline has a white casing, so the border line and the roads
 *   underneath stay readable;
 * - below the checkpoint pills, badges and side-post pins, so a zone never tints or covers a checkpoint. Symbols of
 *   higher layers are placed first: the pills keep their place and a DF icon that would cover one is left out at that
 *   zoom (the pill itself says «· DF»). Basemap labels are placed after the DF icon / name, so DF wins against them.
 */
export const DF_BEFORE = ['kpp-pill', 'pts-dual', 'pts-pill-current', 'side-line-casing', 'side-pin', 'side-mid'] as const;
export const firstLayer = (map: Pick<MLMap, 'getLayer'>, ids: readonly string[]): string | undefined => ids.find((id) => !!map.getLayer(id));

export function addDutyFreeLayers(map: MLMap, data: FC, visible = true): void {
  if (map.getSource('df')) {
    (map.getSource('df') as GeoJSONSource).setData(data as never);
    return;
  }
  map.addSource('df', { type: 'geojson', data: data as never });
  const visibility = visible ? 'visible' : 'none';
  const before = firstLayer(map, DF_BEFORE);
  const area = ['==', ['get', 'kind'], 'area'];
  map.addLayer({
    id: 'df-fill',
    type: 'fill',
    source: 'df',
    minzoom: ZOOM.dfOutline,
    filter: area as never,
    layout: { visibility },
    paint: { 'fill-color': DF_COLOR.fill, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], ZOOM.dfOutline, 0.22, 15, 0.3] as never },
  }, before);
  // White casing under the outline: the zone edge stays readable over roads, fields and the border line.
  map.addLayer({
    id: 'df-outline-casing',
    type: 'line',
    source: 'df',
    minzoom: ZOOM.dfOutline,
    filter: area as never,
    layout: { visibility, 'line-join': 'round' },
    paint: { 'line-color': '#FFFFFF', 'line-opacity': 0.85, 'line-width': ['interpolate', ['linear'], ['zoom'], ZOOM.dfOutline, 3, 16, 5] as never },
  }, before);
  map.addLayer({
    id: 'df-outline',
    type: 'line',
    source: 'df',
    minzoom: ZOOM.dfOutline,
    filter: area as never,
    layout: { visibility, 'line-join': 'round' },
    paint: { 'line-color': DF_COLOR.line, 'line-width': ['interpolate', ['linear'], ['zoom'], ZOOM.dfOutline, 1.6, 16, 2.6] as never },
  }, before);
  map.addLayer({
    id: 'df-icon',
    type: 'symbol',
    source: 'df',
    minzoom: ZOOM.dfIcon,
    maxzoom: DF_LABEL_ZOOM,
    filter: ['==', ['get', 'kind'], 'point'],
    // Never hides a checkpoint pill or label (ignored by the collision placement) and never covers one either.
    layout: { visibility, 'icon-image': 'df-icon', 'icon-allow-overlap': false, 'icon-ignore-placement': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], ZOOM.dfIcon, 0.9, 12, 1.05] as never },
  }, before);
  // Street zoom: the icon always (at its real position, even right next to a post badge) + the zone name, which is
  // optional and placed below the pills, so it never pushes a checkpoint name out.
  map.addLayer({
    id: 'df-label',
    type: 'symbol',
    source: 'df',
    minzoom: DF_LABEL_ZOOM,
    filter: ['==', ['get', 'kind'], 'point'],
    layout: {
      visibility,
      'icon-image': 'df-icon',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'icon-size': 1.1,
      // Next to a side post the icon (and its name) step off the post's badge (dfNudge); elsewhere they stay put.
      'icon-offset': nudgeByZoom((v) => v) as never,
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Bold'],
      'text-size': ['interpolate', ['linear'], ['zoom'], DF_LABEL_ZOOM, 11, 16, 13] as never,
      'text-anchor': 'left',
      'text-offset': nudgeByZoom(([x, y]) => [1.3 + x / 11, y / 11]) as never,
      'text-optional': true,
      'text-max-width': 10,
    },
    paint: { 'text-color': DF_COLOR.line, 'text-halo-color': '#FFFFFF', 'text-halo-width': 2, 'text-halo-blur': 0.5 },
  }, before);
}

export function setDutyFreeVisible(map: MLMap, visible: boolean): void {
  for (const id of DF_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}

// ---------- popups (DOM + textContent only) ----------
const el = (tag: string, cls: string, text?: string) => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

export function dutyFreePopup(p: Record<string, unknown>): HTMLElement {
  const box = el('div', 'max-w-[240px] text-sm text-ink');
  box.append(el('p', 'font-bold', String(p.name || 'Duty Free')));
  const side = p.side_text ? String(p.side_text) : (SIDE_LABEL[(p.side as keyof typeof SIDE_LABEL) ?? 'unknown'] ?? SIDE_LABEL.unknown);
  box.append(el('p', 'text-xs text-ink-muted', `Сторона: ${side}`));
  if (p.dist) box.append(el('p', 'num text-xs text-ink-muted', String(p.dist)));
  if (p.hours) box.append(el('p', 'text-xs text-ink-muted', `Графік: ${String(p.hours)}`));
  if (p.operator) box.append(el('p', 'text-xs text-ink-muted', `Оператор: ${String(p.operator)}`));
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    const a = el('a', 'tap mt-1 inline-flex items-center font-semibold text-accent underline', 'Маршрут до зони ↗') as HTMLAnchorElement;
    a.href = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.dataset.event = 'click_route';
    box.append(a);
  }
  box.append(el('p', 'mt-1 text-xs text-ink-muted', OSM_NOTE));
  return box;
}

export function sidePopup(p: Record<string, unknown>): HTMLElement {
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  const box = el('div', 'max-w-[240px] text-sm text-ink');
  box.append(el('p', 'font-bold', `${String(p.code)} · ${String(p.name)}`));
  if (p.local) box.append(el('p', 'text-xs text-ink-muted', String(p.local)));
  box.append(el('p', 'num text-xs text-ink-muted', `${lat.toFixed(5)}, ${lon.toFixed(5)}`));
  const a = el('a', 'tap mt-1 inline-flex items-center font-semibold text-accent underline', `Маршрут на бік ${String(p.code)} ↗`) as HTMLAnchorElement;
  a.href = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.dataset.event = 'click_route';
  box.append(a);
  box.append(el('p', 'mt-1 text-xs text-ink-muted', 'Координати з OpenStreetMap — уточнюйте на місці'));
  return box;
}
