// Homepage: MapLibre map, client-side filters, checkpoint drawer and the status column of the list.
// MapLibre is imported dynamically so the static HTML paints first (see CLAUDE.md → «Продуктивність»).
import type { GeoJSONSource, Map as MLMap, MapGeoJSONFeature } from 'maplibre-gl';
import type { HomeData, KppLite, TransportFilter } from '../lib/home-data.ts';
import { servesTransport } from '../lib/home-data.ts';
import { renderDrawer, servedTypes, type AlternativesInput } from './drawer.ts';
import { distanceKm } from '../lib/geo.ts';
import { esc } from '../lib/html.ts';
import { initCopyCoords } from './copy-coords.ts';
import { loadCss } from './map-preview.ts';
import { initShare, kppUrl, setShare, shareText } from './share.ts';
import { indexLive, type LiveRow } from '../lib/live.ts';
import { liveSignature, startAgoTicker, subscribeLiveStatus } from '../lib/liveStatus.ts';
import { basisFor as computeBasis, fasterAlternatives, rankLeast, type Basis } from '../lib/queue.ts';
import {
  DEFAULT_STALE_MIN,
  DIRECTION,
  STATUS,
  VEHICLE_LABEL,
  formatWaitFor,
  isUsableKind,
  sortWait,
  statusLabel,
  type ClassifyOptions,
  type DirectionFilter,
  type LiveData,
  type StatusKey,
  type VehicleType,
} from '../lib/status.ts';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const SRC = 'kpp';
/** Overview of the whole western border (Poland → Moldova): the start view and the «Усі» chip. */
const OVERVIEW: [[number, number], [number, number]] = [
  [22.1, 45.4],
  [30.2, 51.6],
];

type PointGeometry = { type: 'Point'; coordinates: [number, number] };
type KppFeatureCollection = {
  type: 'FeatureCollection';
  features: { type: 'Feature'; id: number; geometry: PointGeometry; properties: Record<string, string | number> }[];
};

interface State {
  country: 'all' | KppLite['country'];
  transport: TransportFilter;
  direction: DirectionFilter;
  selected: string | null;
}

export function initHome(): void {
  const dataEl = document.getElementById('home-data');
  if (!dataEl?.textContent) return;
  const data = JSON.parse(dataEl.textContent) as HomeData;
  const bySlug = new Map(data.checkpoints.map((c) => [c.slug, c]));

  const state: State = { country: 'all', transport: 'all', direction: 'all', selected: null };
  let live: LiveData | null = null;
  let liveFailed = false;
  let map: MLMap | null = null;

  // ---------- live status ----------
  const liveIndex = new Map<string, LiveRow>();
  const itemsFor = (slug: string): LiveRow => liveIndex.get(slug) ?? {};
  const staleMin = () => live?.stale_after_min ?? DEFAULT_STALE_MIN;
  const classifyOpts = (): ClassifyOptions => ({ staleAfterMin: staleMin(), sources: live?.sources });

  /**
   * The queue that colours a checkpoint (marker, cluster ring, list badge, TOP-3), strictly for the chosen
   * vehicle type + direction: the filtered type (or, with «Усі», every type the crossing serves) in the filtered
   * direction (or, with «Усі напрямки», both). With several combinations the worst usable status wins. A combination
   * without usable data is never filled in from another type or the opposite direction: the marker stays neutral.
   */
  function basisFor(c: KppLite): Basis {
    const types = state.transport === 'all' ? servedTypes(c) : servedTypes(c).includes(state.transport) ? [state.transport] : [];
    if (!live) return { status: 'gray', kind: 'no_data', type: state.transport === 'all' ? null : state.transport, direction: null };
    return computeBasis(itemsFor(c.slug), types, state.direction, classifyOpts());
  }

  // First load, then a background refresh every 5 minutes (only newer files are applied). Filters, the open card
  // and its scroll position are kept: only the live parts are re-rendered.
  let shownSignature = '';
  const applyLive = () => {
    shownSignature = liveSignature(live);
    refresh(false);
    if (state.selected && drawerOpen()) rerenderDrawer();
  };
  subscribeLiveStatus(
    (d) => {
      live = d;
      liveFailed = false;
      liveIndex.clear();
      indexLive(d).forEach((v, k) => liveIndex.set(k, v));
      document.getElementById('demo-note')?.classList.toggle('hidden', !d.demo);
      applyLive();
    },
    () => {
      liveFailed = true;
      applyLive();
    },
  );
  // Every minute: «… хв тому» labels; statuses are re-rendered only when one actually changed (e.g. turned stale).
  startAgoTicker(() => {
    if (live && liveSignature(live) !== shownSignature) applyLive();
  });

  // ---------- filters ----------
  const form = document.getElementById('filters') as HTMLFormElement;
  // Filters apply on change; Enter must not submit the form (no inline onsubmit: the CSP forbids inline handlers).
  form.addEventListener('submit', (e) => e.preventDefault());
  const visible = () =>
    data.checkpoints.filter(
      (c) => (state.country === 'all' || c.country === state.country) && servesTransport(c.vehicles, state.transport),
    );

  // A click on the chip that is already selected does not fire `change`: re-center on that country anyway
  // (e.g. after the user panned away). `click` runs before `change`, so state.country is still the old value.
  form.addEventListener('click', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'country' && t.value === state.country) fitCountry(state.country);
  });

  form.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).id === 'kpp-search') return;
    const fd = new FormData(form);
    const country = (fd.get('country') as State['country']) ?? 'all';
    const countryChanged = country !== state.country;
    state.country = country;
    state.transport = (fd.get('transport') as TransportFilter) ?? 'all';
    state.direction = (fd.get('direction') as DirectionFilter) ?? 'all';
    refresh(countryChanged);
    // The «Швидші альтернативи» block and the queue rows depend on the transport and direction filters.
    if (state.selected && drawerOpen()) openDrawer(state.selected, false);
  });

  const BASIS_TEXT = {
    all: 'колір — найбільша черга серед типів транспорту',
    car: 'колір — черга легкових',
    truck: 'колір — черга вантажних',
    bus: 'колір — черга автобусів',
  } as const;
  const DIR_BASIS = { all: ' в обох напрямках', exit: ', UA → EU (виїзд)', entry: ', EU → UA (вʼїзд)' } as const;
  const LIST_BASIS = { all: 'найбільша з типів', car: 'легкові', truck: 'вантажні', bus: 'автобуси' } as const;
  const DIR_SHORT = { all: '', exit: ', UA → EU', entry: ', EU → UA' } as const;
  const TOP3_BASIS = { all: 'усі типи', car: 'легкові', truck: 'вантажні', bus: 'автобуси' } as const;
  const typeShort = (t: VehicleType | null) => (t ? VEHICLE_LABEL[t].toLowerCase() : '');
  /** «· вантажні, UA → EU» next to a value when the filters leave the type or the direction open. */
  const basisTag = (b: Basis) => {
    const parts = [state.transport === 'all' && b.type ? typeShort(b.type) : '', state.direction === 'all' && b.direction ? DIRECTION[b.direction].arrow : ''];
    return parts.filter(Boolean).join(', ');
  };

  function refresh(fit: boolean) {
    const list = visible();
    const shown = new Set(list.map((c) => c.slug));
    document.getElementById('shown-count')!.textContent = String(list.length);
    document.getElementById('color-basis')!.textContent = BASIS_TEXT[state.transport] + DIR_BASIS[state.direction];
    const lt = document.getElementById('legend-title');
    if (lt)
      lt.textContent =
        (state.transport === 'all' ? 'Найбільша черга на КПП' : `Черга: ${typeShort(state.transport)}`) +
        (state.direction === 'all' ? '' : ` · ${DIRECTION[state.direction].arrow}`);
    const lb = document.getElementById('list-basis');
    if (lb) lb.textContent = `(${LIST_BASIS[state.transport]}${DIR_SHORT[state.direction]})`;
    renderLegendCounts(list);
    renderTop3(list);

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
    if (fit) fitCountry(state.country);
  }

  function statusCell(c: KppLite): string {
    if (state.transport !== 'all' && !servedTypes(c).includes(state.transport)) return '<span class="text-ink-muted">не обслуговує</span>';
    if (!live) return `<span class="text-ink-muted">${liveFailed ? 'немає даних' : '…'}</span>`;
    const b = basisFor(c);
    const st = STATUS[b.status];
    const usable = b.item && isUsableKind(b.kind);
    const value = usable ? ` <span class="num">${formatWaitFor(b.item!, b.kind)}</span>` : '';
    const tag = usable ? basisTag(b) : '';
    const type = tag ? ` <span class="num font-normal">· ${tag}</span>` : '';
    return `<span class="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${statusLabel(b.status, b.kind)}${value}${type}</span>`;
  }

  // ---------- legend counts under the filters ----------
  const LEGEND_SHORT: Record<StatusKey, string> = { green: 'мала', yellow: 'помірна', red: 'велика', gray: 'немає даних / неоднозначні' };
  function renderLegendCounts(list: KppLite[]) {
    const el = document.getElementById('status-legend');
    if (!el) return;
    const counts: Record<StatusKey, number> = { green: 0, yellow: 0, red: 0, gray: 0 };
    for (const c of list) counts[basisFor(c).status]++;
    el.innerHTML = (['green', 'yellow', 'red', 'gray'] as const)
      .map(
        (s) =>
          `<li class="inline-flex items-center gap-1.5${counts[s] ? '' : ' opacity-50'}"><span class="size-2.5 rounded-full ring-2 ring-white" style="background:${STATUS[s].color}"></span><b class="num text-ink">${live ? counts[s] : '–'}</b> ${LEGEND_SHORT[s]}</li>`,
      )
      .join('');
  }

  // ---------- «Найменша черга зараз» ----------
  function renderTop3(list: KppLite[]) {
    const el = document.getElementById('top3-list');
    if (!el) return;
    document.getElementById('top3-basis')!.textContent = TOP3_BASIS[state.transport] + DIR_SHORT[state.direction];
    if (!live) {
      el.innerHTML = `<li class="px-3 py-2.5 text-sm text-ink-muted">${liveFailed ? 'Немає даних про черги.' : 'Завантаження…'}</li>`;
      return;
    }
    // Only usable values: unknown, stale, no_data and error are never «the shortest queue».
    const ranked = rankLeast(list.map((c) => ({ c, basis: basisFor(c) })), 3).map(({ c, basis }) => ({ c, b: basis }));
    if (!ranked.length) {
      el.innerHTML = '<li class="px-3 py-2.5 text-sm text-ink-muted">Немає свіжих даних для обраних фільтрів.</li>';
      return;
    }
    el.innerHTML = ranked
      .map(({ c, b }, i) => {
        const st = STATUS[b.status];
        const tag = basisTag(b);
        const type = tag ? ` · <span class="num">${tag}</span>` : '';
        return `<li><button type="button" data-top-kpp="${esc(c.slug)}" class="tap flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-sky-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          <span class="num w-4 shrink-0 text-xs font-bold text-ink-muted">${i + 1}</span>
          <span class="size-2.5 shrink-0 rounded-full" style="background:${st.color}" aria-hidden="true"></span>
          <span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold text-ink">${esc(c.title)}</span>
            <span class="block text-xs text-ink-muted">${statusLabel(b.status, b.kind)}${type}</span></span>
          <span class="num shrink-0 text-right text-sm font-bold text-ink">${formatWaitFor(b.item!, b.kind)}${b.item!.official_vehicles_cnt === null ? '' : `<span class="block text-xs font-normal text-ink-muted">${b.item!.official_vehicles_cnt} авто</span>`}</span>
        </button></li>`;
      })
      .join('');
  }
  document.getElementById('top3-list')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-top-kpp]');
    if (b) focusKpp(b.dataset.topKpp!);
  });
  // Open the TOP-3 by default where there is room for it.
  if (window.matchMedia('(min-width: 768px) and (min-height: 700px)').matches) {
    (document.getElementById('top3') as HTMLDetailsElement | null)?.setAttribute('open', '');
  }

  /** Fly to a checkpoint and open its card; resets filters that would hide it. */
  function focusKpp(slug: string) {
    const c = bySlug.get(slug);
    if (!c) return;
    if (!visible().includes(c)) {
      state.country = 'all';
      state.transport = 'all';
      state.direction = 'all';
      form.querySelectorAll<HTMLInputElement>('input[type=radio]').forEach((r) => (r.checked = r.value === 'all'));
      refresh(false);
    }
    openDrawer(slug, true, true);
  }

  // ---------- quick search ----------
  const fold = (s: string) =>
    s
      .toLowerCase()
      .replace(/ł/g, 'l')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/['’ʼ`]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const haystack = new Map(
    data.checkpoints.map((c) => [c.slug, ` ${fold([c.name_ua, c.name_neighbor, c.name_neighbor_ua, c.title, c.slug].join(' '))}`]),
  );
  const searchInput = document.getElementById('kpp-search') as HTMLInputElement | null;
  const searchList = document.getElementById('kpp-search-list');
  let matches: KppLite[] = [];
  let active = -1;

  function renderSearch() {
    if (!searchInput || !searchList) return;
    const q = fold(searchInput.value);
    matches = q
      ? data.checkpoints
          .map((c) => ({ c, h: haystack.get(c.slug)! }))
          .filter(({ h }) => q.split(' ').every((w) => h.includes(w)))
          // Word-start matches first, then by name.
          .sort((a, b) => Number(!b.h.includes(` ${q}`)) - Number(!a.h.includes(` ${q}`)) || a.c.title.localeCompare(b.c.title, 'uk'))
          .map(({ c }) => c)
          .slice(0, 6)
      : [];
    active = matches.length ? 0 : -1;
    const open = q.length > 0;
    searchList.hidden = !open;
    searchInput.setAttribute('aria-expanded', String(open && matches.length > 0));
    if (!open) return;
    const country = (c: KppLite) => data.corridors.find((x) => x.slug === c.corridor)?.country_ua ?? '';
    searchList.innerHTML = matches.length
      ? matches
          .map(
            (c, i) =>
              `<li id="kpp-opt-${i}" role="option" aria-selected="${i === active}" data-search-kpp="${esc(c.slug)}" class="flex min-h-[44px] cursor-pointer items-center gap-2 px-3 py-1.5 text-sm aria-selected:bg-sky-50 hover:bg-sky-50">
                <span class="min-w-0 flex-1"><span class="block truncate font-semibold text-ink">${esc(c.title)}</span><span class="block truncate text-xs text-ink-muted">${esc(c.name_neighbor)} · ${esc(country(c))}</span></span>
              </li>`,
          )
          .join('')
      : '<li class="px-3 py-2.5 text-sm text-ink-muted">Нічого не знайдено</li>';
    searchInput.setAttribute('aria-activedescendant', active >= 0 ? `kpp-opt-${active}` : '');
  }

  function setActive(i: number) {
    if (!searchList || !matches.length) return;
    active = (i + matches.length) % matches.length;
    searchList.querySelectorAll('[role=option]').forEach((li, j) => li.setAttribute('aria-selected', String(j === active)));
    searchInput?.setAttribute('aria-activedescendant', `kpp-opt-${active}`);
    searchList.querySelector(`#kpp-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  }

  function pickSearch(c: KppLite | undefined) {
    if (!c || !searchInput || !searchList) return;
    searchInput.value = c.title;
    searchList.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.blur(); // hide the mobile keyboard so the card is visible
    focusKpp(c.slug);
  }

  if (searchInput && searchList) {
    searchInput.addEventListener('input', renderSearch);
    searchInput.addEventListener('focus', () => searchInput.value && renderSearch());
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') (e.preventDefault(), setActive(active + 1));
      else if (e.key === 'ArrowUp') (e.preventDefault(), setActive(active - 1));
      else if (e.key === 'Enter') (e.preventDefault(), pickSearch(matches[Math.max(active, 0)]));
      else if (e.key === 'Escape' && !searchList.hidden) (e.stopPropagation(), (searchList.hidden = true));
    });
    searchInput.addEventListener('blur', () => window.setTimeout(() => (searchList.hidden = true), 150));
    // mousedown keeps focus in the input, so blur does not hide the list before the click lands.
    searchList.addEventListener('mousedown', (e) => e.preventDefault());
    searchList.addEventListener('click', (e) => {
      const li = (e.target as Element).closest<HTMLElement>('[data-search-kpp]');
      if (li) pickSearch(bySlug.get(li.dataset.searchKpp!));
    });
  }

  function toGeoJSON(list: KppLite[]): KppFeatureCollection {
    return {
      type: 'FeatureCollection',
      features: list.map((c) => {
        const { status: s, item, kind } = basisFor(c);
        return {
          type: 'Feature',
          id: data.checkpoints.indexOf(c),
          geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
          properties: {
            slug: c.slug,
            name: c.name_ua,
            status: s,
            sev: STATUS[s].sev,
            label: item && isUsableKind(kind) ? `${c.name_ua} · ${formatWaitFor(item, kind)}` : c.name_ua,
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

  /**
   * Padding for fitBounds on chip clicks: at least { top: 96, bottom: 48, left: 48, right: 48 } so markers never sit
   * under the filter panel, and more where the panel / drawer actually cover the map (desktop side panel, mobile drawer).
   */
  const FIT_MIN_PADDING = { top: 96, bottom: 48, left: 48, right: 48 };
  const fitPadding = () => {
    const p = basePadding();
    return {
      top: Math.max(p.top, FIT_MIN_PADDING.top),
      bottom: Math.max(p.bottom, FIT_MIN_PADDING.bottom),
      left: Math.max(p.left, FIT_MIN_PADDING.left),
      right: Math.max(p.right, FIT_MIN_PADDING.right),
    };
  };
  /** Country chip zoom cap: two-checkpoint borders (Slovakia) keep regional context instead of zooming in to streets. */
  const FIT_MAX_ZOOM = 8.5;

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /**
   * Country chip → smoothly fit the map to ALL checkpoints of that country (the transport filter does not
   * shrink the view, so the whole border section stays in sight); «Усі» → the overview of the western border.
   */
  function fitCountry(country: State['country'], animate = true) {
    if (!map) return;
    const duration = animate && !reducedMotion() ? 900 : 0;
    if (country === 'all') {
      map.fitBounds(OVERVIEW, { padding: fitPadding(), maxZoom: FIT_MAX_ZOOM, duration, essential: true });
      return;
    }
    const list = data.checkpoints.filter((c) => c.country === country);
    if (!list.length) return;
    const lons = list.map((c) => c.lon);
    const lats = list.map((c) => c.lat);
    map.fitBounds(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      { padding: fitPadding(), maxZoom: FIT_MAX_ZOOM, duration, essential: true },
    );
  }

  async function loadMap() {
    // CSS as a URL, injected only now: a plain `import '…css'` is hoisted by Astro into a render-blocking <link>
    // (≈ 70 KB) in the page head, which is exactly what deferring the map should avoid.
    const [ml, { default: workerUrl }, { default: cssUrl }] = await Promise.all([
      import('maplibre-gl'),
      import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
      import('maplibre-gl/dist/maplibre-gl.css?url'),
    ]);
    await loadCss(cssUrl);
    ml.setWorkerUrl(workerUrl);

    const m = new ml.Map({
      container: mapEl,
      style: STYLE_URL,
      bounds: OVERVIEW,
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

      // A country chosen while the map was still loading: show that country, unless a card is already open.
      refresh(state.country !== 'all' && !state.selected);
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

  // ---------- «Швидші альтернативи поруч» ----------
  /**
   * Up to 2 nearest checkpoints of the same corridor with a shorter usable queue for exactly the vehicle type and
   * direction in focus: the filters, or (when a filter is «Усі») the type / direction that colours this checkpoint.
   * With no usable value here, the nearest crossings with usable values for that combination are shown.
   */
  function alternativesFor(c: KppLite): AlternativesInput | undefined {
    if (!live) return undefined;
    const served = servedTypes(c);
    const b = basisFor(c);
    const row = itemsFor(c.slug);
    const type = state.transport !== 'all' ? state.transport : b.type ?? served.find((t) => row[t]) ?? served[0];
    if (!type || !served.includes(type)) return undefined;
    const direction =
      state.direction !== 'all' ? state.direction : b.direction ?? (row[type]?.exit ? 'exit' : row[type]?.entry ? 'entry' : 'exit');
    const own = row[type]?.[direction];
    const opts = classifyOpts();
    const ownBasis = computeBasis(row, [type], direction, opts);
    const currentSort = ownBasis.item ? sortWait(ownBasis.item, ownBasis.kind) : Number.POSITIVE_INFINITY;
    const candidates = data.checkpoints
      .filter((x) => x.corridor === c.corridor && x.slug !== c.slug)
      .map((kpp) => ({ kpp, km: distanceKm(c, kpp), row: itemsFor(kpp.slug) }));
    const list = fasterAlternatives(candidates, type, direction, currentSort, opts);
    return { type, direction, currentWait: own && Number.isFinite(currentSort) ? currentSort : null, list };
  }

  // ---------- drawer ----------
  const drawer = document.getElementById('drawer') as HTMLElement;
  const drawerBody = document.getElementById('drawer-body')!;
  const drawerTitle = document.getElementById('drawer-title')!;
  const drawerKicker = document.getElementById('drawer-kicker')!;
  const drawerShare = document.getElementById('drawer-share')!;
  let returnFocus: HTMLElement | null = null;

  function openDrawer(slug: string, moveCamera: boolean, fly = false) {
    const c = bySlug.get(slug);
    if (!c) return;
    const corridor = data.corridors.find((x) => x.slug === c.corridor)!;
    const wasOpen = drawer.dataset.state === 'open';
    state.selected = slug;

    drawerKicker.textContent = `Україна — ${corridor.country_ua}`;
    drawerTitle.textContent = c.title;
    drawerBody.dataset.kpp = slug; // click analytics: events inside the card carry this checkpoint
    drawerBody.innerHTML = renderDrawer({
      kpp: c,
      corridor,
      items: itemsFor(slug),
      live,
      liveFailed,
      staleAfterMin: staleMin(),
      direction: state.direction,
      alternatives: alternativesFor(c),
    });
    drawerBody.scrollTop = 0;
    setShare(
      drawerShare,
      kppUrl(c.corridor, c.slug),
      `КПП ${c.title} — черга онлайн · Kordon Live`,
      shareText(c.title, servedTypes(c), live ? itemsFor(slug) : null, staleMin()),
    );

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
      const camera = {
        center: [c.lon, c.lat] as [number, number],
        zoom: Math.max(map.getZoom(), fly ? 10 : 9),
        padding: isDesktop() ? { top: 0, bottom: 0, left: 0, right: 420 } : { top: 0, bottom: Math.round(h * 0.6), left: 0, right: 0 },
      };
      if (fly) map.flyTo({ ...camera, speed: 1.6, curve: 1.42, essential: true });
      else map.easeTo({ ...camera, duration: 600 });
    }
  }

  /** Re-render the open card with new data, keeping its scroll position (no camera move, no focus change). */
  function rerenderDrawer() {
    if (!state.selected) return;
    const top = drawerBody.scrollTop;
    openDrawer(state.selected, false);
    drawerBody.scrollTop = top;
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
  drawerBody.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-alt-kpp]');
    if (b) focusKpp(b.dataset.altKpp!);
  });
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

  initCopyCoords();
  initShare();

  // Deep link: /?kpp=<slug>
  const initial = new URL(location.href).searchParams.get('kpp');
  if (initial && bySlug.has(initial)) {
    state.selected = initial;
    openDrawer(initial, false);
  }

  // MapLibre (~200 KB gzip of JS + its worker) stays out of the critical path: filters, TOP-3, the list and the
  // card render first; the map loads on the first interaction with its container or when the browser is idle.
  scheduleMapLoad(mapEl, () => {
    if (!hasWebGL()) {
      const p = document.getElementById('map-loading');
      if (p) p.textContent = 'Ваш браузер не підтримує WebGL, тому карта недоступна. Скористайтеся фільтрами та списком КПП нижче.';
      return;
    }
    const p = document.getElementById('map-loading');
    if (p) p.textContent = 'Завантаження карти…';
    loadMap()
      .then(() => {
        if (state.selected && map) {
          const slug = state.selected;
          map.once('load', () => drawerOpen() && openDrawer(slug, true));
        }
      })
      .catch((err) => {
        console.error(err);
        const el = document.getElementById('map-loading');
        if (el) el.textContent = 'Не вдалося завантажити карту. Скористайтеся списком КПП нижче.';
      });
  });
}

/** WebGL is required by MapLibre; without it the page keeps working with the list and filters. */
export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

/** Fallback delay where requestIdleCallback is missing (Safari). */
export const MAP_IDLE_FALLBACK_MS = 1200;

/**
 * Runs `load` once: on the first pointerdown / focus / click / touch inside `el`, or when the browser is idle
 * (requestIdleCallback with a timeout; setTimeout(1200 ms) where it is not supported), whichever comes first.
 */
export function scheduleMapLoad(el: HTMLElement, load: () => void): void {
  let done = false;
  const events = ['pointerdown', 'focusin', 'click', 'touchstart', 'wheel'] as const;
  const run = () => {
    if (done) return;
    done = true;
    events.forEach((e) => el.removeEventListener(e, run));
    load();
  };
  events.forEach((e) => el.addEventListener(e, run, { once: true, passive: true }));
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === 'function') ric(run, { timeout: 4000 });
  else window.setTimeout(run, MAP_IDLE_FALLBACK_MS);
}
