// Lazy map preview for corridor and checkpoint pages.
// MapLibre (~200 KB+) is imported only when the preview scrolls into view or «Показати на карті» is pressed
// (CLAUDE.md → «Продуктивність»). Until then the box is plain static HTML.

export interface PreviewPoint {
  slug: string;
  name: string;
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
              properties: { slug: p.slug, name: p.name, href: p.href, current: p.current ? 1 : 0 },
            })),
          },
        });
        map.addLayer({
          id: 'pts',
          type: 'circle',
          source: 'pts',
          paint: {
            'circle-color': ['case', ['==', ['get', 'current'], 1], '#0284C7', '#0F2942'],
            'circle-radius': ['case', ['==', ['get', 'current'], 1], 11, 8],
            'circle-stroke-width': 3,
            'circle-stroke-color': '#FFFFFF',
          },
        });
        map.addLayer({
          id: 'pts-label',
          type: 'symbol',
          source: 'pts',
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
        map.on('click', (e) => {
          const f = map.queryRenderedFeatures(
            [
              [e.point.x - 22, e.point.y - 22],
              [e.point.x + 22, e.point.y + 22],
            ],
            { layers: ['pts'] },
          )[0];
          if (f && !f.properties.current) location.href = String(f.properties.href);
        });
        map.on('mousemove', (e) => {
          const hit = map.queryRenderedFeatures(e.point, { layers: ['pts'] });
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
