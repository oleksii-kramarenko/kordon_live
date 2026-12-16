// Homepage: MapLibre map, client-side filters, checkpoint drawer and the status column of the list.
// MapLibre is imported dynamically so the static HTML paints first (see CLAUDE.md → «Продуктивність»).
import type { GeoJSONSource, Map as MLMap, MapGeoJSONFeature } from 'maplibre-gl';
import type { HomeData, KppLite, TransportFilter } from '../lib/home-data.ts';
import { servesTransport } from '../lib/home-data.ts';
import { renderDrawer } from './drawer.ts';
import { DEFAULT_STALE_MIN, STATUS, statusOf, type LiveData, type LiveItem, type VehicleType } from '../lib/status.ts';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const SRC = 'kpp';

type PointGeometry = { type: 'Point'; coordinates: [number, number] };
type KppFeatureCollection = {
  type: 'FeatureCollection';
  features: { type: 'Feature'; id: number; geometry: PointGeometry; properties: Record<string, string | number> }[];
};

interface State {
  country: 'all' | KppLite['country'];
  transport: TransportFilter;
  selected: string | null;
}

export function initHome(): void {
  const dataEl = document.getElementById('home-data');
  if (!dataEl?.textContent) return;
  const data = JSON.parse(dataEl.textContent) as HomeData;
  const bySlug = new Map(data.checkpoints.map((c) => [c.slug, c]));

  const state: State = { country: 'all', transport: 'all', selected: null };
  let live: LiveData | null = null;
  let liveFailed = false;
  let map: MLMap | null = null;

  // ---------- live status ----------
  const liveIndex = new Map<string, Partial<Record<VehicleType, LiveItem>>>();
  const itemsFor = (slug: string) => liveIndex.get(slug) ?? {};
  const staleMin = () => live?.stale_after_min ?? DEFAULT_STALE_MIN;

  /** The vehicle type whose queue colours the marker: the filtered one, otherwise cars. */
  const basisType = (c: KppLite): VehicleType => {
    if (state.transport !== 'all') return state.transport;
    if (c.vehicles.car) return 'car';
    const items = itemsFor(c.slug);
    return (['truck', 'bus'] as const).find((t) => items[t]) ?? 'car';
  };
  const statusFor = (c: KppLite) => statusOf(itemsFor(c.slug)[basisType(c)], staleMin());

  fetch('/data/live_status.json', { cache: 'no-cache' })
    .then((r) => (r.ok ? (r.json() as Promise<LiveData>) : Promise.reject(new Error(String(r.status)))))
    .then((d) => {
      live = d;
      for (const it of d.items) {
        const row = liveIndex.get(it.slug) ?? {};
        row[it.vehicle_type] = it;
        liveIndex.set(it.slug, row);
      }
      if (d.demo) document.getElementById('demo-note')?.classList.remove('hidden');
    })
    .catch(() => {
      liveFailed = true;
    })
    .finally(() => {
      refresh(false);
      if (state.selected) openDrawer(state.selected, false);
    });

  // ---------- filters ----------
  const form = document.getElementById('filters') as HTMLFormElement;
  const visible = () =>
    data.checkpoints.filter(
      (c) => (state.country === 'all' || c.country === state.country) && servesTransport(c.vehicles, state.transport),
    );

  form.addEventListener('change', () => {
    const fd = new FormData(form);
    const country = (fd.get('country') as State['country']) ?? 'all';
    const countryChanged = country !== state.country;
    state.country = country;
    state.transport = (fd.get('transport') as TransportFilter) ?? 'all';
    refresh(countryChanged);
  });

  // Header corridor links act as a country filter on the homepage.
  document.querySelectorAll<HTMLAnchorElement>('[data-corridor-link]').forEach((a) => {
    a.addEventListener('click', (e) => {
      const corridor = data.corridors.find((c) => c.slug === a.dataset.corridorLink);
      if (!corridor || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      const input = form.querySelector<HTMLInputElement>(`input[name="country"][value="${corridor.country}"]`);
      if (input) input.checked = true;
      form.dispatchEvent(new Event('change'));
      document.getElementById('map')?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    });
  });

  const basisText = () =>
    ({ all: 'легкових', car: 'легкових', truck: 'вантажних', bus: 'автобусів' })[state.transport];

  function refresh(fit: boolean) {
    const list = visible();
    const shown = new Set(list.map((c) => c.slug));
    document.getElementById('shown-count')!.textContent = String(list.length);
    document.getElementById('color-basis')!.textContent = `· колір — черга ${basisText()}`;
    const lb = document.getElementById('list-basis');
    if (lb) lb.textContent = `(${({ all: 'легкові', car: 'легкові', truck: 'вантажні', bus: 'автобуси' } as const)[state.transport]})`;

    // Table rows + status cells
    document.querySelectorAll<HTMLTableRowElement>('tr[data-row]').forEach((tr) => {
      tr.hidden = !shown.has(tr.dataset.row!);
    });
    document.querySelectorAll<HTMLElement>('[data-status-cell]').forEach((td) => {
      const c = bySlug.get(td.dataset.statusCell!)!;
      td.innerHTML = statusCell(c);
    });

    if (!map) return;
    (map.getSource(SRC) as GeoJSONSource | undefined)?.setData(toGeoJSON(list));
    if (fit && list.length) fitTo(list);
  }

  function statusCell(c: KppLite): string {
    const type = basisType(c);
    const served = type === 'car' ? c.vehicles.car : type === 'bus' ? c.vehicles.bus : c.vehicles.truck_over_7_5t || c.vehicles.truck_under_7_5t;
    if (!served) return '<span class="text-ink-muted">не обслуговує</span>';
    if (!live) return `<span class="text-ink-muted">${liveFailed ? 'немає даних' : '…'}</span>`;
    const item = itemsFor(c.slug)[type];
    const s = statusFor(c);
    const st = STATUS[s];
    const value = s === 'gray' || !item ? '' : ` <span class="num">${item.official_wait_min} хв</span>`;
    return `<span class="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${st.label}${value}</span>`;
  }

  function toGeoJSON(list: KppLite[]): KppFeatureCollection {
    return {
      type: 'FeatureCollection',
      features: list.map((c) => {
        const s = live ? statusFor(c) : 'gray';
        const item = itemsFor(c.slug)[basisType(c)];
        return {
          type: 'Feature',
          id: data.checkpoints.indexOf(c),
          geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
          properties: {
            slug: c.slug,
            name: c.name_ua,
            status: s,
            sev: STATUS[s].sev,
            label: s !== 'gray' && item?.official_wait_min != null ? `${c.name_ua} · ${item.official_wait_min} хв` : c.name_ua,
          },
        };
      }),
    };
  }

  // ---------- map ----------
  const mapEl = document.getElementById('map')!;
  const isDesktop = () => window.matchMedia('(min-width: 768px)').matches;
  const drawerOpen = () => document.getElementById('drawer')?.dataset.state === 'open';
  const basePadding = () => {
    const panel = form.getBoundingClientRect();
    return isDesktop()
      ? { top: 40, bottom: 40, left: Math.min(panel.width + 40, 460), right: drawerOpen() ? 460 : 60 }
      : { top: panel.height + 24, bottom: drawerOpen() ? Math.round(mapEl.clientHeight * 0.62) : 70, left: 28, right: 28 };
  };

  function fitTo(list: KppLite[], animate = true) {
    if (!map) return;
    const lons = list.map((c) => c.lon);
    const lats = list.map((c) => c.lat);
    map.fitBounds(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      { padding: basePadding(), maxZoom: 10, duration: animate ? 700 : 0 },
    );
  }

  async function loadMap() {
    const [ml, { default: workerUrl }] = await Promise.all([
      import('maplibre-gl'),
      import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
      import('maplibre-gl/dist/maplibre-gl.css'),
    ]);
    ml.setWorkerUrl(workerUrl);

    const m = new ml.Map({
      container: mapEl,
      style: STYLE_URL,
      bounds: [
        [22.1, 45.4],
        [30.2, 51.6],
      ],
      fitBoundsOptions: { padding: basePadding() },
      maxBounds: [
        [12, 40],
        [42, 57],
      ],
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new ml.NavigationControl({ showCompass: false }), 'bottom-right');
    map = m;

    m.on('load', () => {
      document.getElementById('map-loading')?.remove();
      m.addSource(SRC, {
        type: 'geojson',
        data: toGeoJSON(visible()),
        cluster: true,
        clusterRadius: 44,
        clusterMaxZoom: 9,
        // Cluster takes the worst status inside it (gray = 0 never hides a red).
        clusterProperties: { sev: ['max', ['get', 'sev']] },
      });

      const sevColor = [
        'match',
        ['get', 'sev'],
        3, STATUS.red.color,
        2, STATUS.yellow.color,
        1, STATUS.green.color,
        STATUS.gray.color,
      ] as unknown as string;

      m.addLayer({
        id: 'clusters',
        type: 'circle',
        source: SRC,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#0F2942',
          'circle-radius': ['step', ['get', 'point_count'], 17, 5, 20, 10, 24],
          'circle-stroke-width': 4,
          'circle-stroke-color': sevColor,
        },
      });
      m.addLayer({
        id: 'cluster-count',
        type: 'symbol',
        source: SRC,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 14,
          'text-allow-overlap': true,
        },
        paint: { 'text-color': '#FFFFFF' },
      });
      m.addLayer({
        id: 'kpp-selected',
        type: 'circle',
        source: SRC,
        filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'slug'], '']],
        paint: { 'circle-radius': 19, 'circle-color': 'rgba(2,132,199,0.18)', 'circle-stroke-width': 2, 'circle-stroke-color': '#0284C7' },
      });
      m.addLayer({
        id: 'kpp',
        type: 'circle',
        source: SRC,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': ['match', ['get', 'status'], 'green', STATUS.green.color, 'yellow', STATUS.yellow.color, 'red', STATUS.red.color, STATUS.gray.color],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 8, 10, 12],
          'circle-stroke-width': 3,
          'circle-stroke-color': '#FFFFFF',
        },
      });
      m.addLayer({
        id: 'kpp-label',
        type: 'symbol',
        source: SRC,
        filter: ['!', ['has', 'point_count']],
        minzoom: 6.5,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 12,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: { 'text-color': '#0F172A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 },
      });

      // Generous hit area: a 44 px box around the tap point.
      m.on('click', (e) => {
        const box: [[number, number], [number, number]] = [
          [e.point.x - 22, e.point.y - 22],
          [e.point.x + 22, e.point.y + 22],
        ];
        const feats = m.queryRenderedFeatures(box, { layers: ['kpp', 'clusters'] });
        if (!feats.length) return;
        const nearest = feats
          .map((f) => ({ f, d: distance(m, f, e.point) }))
          .sort((a, b) => a.d - b.d)[0].f;
        if (nearest.layer.id === 'clusters') return expandCluster(nearest);
        openDrawer(String(nearest.properties.slug), true);
      });
      m.on('mousemove', (e) => {
        const hit = m.queryRenderedFeatures(
          [
            [e.point.x - 12, e.point.y - 12],
            [e.point.x + 12, e.point.y + 12],
          ],
          { layers: ['kpp', 'clusters'] },
        );
        m.getCanvas().style.cursor = hit.length ? 'pointer' : '';
      });

      refresh(false);
      if (state.selected) highlight(state.selected);
    });
  }

  function distance(m: MLMap, f: MapGeoJSONFeature, p: { x: number; y: number }) {
    const [lon, lat] = (f.geometry as PointGeometry).coordinates;
    const q = m.project([lon, lat]);
    return Math.hypot(q.x - p.x, q.y - p.y);
  }

  async function expandCluster(f: MapGeoJSONFeature) {
    if (!map) return;
    const src = map.getSource(SRC) as GeoJSONSource;
    const zoom = await src.getClusterExpansionZoom(f.properties.cluster_id as number);
    map.easeTo({ center: (f.geometry as PointGeometry).coordinates as [number, number], zoom: zoom + 0.3, duration: 500 });
  }

  function highlight(slug: string | null) {
    if (!map?.getLayer('kpp-selected')) return;
    map.setFilter('kpp-selected', ['all', ['!', ['has', 'point_count']], ['==', ['get', 'slug'], slug ?? '']]);
  }

  // ---------- drawer ----------
  const drawer = document.getElementById('drawer') as HTMLElement;
  const drawerBody = document.getElementById('drawer-body')!;
  const drawerTitle = document.getElementById('drawer-title')!;
  const drawerKicker = document.getElementById('drawer-kicker')!;
  let returnFocus: HTMLElement | null = null;

  function openDrawer(slug: string, moveCamera: boolean) {
    const c = bySlug.get(slug);
    if (!c) return;
    const corridor = data.corridors.find((x) => x.slug === c.corridor)!;
    const wasOpen = drawer.dataset.state === 'open';
    state.selected = slug;

    drawerKicker.textContent = `Україна — ${corridor.country_ua}`;
    drawerTitle.textContent = c.title;
    drawerBody.innerHTML = renderDrawer({
      kpp: c,
      corridor,
      items: itemsFor(slug),
      live,
      liveFailed,
      staleAfterMin: staleMin(),
    });
    drawerBody.scrollTop = 0;

    if (!wasOpen) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      drawer.hidden = false;
      void drawer.offsetWidth; // start the slide-in transition from the closed position
      drawer.dataset.state = 'open';
    }
    if (moveCamera) drawerTitle.focus({ preventScroll: true });
    highlight(slug);

    const url = new URL(location.href);
    url.searchParams.set('kpp', slug);
    history.replaceState(null, '', url);

    if (map && moveCamera) {
      const h = mapEl.clientHeight;
      map.easeTo({
        center: [c.lon, c.lat],
        zoom: Math.max(map.getZoom(), 9),
        padding: isDesktop() ? { top: 0, bottom: 0, left: 0, right: 420 } : { top: 0, bottom: Math.round(h * 0.6), left: 0, right: 0 },
        duration: 600,
      });
    }
  }

  function closeDrawer() {
    if (drawer.dataset.state !== 'open') return;
    drawer.dataset.state = 'closed';
    state.selected = null;
    highlight(null);
    const url = new URL(location.href);
    url.searchParams.delete('kpp');
    history.replaceState(null, '', url);
    map?.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 300 });
    returnFocus?.focus({ preventScroll: true });
  }

  document.getElementById('drawer-close')!.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });
  drawer.addEventListener('transitionend', () => {
    if (drawer.dataset.state === 'closed') drawer.hidden = true;
  });

  // Mobile: swipe the sheet down to close.
  let touchY: number | null = null;
  drawer.addEventListener('touchstart', (e) => {
    touchY = drawerBody.scrollTop <= 0 ? e.touches[0].clientY : null;
  }, { passive: true });
  drawer.addEventListener('touchend', (e) => {
    if (touchY !== null && e.changedTouches[0].clientY - touchY > 80 && !isDesktop()) closeDrawer();
    touchY = null;
  });

  // «На карті» buttons in the list.
  document.querySelectorAll<HTMLButtonElement>('[data-open-kpp]').forEach((b) => {
    b.addEventListener('click', () => {
      mapEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
      openDrawer(b.dataset.openKpp!, true);
    });
  });

  // Deep link: /?kpp=<slug>
  const initial = new URL(location.href).searchParams.get('kpp');
  if (initial && bySlug.has(initial)) {
    state.selected = initial;
    openDrawer(initial, false);
  }

  loadMap()
    .then(() => {
      if (initial && bySlug.has(initial) && map) {
        const c = bySlug.get(initial)!;
        map.once('load', () => openDrawer(c.slug, true));
      }
    })
    .catch((err) => {
      console.error(err);
      const p = document.getElementById('map-loading');
      if (p) p.textContent = 'Не вдалося завантажити карту. Скористайтеся списком КПП нижче.';
    });
}
