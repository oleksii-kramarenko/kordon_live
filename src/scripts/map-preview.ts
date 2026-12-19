// Lazy map preview for corridor and checkpoint pages.
// MapLibre (~200 KB+) is imported only when the preview scrolls into view or «Показати на карті» is pressed
// (CLAUDE.md → «Продуктивність»). Until then the box is plain static HTML.

import type { SideLite } from '../lib/home-data.ts';
import { amenitiesFor, loadAmenities } from '../lib/amenities.ts';
import {
  DF_LAYERS,
  PILL_ABOVE,
  ZOOM,
  addDualLayer,
  addDutyFreeLayers,
  addRuntimeImages,
  addSidesLayers,
  dutyFreeGeoJSON,
  dutyFreePopup,
  sidePopup,
  sidesGeoJSON,
} from './map-layers.ts';

export interface PreviewPoint {
  slug: string;
  name: string;
  /** Neighbour-side name and country code: the pill shows «Косино — Barabás» from the corridor zoom on. */
  name_neighbor?: string;
  country?: string;
  /** Exact posts of both sides (OSM / verified); without them one pin with both names, never a shifted point. */
  sides?: { a: SideLite; b: SideLite; m?: number };
  lat: number;
  lon: number;
  href: string;
  /** The checkpoint whose page this is: drawn bigger, in the accent colour. */
  current?: boolean;
}

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

export function loadCss(href: string): Promise<void> {
  if (document.querySelector(`link[href="${href}"]`)) return Promise.resolve();
  return new Promise((resolve) => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href });
    link.onload = link.onerror = () => resolve();
    document.head.appendChild(link);
  });
}

export function initMapPreview(root: HTMLElement): void {
  const canvas = root.querySelector<HTMLElement>('[data-map-canvas]');
  const button = root.querySelector<HTMLButtonElement>('[data-map-load]');
  const dataEl = root.querySelector<HTMLScriptElement>('script[type="application/json"]');
  if (!canvas || !dataEl?.textContent) return;
  const points = JSON.parse(dataEl.textContent) as PreviewPoint[];
  let started = false;

  const io =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) start();
          },
          { rootMargin: '150px 0px' },
        )
      : null;
  io?.observe(root);
  button?.addEventListener('click', () => {
    start();
    root.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  async function start() {
    if (started) return;
    started = true;
    io?.disconnect();
    root.dataset.state = 'loading';
    if (button) button.disabled = true;
    try {
      // The CSS is fetched as a URL and injected here: a plain `import '…css'` would be hoisted by Astro
      // into a render-blocking <link> (≈ 70 KB) on every page that uses the preview.
      const [ml, { default: workerUrl }, { default: cssUrl }] = await Promise.all([
        import('maplibre-gl'),
        import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
        import('maplibre-gl/dist/maplibre-gl.css?url'),
      ]);
      await loadCss(cssUrl);
      ml.setWorkerUrl(workerUrl);
      const lons = points.map((p) => p.lon);
      const lats = points.map((p) => p.lat);
      const current = points.find((p) => p.current);
      const map = new ml.Map({
        container: canvas!,
        style: STYLE_URL,
        bounds: [
          [Math.min(...lons) - 0.08, Math.min(...lats) - 0.05],
          [Math.max(...lons) + 0.08, Math.max(...lats) + 0.05],
        ],
        fitBoundsOptions: { padding: 36, maxZoom: current && points.length === 1 ? 11 : 10 },
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        cooperativeGestures: true,
      });
      map.touchZoomRotate.disableRotation();
      map.addControl(new ml.NavigationControl({ showCompass: false }), 'top-right');

      // A failed style request (offline, blocked host) never fires 'load': show the error instead of a spinner.
      map.on('error', () => {
        if (root.dataset.state === 'loading' && !map.isStyleLoaded()) root.dataset.state = 'error';
      });
      map.on('load', () => {
        root.dataset.state = 'ready';
        map.addSource('pts', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: points.map((p) => ({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
              properties: {
                slug: p.slug,
                name: p.name,
                href: p.href,
                current: p.current ? 1 : 0,
                // No live data in the previews: the current crossing in the accent, the others neutral navy —
                // never grey, which on this site means «no fresh data».
                status: p.current ? 'brand' : 'neutral',
                country: p.country ?? '',
                pill_title: p.name_neighbor ? `${p.name} — ${p.name_neighbor}` : p.name,
                pill_both: p.name_neighbor ? `UA: ${p.name} ↔ ${p.country ?? ''}: ${p.name_neighbor}` : p.name,
                sided: p.sides ? 1 : 0,
              },
            })),
          },
        });
        addRuntimeImages(map);
        map.addLayer({
          id: 'pts',
          type: 'circle',
          source: 'pts',
          // The current checkpoint is a pill at every zoom; the others are markers below the corridor zoom.
          filter: ['==', ['get', 'current'], 0],
          maxzoom: ZOOM.pills,
          paint: {
            'circle-color': ['case', ['==', ['get', 'current'], 1], '#0369A1', '#0F2942'],
            'circle-radius': ['case', ['==', ['get', 'current'], 1], 11, 8],
            'circle-stroke-width': 3,
            'circle-stroke-color': '#FFFFFF',
          },
        });
        map.addLayer({
          id: 'pts-label',
          type: 'symbol',
          source: 'pts',
          maxzoom: ZOOM.pills,
          filter: ['==', ['get', 'current'], 0],
          layout: {
            'text-field': ['get', 'name'],
            'text-font': ['Noto Sans Bold'],
            'text-size': 12,
            'text-offset': [0, 1.3],
            'text-anchor': 'top',
            'text-optional': true,
          },
          paint: { 'text-color': '#0F172A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 },
        });
        // Corridor zoom and up: pill cards with both names; at the crossing zoom «UA: … ↔ PL: …», or two exact pins.
        const pillLayout = (text: unknown) => ({
          'icon-image': ['concat', 'pill-', ['get', 'status']],
          'icon-text-fit': 'both',
          'text-field': text,
          'text-font': ['Noto Sans Bold'],
          'text-size': 12,
          'text-max-width': 16,
          'symbol-sort-key': ['-', 1, ['get', 'current']],
        });
        // current: from every zoom; others: from the corridor zoom; sided: only until the crossing zoom (then two pins).
        // [id, current, sided, minzoom, maxzoom, text, above the «UA | PL» badge]
        const pills: [string, number, number, number | undefined, number | undefined, unknown, boolean][] = [
          ['pts-pill-current', 1, 0, undefined, ZOOM.crossing, ['get', 'pill_title'], false],
          ['pts-pill', 0, 0, ZOOM.pills, ZOOM.crossing, ['get', 'pill_title'], false],
          ['pts-pill-current-dual', 1, 0, ZOOM.crossing, undefined, ['get', 'pill_both'], true],
          ['pts-pill-dual', 0, 0, ZOOM.crossing, undefined, ['get', 'pill_both'], true],
          ['pts-pill-current-sided', 1, 1, undefined, ZOOM.sides, ['step', ['zoom'], ['get', 'pill_title'], ZOOM.crossing, ['get', 'pill_both']], false],
          ['pts-pill-sided', 0, 1, ZOOM.pills, ZOOM.sides, ['step', ['zoom'], ['get', 'pill_title'], ZOOM.crossing, ['get', 'pill_both']], false],
        ];
        addDualLayer(map, 'pts', 'pts-dual', [['!=', ['get', 'country'], '']]);
        for (const [id, cur, sided, minzoom, maxzoom, text, above] of pills) {
          map.addLayer({
            id,
            type: 'symbol',
            source: 'pts',
            ...(minzoom !== undefined ? { minzoom } : {}),
            ...(maxzoom !== undefined ? { maxzoom } : {}),
            filter: ['all', ['==', ['get', 'current'], cur], ['==', ['get', 'sided'], sided]],
            layout: { ...pillLayout(text), ...(above ? PILL_ABOVE : {}) } as never,
            paint: { 'text-color': '#0F172A' },
          });
        }
        addSidesLayers(
          map,
          sidesGeoJSON(points.filter((p) => p.sides).map((p) => ({ slug: p.slug, country: (p.country ?? '') as never, sides: p.sides }))) as never,
        );
        const current = points.find((p) => p.current);
        if (current) {
          void loadAmenities().then((list) => {
            const mine = amenitiesFor(list, current.slug);
            if (mine.length) addDutyFreeLayers(map, dutyFreeGeoJSON(mine, () => current.sides) as never, true, 'pts-pill-current');
          });
        }
        const popup = new ml.Popup({ closeButton: true, maxWidth: '260px', offset: 12 });
        const clickable = () => ['pts', 'pts-dual', ...pills.map((x) => x[0]), 'side-pin', ...DF_LAYERS].filter((id) => map.getLayer(id));
        map.on('click', (e) => {
          const f = map.queryRenderedFeatures(
            [
              [e.point.x - 22, e.point.y - 22],
              [e.point.x + 22, e.point.y + 22],
            ],
            { layers: clickable() },
          )[0];
          if (!f) return;
          if (f.layer.id === 'side-pin' || (DF_LAYERS as readonly string[]).includes(f.layer.id)) {
            const at = f.geometry.type === 'Point' ? ((f.geometry as { coordinates: [number, number] }).coordinates) : e.lngLat;
            popup.setLngLat(at).setDOMContent(f.layer.id === 'side-pin' ? sidePopup(f.properties) : dutyFreePopup(f.properties)).addTo(map);
            return;
          }
          if (!f.properties.current) location.href = String(f.properties.href);
        });
        map.on('mousemove', (e) => {
          const hit = map.queryRenderedFeatures(e.point, { layers: clickable() });
          map.getCanvas().style.cursor = hit.length && !hit[0].properties.current ? 'pointer' : '';
        });
      });
    } catch (err) {
      console.error(err);
      root.dataset.state = 'error';
      started = false;
      if (button) button.disabled = false;
    }
  }
}

export function initAllMapPreviews(): void {
  document.querySelectorAll<HTMLElement>('[data-map-preview]').forEach(initMapPreview);
}
