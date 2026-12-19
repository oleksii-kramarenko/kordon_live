// Homepage: MapLibre map, client-side filters, checkpoint drawer and the status column of the list.
// MapLibre is imported dynamically so the static HTML paints first (see CLAUDE.md → «Продуктивність»).
import type { GeoJSONSource, Map as MLMap, MapGeoJSONFeature } from 'maplibre-gl';
import type { HomeData, KppLite, TransportFilter } from '../lib/home-data.ts';
import { fold, matchesQuery, servesTransport } from '../lib/home-data.ts';
import { REGION } from '../lib/regions.ts';
import { renderDrawer, type AlternativesInput } from './drawer.ts';
import { servedTypes } from './queue-render.ts';
import { alternativeCandidates } from '../lib/geo.ts';
import { esc } from '../lib/html.ts';
import { initCopyCoords } from './copy-coords.ts';
import { loadCss } from './map-preview.ts';
import { initShare, kppUrl, setShare, shareText } from './share.ts';
import { loadHistory, type HistoryIndex } from './history-chart.ts';
import { amenitiesFor, loadAmenities, type AmenityLite } from '../lib/amenities.ts';
import {
  DF_LAYERS,
  ZOOM,
  PILL_ABOVE,
  addDualLayer,
  addDutyFreeLayers,
  addRuntimeImages,
  addSidesLayers,
  bothSidesLabel,
  dutyFreeGeoJSON,
  dutyFreePopup,
  setDutyFreeVisible,
  sidePopup,
  sidesGeoJSON,
  twoSided,
} from './map-layers.ts';
import { indexLive, type LiveRow } from '../lib/live.ts';
import { MANUAL_REFRESH_COOLDOWN_MS, liveSignature, startAgoTicker, subscribeLiveStatus } from '../lib/liveStatus.ts';
import { joinUa, staleNote, uncoveredCountries } from '../lib/freshness.ts';
import { basisFor as computeBasis, fasterAlternatives, rankLeast, type Basis } from '../lib/queue.ts';
import {
  DEFAULT_STALE_MIN,
  DIRECTION,
  STATUS,
  VEHICLE_LABEL,
  formatUpdated,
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
const OVERVIEW: [[number, number], [number, number]] = REGION.map.overview;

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
  /** «Duty Free» layer switch (filters panel / mobile bottom sheet). */
  dutyFree: boolean;
  /** Text of the checkpoint search, folded (see `fold`): narrows the map, the list and the counters; «×» clears it. */
  query: string;
}


export function initHome(): void {
  const dataEl = document.getElementById('home-data');
  if (!dataEl?.textContent) return;
  const data = JSON.parse(dataEl.textContent) as HomeData;
  const bySlug = new Map(data.checkpoints.map((c) => [c.slug, c]));

  const state: State = { country: 'all', transport: 'all', direction: 'all', selected: null, dutyFree: true, query: '' };
  const haystack = new Map(
    data.checkpoints.map((c) => [c.slug, ` ${fold([c.name_ua, c.name_neighbor, c.name_neighbor_ua, c.title, c.slug].join(' '))}`]),
  );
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
    renderUpdated();
    if (state.selected && drawerOpen()) rerenderDrawer();
  };
  const subscription = subscribeLiveStatus(
    (d) => {
      live = d;
      liveFailed = false;
      liveIndex.clear();
      indexLive(d).forEach((v, k) => liveIndex.set(k, v));
      document.querySelectorAll('[data-demo-note]').forEach((el) => el.classList.toggle('hidden', !d.demo));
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
    else renderHint(visible()); // the «застаріли понад N хв» figure grows every minute
  });

  // ---------- «Останнє оновлення» + «Оновити дані» ----------
  const updatedEl = document.getElementById('live-updated');
  const reloadBtn = document.getElementById('live-reload') as HTMLButtonElement | null;
  const reloadText = document.getElementById('live-reload-text');
  function renderUpdated() {
    if (!updatedEl) return;
    if (!live) {
      updatedEl.textContent = liveFailed ? 'Не вдалося завантажити дані про черги.' : 'Дані про черги завантажуються…';
      return;
    }
    // Collection time of the file; [data-ago] keeps «… хв тому» current (startAgoTicker).
    updatedEl.dataset.ago = live.generated_at;
    updatedEl.textContent = formatUpdated(live.generated_at);
  }
  reloadBtn?.addEventListener('click', async () => {
    if (reloadBtn.disabled) return;
    reloadBtn.disabled = true;
    if (reloadText) reloadText.textContent = 'Оновлюємо…';
    const result = await subscription.refresh();
    if (reloadText)
      reloadText.textContent =
        result === 'updated' ? 'Оновлено' : result === 'unchanged' ? 'Нових даних ще немає' : result === 'busy' ? 'Оновлюємо…' : 'Не вдалося оновити';
    // Cooldown against request spam: GitHub's CDN refreshes the file at most every few minutes anyway.
    window.setTimeout(() => {
      reloadBtn.disabled = false;
      if (reloadText) reloadText.textContent = 'Оновити дані';
    }, MANUAL_REFRESH_COOLDOWN_MS);
  });

  // ---------- filters ----------
  const form = document.getElementById('filters') as HTMLFormElement;
  // Filters apply on change; Enter must not submit the form (no inline onsubmit: the CSP forbids inline handlers).
  form.addEventListener('submit', (e) => e.preventDefault());
  // ---------- mobile bottom sheet (< md) and TOP-3 dropdown ----------
  const sheetBtn = document.getElementById('filters-open') as HTMLButtonElement | null;
  const backdrop = document.getElementById('sheet-backdrop');
  const top3Btn = document.getElementById('top3-open') as HTMLButtonElement | null;
  const top3Panel = document.getElementById('top3-mobile');
  const mqDesktop = window.matchMedia('(min-width: 768px)');
  const sheetOpen = () => form.dataset.sheet === 'open';
  const top3Open = () => !!top3Panel && !top3Panel.hidden;
  const focusables = () =>
    [...form.querySelectorAll<HTMLElement>('button, input, [href], [tabindex]:not([tabindex="-1"])')].filter(
      (el) => !el.hasAttribute('disabled') && el.offsetParent !== null && !(el instanceof HTMLInputElement && el.type === 'radio' && !el.checked),
    );

  function openSheet() {
    if (mqDesktop.matches || sheetOpen()) return;
    setTop3Mobile(false, false);
    form.dataset.sheet = 'open';
    form.setAttribute('role', 'dialog');
    form.setAttribute('aria-modal', 'true');
    form.setAttribute('aria-labelledby', 'filters-title');
    if (backdrop) backdrop.hidden = false;
    sheetBtn?.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    document.getElementById('filters-close')?.focus({ preventScroll: true });
  }
  /** Closes the mobile sheet; `refocus` returns focus to «Фільтри» (keyboard / close button), not after a map action. */
  function closeSheet(refocus: boolean) {
    if (!sheetOpen()) return;
    form.dataset.sheet = 'closed';
    form.removeAttribute('role');
    form.removeAttribute('aria-modal');
    form.removeAttribute('aria-labelledby');
    if (backdrop) backdrop.hidden = true;
    sheetBtn?.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
    if (refocus) sheetBtn?.focus({ preventScroll: true });
  }
  function setTop3Mobile(open: boolean, refocus: boolean) {
    if (!top3Panel || !top3Btn || top3Open() === open) return;
    top3Panel.hidden = !open;
    top3Btn.setAttribute('aria-expanded', String(open));
    if (open) top3Panel.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    else if (refocus) top3Btn.focus({ preventScroll: true });
  }
  sheetBtn?.addEventListener('click', openSheet);
  backdrop?.addEventListener('click', () => closeSheet(true));
  document.getElementById('filters-close')?.addEventListener('click', () => closeSheet(true));
  document.getElementById('filters-apply')?.addEventListener('click', () => {
    closeSheet(true);
    fitCountry(state.country);
  });
  top3Btn?.addEventListener('click', () => setTop3Mobile(!top3Open(), true));
  document.addEventListener('click', (e) => {
    const t = e.target as Node;
    if (top3Open() && !top3Panel!.contains(t) && !top3Btn!.contains(t)) setTop3Mobile(false, false);
  });
  // Focus stays inside the open sheet (aria-modal): Tab / Shift+Tab wrap around.
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || !sheetOpen()) return;
    const list = focusables();
    if (!list.length) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
    else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
  });
  // Rotating / resizing to desktop: the sheet becomes the floating panel, so drop the modal state.
  mqDesktop.addEventListener('change', () => {
    if (mqDesktop.matches) {
      closeSheet(false);
      setTop3Mobile(false, false);
    }
  });

  const visible = () =>
    data.checkpoints.filter(
      (c) =>
        (state.country === 'all' || c.country === state.country) &&
        servesTransport(c.vehicles, state.transport) &&
        matchesQuery(haystack.get(c.slug)!, state.query),
    );

  // A click on the chip that is already selected does not fire `change`: re-center on that country anyway
  // (e.g. after the user panned away). `click` runs before `change`, so state.country is still the old value.
  form.addEventListener('click', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name !== 'country') return;
    if (t.value === state.country) fitCountry(state.country);
    // Mobile: tapping a border closes the sheet; the map then flies to that border (change → refresh(true)).
    // Keyboard arrows inside the radio group also fire `click`, so only a recent pointer press counts.
    if (!isDesktop() && Date.now() - pointerAt < 800) closeSheet(false);
  });
  let pointerAt = 0;
  form.addEventListener('pointerdown', () => (pointerAt = Date.now()));

  form.addEventListener('change', (e) => {
    if ((e.target as HTMLElement).id === 'kpp-search') return;
    if ((e.target as HTMLElement).id === 'from-country') return; // route-switcher.ts handles it
    if ((e.target as HTMLElement).closest('#region-preview')) return; // draft region preview (route-switcher.ts)
    if ((e.target as HTMLElement).id === 'df-toggle') return setDutyFree((e.target as HTMLInputElement).checked);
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
  const DIR_BASIS = { all: ' в обох напрямках', exit: `, ${REGION.direction.exit.chip}`, entry: `, ${REGION.direction.entry.chip}` } as const;
  const LIST_BASIS = { all: 'найбільша з типів', car: 'легкові', truck: 'вантажні', bus: 'автобуси' } as const;
  const DIR_SHORT = { all: '', exit: `, ${REGION.direction.exit.arrow}`, entry: `, ${REGION.direction.entry.arrow}` } as const;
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
    const legendTitle =
      (state.transport === 'all' ? 'Найбільша черга на КПП' : `Черга: ${typeShort(state.transport)}`) +
      (state.direction === 'all' ? '' : ` · ${DIRECTION[state.direction].arrow}`);
    document.querySelectorAll('[data-legend-title]').forEach((el) => (el.textContent = legendTitle));
    renderSummary();
    renderHint(list);
    const listBasis = `(${LIST_BASIS[state.transport]}${DIR_SHORT[state.direction]})`;
    document.querySelectorAll('[data-list-basis]').forEach((el) => (el.textContent = listBasis));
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
    (map.getSource('sides') as GeoJSONSource | undefined)?.setData(sidesGeoJSON(list, sideStatus, sideSub) as never);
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
    return `<span class="inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-xl px-2 py-0.5 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${statusLabel(b.status, b.kind)}${value}${type}</span>`;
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

  // ---------- mobile summary on the «Фільтри» button ----------
  const COUNTRY_SHORT: Record<string, string> = { all: 'Усі' };
  data.corridors.forEach((c) => (COUNTRY_SHORT[c.country] = c.country));
  const TRANSPORT_SHORT = { all: '', car: 'Легкові', truck: 'Вантажні', bus: 'Автобуси' } as const;
  function renderSummary() {
    const el = document.getElementById('filters-summary');
    if (!el) return;
    const raw = (document.getElementById('kpp-search') as HTMLInputElement | null)?.value.trim() ?? '';
    el.textContent = [
      state.query && raw ? `«${raw}»` : '',
      COUNTRY_SHORT[state.country] ?? state.country,
      TRANSPORT_SHORT[state.transport],
      state.direction === 'all' ? 'усі напрямки' : DIRECTION[state.direction].arrow,
    ]
      .filter(Boolean)
      .join(' · ');
  }

  // ---------- why markers are grey: a stale file, or no open source for this combination ----------
  const COUNTRY_INS: Record<string, string> = { PL: 'Польщею', SK: 'Словаччиною', HU: 'Угорщиною', RO: 'Румунією', MD: 'Молдовою' };
  const TYPE_GEN = { all: 'усіх типів транспорту', car: 'легкових', truck: 'вантажних', bus: 'автобусів' } as const;
  function renderHint(list: KppLite[]) {
    const el = document.getElementById('data-hint');
    if (!el) return;
    const parts: string[] = [];
    if (live && list.length) {
      const bases = list.map((c) => ({ c, b: basisFor(c) }));
      const allGray = bases.every(({ b }) => b.status === 'gray');
      const stale = staleNote(live);
      if (allGray && stale) {
        parts.push(`<p class="font-semibold">${esc(stale.text)}.</p><p class="mt-0.5">Збір даних з офіційних джерел тимчасово не оновлюється. Перевірте офіційні джерела або натисніть «Оновити дані».</p>`);
      } else if (state.direction !== 'all') {
        const countries = uncoveredCountries(
          bases.filter(({ c }) => servesTransport(c.vehicles, state.transport)).map(({ c, b }) => ({ country: c.country, kind: b.kind })),
        );
        if (countries.length) {
          const other = state.direction === 'exit' ? 'entry' : 'exit';
          parts.push(
            `<p>Для ${TYPE_GEN[state.transport]} у напрямку <b class="num">${DIRECTION[state.direction].arrow}</b> на кордонах з ${joinUa(countries.map((x) => COUNTRY_INS[x] ?? x))} офіційні джерела не публікують відкритих даних, тому ці КПП сірі. Це не означає, що черги немає.</p>
            <p class="mt-1 flex flex-wrap gap-1.5">
              <button type="button" data-set-direction="${other}" class="tap inline-flex items-center rounded-lg bg-white px-2.5 text-xs font-semibold text-accent ring-1 ring-amber-200 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-accent"><span class="num">Показати ${DIRECTION[other].arrow}</span></button>
              <button type="button" data-set-direction="all" class="tap inline-flex items-center rounded-lg bg-white px-2.5 text-xs font-semibold text-accent ring-1 ring-amber-200 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-accent">Усі напрямки</button>
            </p>`,
          );
        }
      } else if (allGray) {
        parts.push('<p>Для обраних фільтрів зараз немає свіжих або однозначних офіційних даних. Перевірте офіційні джерела на сторінці КПП.</p>');
      }
    }
    el.innerHTML = parts.join('');
    el.hidden = parts.length === 0;
  }
  document.getElementById('data-hint')?.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-set-direction]');
    if (!b) return;
    const value = b.dataset.setDirection!;
    const radio = form.querySelector<HTMLInputElement>(`input[name=direction][value="${value}"]`);
    if (!radio) return;
    radio.checked = true;
    form.dispatchEvent(new Event('change', { bubbles: true }));
    radio.focus({ preventScroll: true });
  });

  // ---------- «Найменша черга зараз» ----------
  function renderTop3(list: KppLite[]) {
    document.querySelectorAll('[data-top3-basis]').forEach((el) => (el.textContent = TOP3_BASIS[state.transport] + DIR_SHORT[state.direction]));
    document.querySelectorAll<HTMLElement>('[data-top3-list]').forEach((el) => (el.innerHTML = top3Html(list)));
  }
  function top3Html(list: KppLite[]): string {
    if (!live) return `<li class="px-3 py-2.5 text-sm text-ink-muted">${liveFailed ? 'Немає даних про черги.' : 'Завантаження…'}</li>`;
    // Only usable values: unknown, stale, no_data and error are never «the shortest queue».
    const ranked = rankLeast(list.map((c) => ({ c, basis: basisFor(c) })), 3).map(({ c, basis }) => ({ c, b: basis }));
    if (!ranked.length) return '<li class="px-3 py-2.5 text-sm text-ink-muted">Немає свіжих даних для обраних фільтрів.</li>';
    return ranked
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
  document.querySelectorAll<HTMLElement>('[data-top3-list]').forEach((el) =>
    el.addEventListener('click', (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-top-kpp]');
      if (!b) return;
      setTop3Mobile(false, false);
      focusKpp(b.dataset.topKpp!);
    }),
  );
  // Open the TOP-3 by default where there is room for it.
  if (window.matchMedia('(min-width: 768px) and (min-height: 700px)').matches) {
    (document.getElementById('top3') as HTMLDetailsElement | null)?.setAttribute('open', '');
  }

  /** Fly to a checkpoint and open its card; resets filters that would hide it. */
  function focusKpp(slug: string) {
    const c = bySlug.get(slug);
    if (!c) return;
    if (!visible().includes(c)) {
      if (state.query && !matchesQuery(haystack.get(c.slug)!, state.query)) clearSearch(false);
      state.country = 'all';
      state.transport = 'all';
      state.direction = 'all';
      form.querySelectorAll<HTMLInputElement>('input[type=radio]').forEach((r) => (r.checked = r.value === 'all'));
      refresh(false);
    }
    openDrawer(slug, true, true);
  }

  // ---------- quick search ----------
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
          .filter(({ h }) => matchesQuery(h, q))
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

  const clearBtn = document.getElementById('kpp-search-clear') as HTMLButtonElement | null;
  /** The search narrows the map, the list, the counters and the TOP-3 (not the open card). */
  function setQuery(raw: string) {
    if (clearBtn) clearBtn.hidden = raw.length === 0;
    const q = fold(raw);
    if (q === state.query) return;
    state.query = q;
    refresh(false);
  }
  /** «×»: empty field, no search filter, suggestions closed; `refocus` puts the caret back into the field. */
  function clearSearch(refocus: boolean) {
    if (!searchInput) return;
    searchInput.value = '';
    matches = [];
    active = -1;
    if (searchList) searchList.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.setAttribute('aria-activedescendant', '');
    setQuery('');
    if (refocus) searchInput.focus({ preventScroll: true });
  }
  clearBtn?.addEventListener('click', () => clearSearch(true));

  function pickSearch(c: KppLite | undefined) {
    if (!c || !searchInput || !searchList) return;
    searchInput.value = c.title;
    setQuery(c.title);
    searchList.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.blur(); // hide the mobile keyboard so the card is visible
    closeSheet(false);
    focusKpp(c.slug);
  }

  if (searchInput && searchList) {
    searchInput.addEventListener('input', () => {
      renderSearch();
      setQuery(searchInput.value);
    });
    // A value restored by the browser (back / forward cache) still filters.
    if (searchInput.value) setQuery(searchInput.value);
    searchInput.addEventListener('focus', () => searchInput.value && renderSearch());
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') (e.preventDefault(), setActive(active + 1));
      else if (e.key === 'ArrowUp') (e.preventDefault(), setActive(active - 1));
      else if (e.key === 'Enter') (e.preventDefault(), pickSearch(matches[Math.max(active, 0)]));
      else if (e.key === 'Escape' && !searchList.hidden) {
        e.stopPropagation();
        searchList.hidden = true;
        searchInput.setAttribute('aria-expanded', 'false');
      }
    });
    searchInput.addEventListener('blur', () => window.setTimeout(() => (searchList.hidden = true), 150));
    // mousedown keeps focus in the input, so blur does not hide the list before the click lands.
    searchList.addEventListener('mousedown', (e) => e.preventDefault());
    searchList.addEventListener('click', (e) => {
      const li = (e.target as Element).closest<HTMLElement>('[data-search-kpp]');
      if (li) pickSearch(bySlug.get(li.dataset.searchKpp!));
    });
  }

  /** Status ring of the exact side pins: the crossing's status for the filters in focus. */
  const sideStatus = (slug: string) => {
    const c = bySlug.get(slug);
    return c ? basisFor(c).status : 'gray';
  };
  /** Queue text on the connector of the side pins: the same value as the crossing's pill. */
  const sideSub = (slug: string) => {
    const c = bySlug.get(slug);
    if (!c) return '';
    const { item, kind } = basisFor(c);
    return item && isUsableKind(kind) ? formatWaitFor(item, kind) : live ? 'немає свіжих даних' : '';
  };
  const sidesOf = (slug: string) => bySlug.get(slug)?.sides;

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
            // Corridor zoom: «Косино — Barabás» / «4 год · DF»; crossing zoom without exact sides: «UA: … ↔ HU: …».
            pill_title: twoSided(c),
            pill_both: bothSidesLabel(c),
            pill_sub: `${item && isUsableKind(kind) ? formatWaitFor(item, kind) : live ? 'немає свіжих даних' : '…'}${dfSlugs.has(c.slug) ? ' · DF' : ''}`,
            sided: c.sides ? 1 : 0,
            country: c.country,
          },
        };
      }),
    };
  }

  // ---------- Duty Free (OpenStreetMap, public/data/osm_amenities.json) ----------
  let amenities: AmenityLite[] = [];
  let dfSlugs = new Set<string>();
  let amenitiesRequested = false;
  const dfNote = document.getElementById('df-note');
  function requestAmenities() {
    if (amenitiesRequested) return;
    amenitiesRequested = true;
    void loadAmenities().then((list) => {
      amenities = list;
      dfSlugs = new Set(list.map((a) => a.slug));
      if (dfNote) dfNote.textContent = list.length ? `Зон з OpenStreetMap: ${list.length}` : 'Зон Duty Free з OpenStreetMap поки немає';
      if (map?.isStyleLoaded()) {
        addDutyFreeLayers(map, dutyFreeGeoJSON(list, sidesOf) as never, state.dutyFree);
        refresh(false);
      }
      if (state.selected && drawerOpen()) rerenderDrawer();
    });
  }
  function setDutyFree(on: boolean) {
    state.dutyFree = on;
    if (map) setDutyFreeVisible(map, on);
  }

  // ---------- map ----------
  const mapEl = document.getElementById('map')!;
  const isDesktop = () => mqDesktop.matches;
  const drawerOpen = () => document.getElementById('drawer')?.dataset.state === 'open';
  /**
   * Mobile (< md): only the 48 px bar sits over the map (the filters are a closed bottom sheet), so compact padding
   * keeps the whole western border (Poland → Moldova) centred on a 390×844 screen; the bottom 72 px keep markers
   * clear of «Список КПП ↓» and the zoom buttons. Desktop: room for the floating panel on the left / drawer on the right.
   */
  const MOBILE_PADDING = { top: 72, bottom: 72, left: 20, right: 20 };
  const basePadding = () => {
    if (!isDesktop()) return { ...MOBILE_PADDING, bottom: drawerOpen() ? Math.round(mapEl.clientHeight * 0.62) : MOBILE_PADDING.bottom };
    const panel = form.getBoundingClientRect();
    return { top: 40, bottom: 40, left: Math.min(panel.width + 40, 460), right: drawerOpen() ? 460 : 60 };
  };

  /**
   * Padding for fitBounds on chip clicks. Desktop: at least { top: 96, bottom: 48, left: 48, right: 48 } so markers
   * never sit under the filter panel, more where the panel / drawer cover the map. Mobile: basePadding as is.
   */
  const FIT_MIN_PADDING = { top: 96, bottom: 48, left: 48, right: 48 };
  const fitPadding = () => {
    const p = basePadding();
    if (!isDesktop()) return p;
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
      maxBounds: REGION.map.max_bounds,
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
        // Overview (< 8.5): clusters and status markers; from the corridor zoom every crossing is its own pill.
        clusterMaxZoom: 8,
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
        maxzoom: ZOOM.pills,
        filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'slug'], '']],
        paint: { 'circle-radius': 19, 'circle-color': 'rgba(3,105,161,0.18)', 'circle-stroke-width': 2, 'circle-stroke-color': '#0369A1' },
      });
      addRuntimeImages(m);
      m.addLayer({
        id: 'kpp-shadow',
        type: 'circle',
        source: SRC,
        maxzoom: ZOOM.pills,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': 'rgba(15,23,42,0.35)',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 11, 10, 15],
          'circle-blur': 0.8,
          'circle-translate': [0, 1.5],
        },
      });
      m.addLayer({
        id: 'kpp',
        type: 'circle',
        source: SRC,
        maxzoom: ZOOM.pills,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': ['match', ['get', 'status'], 'green', STATUS.green.color, 'yellow', STATUS.yellow.color, 'red', STATUS.red.color, STATUS.gray.color],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 9, 10, 13],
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
        maxzoom: ZOOM.pills,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 12,
          // The label moves to a free side instead of overlapping a neighbour; dropped (not the marker) when there is no room.
          'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
          'text-radial-offset': 1.1,
          'text-optional': true,
          'symbol-sort-key': ['-', 3, ['get', 'sev']],
        },
        paint: { 'text-color': '#0F172A', 'text-halo-color': '#FFFFFF', 'text-halo-width': 1.6 },
      });

      // Corridor zoom (8.5–11) and crossing zoom (≥ 11): a pill card per crossing — status dot, both names, the queue.
      const pillLayout = (text: unknown) => ({
        'icon-image': ['concat', 'pill-', ['get', 'status']],
        'icon-text-fit': 'both',
        'text-field': text,
        'text-font': ['Noto Sans Bold'],
        'text-size': 12,
        'text-max-width': 16,
        'text-line-height': 1.2,
        'text-justify': 'left',
        'symbol-sort-key': ['-', 3, ['get', 'sev']],
      });
      const pillText = (title: string) => [
        'format',
        ['get', title],
        {},
        '\n',
        {},
        ['get', 'pill_sub'],
        { 'font-scale': 0.88, 'text-font': ['literal', ['Noto Sans Regular']], 'text-color': '#334155' },
      ];
      // Corridor zoom (8.5–11): one pill per crossing, «Косино — Barabás» + queue, centred on the point.
      m.addLayer({
        id: 'kpp-pill',
        type: 'symbol',
        source: SRC,
        minzoom: ZOOM.pills,
        maxzoom: ZOOM.crossing,
        filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'sided'], 0]],
        layout: pillLayout(pillText('pill_title')) as never,
        paint: { 'text-color': '#0F172A' },
      });
      // Crossing zoom (≥ 11) with one real point: the «UA | HU» badge at the point, the pill with
      // «UA: Косино ↔ HU: Barabás» + queue just above it.
      addDualLayer(m, SRC, 'kpp-dual');
      m.addLayer({
        id: 'kpp-pill-dual',
        type: 'symbol',
        source: SRC,
        minzoom: ZOOM.crossing,
        filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'sided'], 0]],
        layout: { ...pillLayout(pillText('pill_both')), ...PILL_ABOVE } as never,
        paint: { 'text-color': '#0F172A' },
      });
      // With exact posts of both sides the pill stays until the posts are far enough apart on screen (zoom 13.5),
      // then gives way to the two pins; from the crossing zoom it names both sides.
      m.addLayer({
        id: 'kpp-pill-sided',
        type: 'symbol',
        source: SRC,
        minzoom: ZOOM.pills,
        maxzoom: ZOOM.sides,
        filter: ['all', ['!', ['has', 'point_count']], ['==', ['get', 'sided'], 1]],
        layout: pillLayout(['step', ['zoom'], pillText('pill_title'), ZOOM.crossing, pillText('pill_both')]) as never,
        paint: { 'text-color': '#0F172A' },
      });
      addSidesLayers(m, sidesGeoJSON(visible(), sideStatus, sideSub) as never);
      if (amenitiesRequested && amenities.length) addDutyFreeLayers(m, dutyFreeGeoJSON(amenities, sidesOf) as never, state.dutyFree);
      requestAmenities();

      // Generous hit area: a 44 px box around the tap point.
      const KPP_LAYERS = ['kpp', 'clusters', 'kpp-pill', 'kpp-pill-dual', 'kpp-dual', 'kpp-pill-sided', 'side-mid'];
      const popup = new ml.Popup({ closeButton: true, maxWidth: '260px', offset: 12 });
      m.on('click', (e) => {
        const box: [[number, number], [number, number]] = [
          [e.point.x - 22, e.point.y - 22],
          [e.point.x + 22, e.point.y + 22],
        ];
        // Exact side posts and Duty Free first: a popup with coordinates / route or the OSM details.
        const extra = m.queryRenderedFeatures(box, { layers: ['side-pin', ...DF_LAYERS].filter((id) => m.getLayer(id)) });
        if (extra.length) {
          const f = extra[0];
          const at = f.geometry.type === 'Point' ? ((f.geometry as PointGeometry).coordinates as [number, number]) : e.lngLat;
          popup.setLngLat(at).setDOMContent(f.layer.id === 'side-pin' ? sidePopup(f.properties) : dutyFreePopup(f.properties)).addTo(m);
          return;
        }
        const feats = m.queryRenderedFeatures(box, { layers: KPP_LAYERS });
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
          { layers: [...KPP_LAYERS, 'side-pin', ...DF_LAYERS].filter((id) => m.getLayer(id)) },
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
    // Same corridor, plus crossings into a neighbouring country within 80 km (labelled in the card).
    const candidates = alternativeCandidates(c, data.checkpoints, (x) => x.corridor).map(({ kpp, km }) => ({ kpp, km, row: itemsFor(kpp.slug) }));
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
  // 24-hour history for the sparklines: fetched once, when a card is opened for the first time.
  let queueHistory: HistoryIndex | null = null;
  let historyRequested = false;
  const requestHistory = () => {
    if (historyRequested) return;
    historyRequested = true;
    void loadHistory().then((h) => {
      queueHistory = h;
      if (h && state.selected && drawerOpen()) rerenderDrawer();
    });
  };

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
      history: queueHistory,
      amenities: amenitiesFor(amenities, slug),
    });
    requestHistory();
    requestAmenities();
    drawerBody.scrollTop = 0;
    setShare(
      drawerShare,
      kppUrl(c.corridor, c.slug),
      `КПП ${c.title} — черга онлайн · Kordon Live`,
      shareText(c.title, servedTypes(c), live ? itemsFor(slug) : null, staleMin(), { countryUa: corridor.country_ua }),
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
        // Desktop: keep the crossing clear of the floating filter panel on the left and the card on the right.
        padding: isDesktop()
          ? { top: 0, bottom: 0, left: Math.min(form.getBoundingClientRect().width + 40, 620), right: 420 }
          : { top: 0, bottom: Math.round(h * 0.6), left: 0, right: 0 },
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
  // Escape closes the top-most layer only: the mobile filter sheet, then the TOP-3 dropdown, then the card.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (sheetOpen()) closeSheet(true);
    else if (top3Open()) setTop3Mobile(false, true);
    else closeDrawer();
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
