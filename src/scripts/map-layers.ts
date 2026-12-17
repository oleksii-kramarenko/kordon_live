// Shared MapLibre pieces of the 3-level map (home map and the lazy previews on corridor / checkpoint pages):
//  • runtime images drawn on a canvas (addImage): the status «pill» background and the «DF» icon — no external PNG,
//    nothing inline in the HTML, so the CSP stays strict;
//  • exact posts of both sides (side_a / side_b) as two pins joined by a dashed connector (zoom ≥ 11);
//  • Duty Free zones from OpenStreetMap: icon from zoom 9.5, real outlines (fill + line) from zoom 11.5;
//  • popups built from DOM nodes with textContent (no HTML from data).
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import { OSM_NOTE, SIDE_LABEL, type AmenityLite } from '../lib/amenities.ts';
import type { KppLite, SideLite } from '../lib/home-data.ts';
import { STATUS, type StatusKey } from '../lib/status.ts';

/** Zoom levels of the three render levels. */
export const ZOOM = { pills: 8.5, crossing: 11, dfIcon: 9.5, dfOutline: 11.5 } as const;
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

/** Registers `pill-green|yellow|red|gray|brand` and `df-icon` once per map. */
export function addRuntimeImages(map: MLMap): void {
  const ratio = Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)));
  const pad = 4;
  const colors: Record<string, string> = { ...Object.fromEntries((Object.keys(STATUS) as StatusKey[]).map((k) => [k, STATUS[k].color])), brand: '#0369A1' };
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
}

// ---------- texts ----------
/** «Косино — Barabás» */
export const twoSided = (k: Pick<KppLite, 'name_ua' | 'name_neighbor'>) => `${k.name_ua} — ${k.name_neighbor}`;
/** «UA: Косино ↔ HU: Barabás» for the crossing zoom when only one real coordinate is known. */
export const bothSidesLabel = (k: Pick<KppLite, 'name_ua' | 'name_neighbor' | 'country'>) => `UA: ${k.name_ua} ↔ ${k.country}: ${k.name_neighbor}`;

// ---------- exact posts of both sides ----------
type Feature = { type: 'Feature'; geometry: { type: string; coordinates: unknown }; properties: Record<string, string | number> };
type FC = { type: 'FeatureCollection'; features: Feature[] };

export function sidesGeoJSON(list: Pick<KppLite, 'slug' | 'country' | 'sides'>[]): FC {
  const features: Feature[] = [];
  for (const k of list) {
    const s = k.sides;
    if (!s) continue;
    const pin = (side: SideLite, which: 'a' | 'b', code: string): Feature => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [side.lon, side.lat] },
      properties: { slug: k.slug, which, code, label: `${code} · ${side.name}`, name: side.name, local: side.local ?? '', lat: side.lat, lon: side.lon },
    });
    features.push(pin(s.a, 'a', 'UA'), pin(s.b, 'b', k.country));
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[s.a.lon, s.a.lat], [s.b.lon, s.b.lat]] },
      properties: { slug: k.slug, which: 'line' },
    });
  }
  return { type: 'FeatureCollection', features };
}

export const SIDE_LAYERS = ['side-pin'] as const;

export function addSidesLayers(map: MLMap, data: FC, beforeId?: string): void {
  map.addSource('sides', { type: 'geojson', data: data as never });
  map.addLayer(
    {
      id: 'side-line',
      type: 'line',
      source: 'sides',
      minzoom: ZOOM.crossing,
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': '#0F2942', 'line-width': 1.5, 'line-opacity': 0.7, 'line-dasharray': [2, 2] },
    },
    beforeId,
  );
  map.addLayer(
    {
      id: 'side-pin',
      type: 'circle',
      source: 'sides',
      minzoom: ZOOM.crossing,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 8,
        'circle-color': ['case', ['==', ['get', 'which'], 'a'], '#0F2942', '#0369A1'],
        'circle-stroke-width': 3,
        'circle-stroke-color': '#FFFFFF',
      },
    },
    beforeId,
  );
  map.addLayer({
    id: 'side-label',
    type: 'symbol',
    source: 'sides',
    minzoom: ZOOM.crossing,
    filter: ['==', ['geometry-type'], 'Point'],
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
      'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
      'text-radial-offset': 1.1,
      'text-optional': true,
    },
    paint: { 'text-color': '#0F172A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 },
  });
}

// ---------- Duty Free ----------
export function dutyFreeGeoJSON(list: AmenityLite[]): FC {
  const features: Feature[] = [];
  for (const a of list) {
    const props = { id: a.id, slug: a.slug, name: a.name ?? 'Duty Free', side: a.side, hours: a.hours ?? '', operator: a.operator ?? '', osm: a.osm_id };
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] }, properties: { ...props, kind: 'point' } });
    if (a.geometry) features.push({ type: 'Feature', geometry: a.geometry, properties: { ...props, kind: 'area' } });
  }
  return { type: 'FeatureCollection', features };
}

export const DF_LAYERS = ['df-fill', 'df-outline', 'df-icon'] as const;

/**
 * `beforeId`: the lowest checkpoint pill layer. Symbols of higher layers are placed first, so the pills keep their
 * place and a DF icon that would cover a pill is left out at that zoom (the pill itself says «· DF»).
 */
export function addDutyFreeLayers(map: MLMap, data: FC, visible = true, beforeId?: string): void {
  if (map.getSource('df')) {
    (map.getSource('df') as GeoJSONSource).setData(data as never);
    return;
  }
  map.addSource('df', { type: 'geojson', data: data as never });
  const visibility = visible ? 'visible' : 'none';
  map.addLayer({
    id: 'df-fill',
    type: 'fill',
    source: 'df',
    minzoom: ZOOM.dfOutline,
    filter: ['==', ['get', 'kind'], 'area'],
    layout: { visibility },
    paint: { 'fill-color': DF_COLOR.fill, 'fill-opacity': 0.18 },
  }, beforeId);
  map.addLayer({
    id: 'df-outline',
    type: 'line',
    source: 'df',
    minzoom: ZOOM.dfOutline,
    filter: ['==', ['get', 'kind'], 'area'],
    layout: { visibility },
    paint: { 'line-color': DF_COLOR.line, 'line-width': 1.6 },
  }, beforeId);
  map.addLayer({
    id: 'df-icon',
    type: 'symbol',
    source: 'df',
    minzoom: ZOOM.dfIcon,
    filter: ['==', ['get', 'kind'], 'point'],
    // Never hides a checkpoint pill or label (ignored by the collision placement) and never covers one either.
    layout: { visibility, 'icon-image': 'df-icon', 'icon-allow-overlap': false, 'icon-ignore-placement': true, 'icon-size': 1 },
  }, beforeId);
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
  box.append(el('p', 'text-xs text-ink-muted', `Сторона: ${SIDE_LABEL[(p.side as keyof typeof SIDE_LABEL) ?? 'unknown'] ?? SIDE_LABEL.unknown}`));
  if (p.hours) box.append(el('p', 'text-xs text-ink-muted', `Графік: ${String(p.hours)}`));
  if (p.operator) box.append(el('p', 'text-xs text-ink-muted', `Оператор: ${String(p.operator)}`));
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
