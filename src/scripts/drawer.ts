// HTML for the checkpoint drawer: four separate cards (CLAUDE.md → «Картка КПП — 4 чітко розділені блоки»).
import type { CorridorLite, KppLite } from '../lib/home-data.ts';
import { UNVERIFIED_NOTE, UNVERIFIED_TITLE, hoursLabel } from '../lib/home-data.ts';
import { CPA_DISCLOSURE, GREEN_CARD, VIGNETTE, cpaLinkAttrs, kyivToday, partnerSlotHtml, type CpaKey } from '../lib/partners.ts';
import { esc } from '../lib/html.ts';
import { copyButtonHtml } from './copy-coords.ts';
import { ECHERHA_URL, echerhaFor } from '../lib/echerha.ts';
import type { LiveRow } from '../lib/live.ts';
import { itemsFor, type AltResult } from '../lib/queue.ts';
import { TREND, agoHtml, lanesHtml, servedTypes } from './queue-render.ts';
import { historyKey, sparklineSvg, type HistoryIndex } from './history-chart.ts';
import { OSM_ATTRIBUTION, OSM_NOTE, distanceText, sideText, type AmenityLite } from '../lib/amenities.ts';
import { CROSS_CORRIDOR_RADIUS_KM } from '../lib/geo.ts';

/** Shown next to an alternative that leads into another country. */
export const CROSS_BORDER_NOTE =
  'Альтернатива веде в іншу країну: перевірте документи, страховку (Зелена картка), віньєтку й маршрут після кордону.';
import {
  DIRECTION,
  STATUS,
  VEHICLE_LABEL,
  classifyWait,
  directionBadge,
  formatKyivDateTime,
  formatWaitCompact,
  formatWaitFor,
  isUsableKind,
  sortWait,
  sourceUrl,
  splitWait,
  statusLabel,
  statusOfKind,
  type Direction,
  type DirectionFilter,
  type LiveData,
  type LiveItem,
  type VehicleType,
  type WaitKind,
} from '../lib/status.ts';

export interface DrawerInput {
  kpp: KppLite;
  corridor: CorridorLite;
  /** Live items of this checkpoint, by vehicle type and direction. */
  items: LiveRow;
  live: LiveData | null;
  liveFailed: boolean;
  staleAfterMin: number;
  /** Direction filter of the home page; «all» (default) shows every direction the sources publish. */
  direction?: DirectionFilter;
  /** «Швидші альтернативи поруч» (home drawer only). */
  alternatives?: AlternativesInput;
  /** 24-hour history (public/data/queue_history.json); sparklines appear in the trend block once it has loaded. */
  history?: HistoryIndex | null;
  /** Duty Free zones near this checkpoint (public/data/osm_amenities.json); the block is left out when empty. */
  amenities?: AmenityLite[];
}

export type Alternative = AltResult<KppLite>;

export interface AlternativesInput {
  type: VehicleType;
  direction: Direction;
  /** Wait at the selected checkpoint for `type` + `direction` (sortWait), null when it has no usable value. */
  currentWait: number | null;
  list: Alternative[];
}

export { agoHtml, servedTypes };

/** One row of blocks 2–3: a vehicle type in one direction (item undefined → that combination has no data). */
interface QueueRow {
  type: VehicleType;
  direction: Direction | null;
  item?: LiveItem;
}

/** Rows for the served types: one per direction with data (filtered), or one «no data» row per type. */
export function queueRows(input: Pick<DrawerInput, 'kpp' | 'items' | 'direction'>): QueueRow[] {
  const dir = input.direction ?? 'all';
  return servedTypes(input.kpp).flatMap((t): QueueRow[] => {
    const list = itemsFor(input.items, t, dir);
    return list.length ? list.map((item) => ({ type: t, direction: item.direction, item })) : [{ type: t, direction: dir === 'all' ? null : dir }];
  });
}

const rowTitle = (r: QueueRow) =>
  `${VEHICLE_LABEL[r.type]}${r.direction ? ` <span class="num text-xs font-normal text-ink-muted">· ${DIRECTION[r.direction].arrow}</span>` : ''}`;

const card = (title: string, body: string, extra = '') =>
  `<section class="rounded-xl border border-line bg-surface p-4 ${extra}"><h3 class="text-sm font-bold tracking-wide text-brand uppercase">${title}</h3>${body}</section>`;

const btn =
  'tap flex w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

const ECHERHA = ECHERHA_URL;

/** «Перевірити / Записатися в єЧергу» for checkpoints where the electronic queue operates; '' elsewhere. */
export function echerhaButtonHtml(slug: string, cls: string): string {
  const types = echerhaFor(slug);
  if (!types) return '';
  return `<a href="${ECHERHA}" target="_blank" rel="noopener noreferrer" data-event="click_echerha" class="${cls}">
      <span aria-hidden="true">🎫</span> Перевірити / Записатися в єЧергу <span aria-hidden="true">↗</span></a>
    <p class="mt-1 text-xs text-ink-muted">Електронна черга на цьому КПП діє для ${types}.</p>`;
}

/**
 * Two route buttons when the exact posts of both sides are known (side_a / side_b); '' otherwise — the card then keeps
 * the single route to the checkpoint coordinates (never a guessed second point).
 */
export function sideRoutesHtml(k: Pick<KppLite, 'sides' | 'country'>, cls: string): string {
  const s = k.sides;
  if (!s) return '';
  // Google Maps (with the post's name and coordinates) + a Waze button of its own for each side: a driver heading to
  // the far post can start the right navigator in one tap.
  const btnFor = (side: NonNullable<KppLite['sides']>['a'], code: string) =>
    `<div class="flex gap-2" data-side="${code}"><a href="https://www.google.com/maps/dir/?api=1&destination=${side.lat},${side.lon}" target="_blank" rel="noopener noreferrer" data-event="click_route" class="${cls} min-w-0 flex-1 py-2">
      <span class="min-w-0 flex-1 text-left"><span class="block">Маршрут на бік ${code} <span aria-hidden="true" class="text-ink-muted">↗</span></span><span class="block truncate text-xs font-normal text-ink-muted">${esc(side.local ?? side.name)}</span><span class="num block text-xs font-normal text-ink-muted">${side.lat.toFixed(5)}, ${side.lon.toFixed(5)}</span></span></a>
      <a href="https://waze.com/ul?ll=${side.lat},${side.lon}&navigate=yes" target="_blank" rel="noopener noreferrer" data-event="click_route" aria-label="Waze: бік ${code}"
        class="tap inline-flex shrink-0 items-center justify-center rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink hover:border-accent hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Waze</a></div>`;
  return `<div class="mt-2 grid gap-2 sm:grid-cols-2" data-side-routes>${btnFor(s.a, 'UA')}${btnFor(s.b, k.country)}</div>
    <p class="mt-1 text-xs text-ink-muted">Точні пости обох боків: ${OSM_ATTRIBUTION}${s.m ? `, між ними ≈ <span class="num">${s.m} м</span>` : ''}. Уточнюйте на місці.</p>`;
}

/**
 * «Зони Duty Free поруч»: name, side of the border (and whether it was taken from the nearest post), distance, hours
 * and a route link to the zone; nearest first. '' when OSM has none (the card stays uncluttered).
 */
export function dutyFreeHtml(list: AmenityLite[] | undefined): string {
  if (!list?.length) return '';
  const rows = [...list]
    .sort((a, b) => (a.distance_m ?? 1e9) - (b.distance_m ?? 1e9))
    .map((a) => {
      const meta = [sideText(a), distanceText(a.distance_m), a.hours ? `графік: ${esc(a.hours)}` : '', a.geometry ? 'зона на карті' : '']
        .filter(Boolean)
        .join(' · ');
      return `<li class="flex items-start gap-2 py-1.5"><span class="mt-0.5 rounded bg-[#4338CA] px-1 text-[11px] leading-4 font-bold text-white" aria-hidden="true">DF</span>
        <span class="min-w-0 flex-1 text-sm"><span class="block font-semibold text-ink">${esc(a.name ?? 'Duty Free')}</span>
        <span class="num block text-xs text-ink-muted">${meta}</span></span>
        <a href="https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lon}" target="_blank" rel="noopener noreferrer" data-event="click_route"
          class="tap inline-flex shrink-0 items-center justify-center rounded-lg px-2 text-xs font-semibold text-accent underline" aria-label="Маршрут до ${esc(a.name ?? 'Duty Free')}">Маршрут ↗</a></li>`;
    })
    .join('');
  return `<div data-duty-free><h4 class="mt-5 text-sm font-semibold text-ink">Зони Duty Free поруч</h4>
    <ul class="mt-1 divide-y divide-line">${rows}</ul>
    <p class="mt-1 text-xs text-ink-muted">${OSM_NOTE}. ${OSM_ATTRIBUTION}.</p></div>`;
}

// ---------- Block 1 ----------
function passport(k: KppLite, corridor: CorridorLite): string {
  const v = k.vehicles;
  const badges: [boolean, string][] = [
    [v.car, 'Легкові'],
    [v.bus, 'Автобуси'],
    [v.truck_under_7_5t, 'Вантажні до 7,5 т'],
    [v.truck_over_7_5t, 'Вантажні понад 7,5 т'],
    [v.pedestrian, 'Пішоходи'],
  ];
  const yes = badges.filter(([ok]) => ok);
  const no = badges.filter(([ok]) => !ok);
  const coords = `${k.lat.toFixed(5)}, ${k.lon.toFixed(5)}`;
  const gmaps = `https://www.google.com/maps/dir/?api=1&destination=${k.lat},${k.lon}`;
  const waze = `https://waze.com/ul?ll=${k.lat},${k.lon}&navigate=yes`;

  return card(
    'Паспорт переходу',
    `
    <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
      <dt class="text-ink-muted">Україна</dt><dd class="font-semibold text-ink">${esc(k.name_ua)}</dd>
      <dt class="text-ink-muted">${esc(corridor.country_ua)}</dt>
      <dd class="font-semibold text-ink">${esc(k.name_neighbor)}${k.name_neighbor_ua !== k.name_neighbor ? ` <span class="font-normal text-ink-muted">(${esc(k.name_neighbor_ua)})</span>` : ''}</dd>
      <dt class="text-ink-muted">Графік</dt>
      <dd class="num font-semibold text-ink">${hoursLabel(k.hours)}</dd>
      <dt class="text-ink-muted">Координати</dt><dd class="num text-ink">${coords}</dd>
    </dl>
    <p class="mt-3 text-xs font-semibold text-ink-muted">Дозволений транспорт</p>
    <ul class="mt-1.5 flex flex-wrap gap-1.5">
      ${yes.map(([, l]) => `<li class="rounded-full bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-900 ring-1 ring-sky-200 ring-inset">✓ ${l}</li>`).join('')}
    </ul>
    ${no.length ? `<p class="mt-2 text-xs text-ink-muted">Не обслуговує: ${no.map(([, l]) => l.toLowerCase()).join(', ')}.</p>` : ''}
    ${k.notes ? `<p class="mt-2 text-xs text-ink-muted">Примітка: ${esc(k.notes)}</p>` : ''}
    ${k.unverified ? `<p class="mt-2 inline-block rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 ring-1 ring-amber-200 ring-inset" title="${UNVERIFIED_TITLE}">${UNVERIFIED_NOTE}</p>` : ''}
    <div class="mt-4 grid grid-cols-2 gap-2">
      <a href="${gmaps}" target="_blank" rel="noopener noreferrer" data-event="click_route" class="${btn} col-span-2 bg-accent text-white hover:bg-sky-800">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21.7 11.3l-9-9a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/></svg>
        Маршрут у Google Maps
      </a>
      <a href="${waze}" target="_blank" rel="noopener noreferrer" data-event="click_route" class="${btn} border border-line bg-white text-ink hover:bg-slate-50">Waze</a>
      ${copyButtonHtml(k.lat, k.lon, `${btn} border border-line bg-white text-ink hover:bg-slate-50`)}
    </div>
    ${sideRoutesHtml(k, `${btn} justify-start border border-line bg-white text-ink hover:border-accent hover:bg-sky-50`)}
    ${echerhaButtonHtml(k.slug, `${btn} mt-2 border-2 border-accent bg-sky-50 text-accent hover:bg-sky-100`)}`,
  );
}

// ---------- Block 2 ----------
function waitFigure(min: number, kind: WaitKind): string {
  const big = (n: number | string) => `<span class="num text-3xl font-bold tracking-tight text-ink">${n}</span>`;
  if (kind === 'under_one_hour') return `${big('&lt; 1')} <span class="text-sm text-ink-muted">год</span>`;
  const { h, m } = splitWait(min);
  return h ? `${big(h)} <span class="text-sm text-ink-muted">год</span> ${big(m)} <span class="text-sm text-ink-muted">хв</span>` : `${big(m)} <span class="text-sm text-ink-muted">хв</span>`;
}

const KIND_NOTE: Partial<Record<WaitKind, string>> = {
  under_one_hour: 'Джерело публікує час цілими годинами: «0 год» означає менше години, а не відсутність черги.',
  confirmed_zero: 'Джерело явно повідомляє про відсутність очікування.',
};

export function officialQueueBody(input: DrawerInput): string {
  const { live, liveFailed, staleAfterMin } = input;
  const demo = live?.demo ? ' • <span class="font-semibold text-amber-800">Демо-дані</span>' : '';

  if (!live) {
    return `<p class="mt-3 inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS.gray.badge}">${liveFailed ? 'Немає свіжих даних' : 'Завантаження…'}</p>
       <p class="mt-3 text-xs text-ink-muted">Джерела: <a class="text-accent underline" href="${ECHERHA}" target="_blank" rel="noopener noreferrer">єЧерга</a> та прикордонні служби суміжних країн</p>`;
  }

  const opts = { staleAfterMin, sources: live.sources };
  const rows = queueRows(input)
    .map((r) => {
      const item = r.item;
      const kind = classifyWait(item, opts);
      const s = statusOfKind(item, kind);
      const st = STATUS[s];
      const head = `<div class="flex items-center justify-between gap-2">
          <span class="text-sm font-semibold text-ink">${rowTitle(r)}</span>
          <span class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${statusLabel(s, kind)}</span>
        </div>`;
      const sourceLine = (withTime: boolean) =>
        item
          ? `<p class="mt-1 text-xs text-ink-muted">Джерело: <a class="text-accent underline" href="${sourceUrl(item.source_name)}" target="_blank" rel="noopener noreferrer">${esc(item.source_name)}</a>${withTime ? ` • <span class="num">${agoHtml(item.updated_at)}</span>` : ''}${demo}</p>`
          : '';
      if (!item || kind === 'stale' || kind === 'error' || kind === 'no_data') {
        const dirText = r.direction ? ` у напрямку ${DIRECTION[r.direction].arrow}` : '';
        const since = item
          ? `Дані не оновлювалися з <span class="num">${formatKyivDateTime(item.updated_at)}</span>.${kind === 'error' ? ' Джерело зараз повертає помилку.' : ''} Перевірте офіційне джерело.`
          : `Офіційне джерело не публікує дані для цього типу транспорту${dirText}.`;
        return `<li class="py-3">${head}<p class="mt-1.5 text-sm text-ink-muted">${since}</p>
          ${item ? `<p class="mt-1">${directionBadge(item.direction)}</p>${sourceLine(false)}` : ''}</li>`;
      }
      if (kind === 'unknown') {
        const cnt = item.official_vehicles_cnt;
        return `<li class="py-3">${head}
          <p class="mt-1.5 text-sm text-ink-muted">Джерело показує ${cnt === null ? '' : `<span class="num font-semibold text-ink">${cnt}</span> авто і `}<span class="num font-semibold text-ink">0</span> хв очікування. Таке значення неоднозначне (воно не означає, що черги немає), тому ми не показуємо його як «0 хв». Перевірте офіційне джерело.</p>
          <p class="mt-2">${directionBadge(item.direction)}</p>${lanesHtml(item, r.type)}${sourceLine(true)}</li>`;
      }
      const note = KIND_NOTE[kind];
      return `<li class="py-3">${head}
        <div class="mt-2 grid grid-cols-2 gap-3">
          <div><p class="text-xs text-ink-muted">Час очікування</p><p class="mt-0.5 leading-none">${waitFigure(item.official_wait_min as number, kind)}</p></div>
          <div><p class="text-xs text-ink-muted">Авто в черзі</p><p class="mt-0.5 leading-none">${
            item.official_vehicles_cnt === null
              ? '<span class="num text-3xl font-bold tracking-tight text-ink-muted">—</span> <span class="text-sm text-ink-muted">не публікується</span>'
              : `<span class="num text-3xl font-bold tracking-tight text-ink">${item.official_vehicles_cnt}</span> <span class="text-sm text-ink-muted">авто</span>`
          }</p></div>
        </div>
        ${note ? `<p class="mt-2 text-xs text-ink-muted">${note}</p>` : ''}
        ${lanesHtml(item, r.type)}
        <p class="mt-2.5">${directionBadge(item.direction)}</p>
        ${sourceLine(true)}
      </li>`;
    })
    .join('');

  return `<ul class="mt-1 divide-y divide-line">${rows}</ul>`;
}

const officialQueue = (input: DrawerInput) => card('Офіційна черга', officialQueueBody(input));

// ---------- «Швидші альтернативи поруч» (between blocks 2 and 3; home drawer only) ----------
const TYPE_GEN: Record<VehicleType, string> = { car: 'легкових', truck: 'вантажних', bus: 'автобусів' };

function alternatives(input: DrawerInput): string {
  const a = input.alternatives;
  if (!input.live || !a) return '';
  const cross = a.list.some(({ kpp }) => kpp.corridor !== input.kpp.corridor);
  const rows = a.list
    .map(({ kpp, km, item, kind }) => {
      const s = statusOfKind(item, kind);
      const st = STATUS[s];
      const gain = a.currentWait !== null && kind === 'measured' ? a.currentWait - sortWait(item, kind) : 0;
      const other = kpp.corridor !== input.kpp.corridor ? ` · <span class="font-semibold text-amber-900">інша країна: ${esc(kpp.country)}</span>` : '';
      return `<li><button type="button" data-alt-kpp="${esc(kpp.slug)}" class="tap flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-sky-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          <span class="size-2.5 shrink-0 rounded-full" style="background:${st.color}" aria-hidden="true"></span>
          <span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold text-ink">${esc(kpp.title)}</span>
            <span class="block text-xs text-ink-muted"><span class="num">${Math.round(km)} км</span>${other} · ${statusLabel(s, kind)}${gain > 0 ? ` · <span class="num font-semibold text-emerald-700">на ${formatWaitCompact(gain)} швидше</span>` : ''}</span></span>
          <span class="num shrink-0 text-right text-sm font-bold text-ink">${formatWaitFor(item, kind)}</span>
          <span class="shrink-0 text-accent" aria-hidden="true">➜</span>
        </button></li>`;
    })
    .join('');
  const sub = `Для ${TYPE_GEN[a.type]}, напрямок ${DIRECTION[a.direction].arrow}, той самий коридор і сусідні кордони до ${CROSS_CORRIDOR_RADIUS_KM} км${a.currentWait === null ? ' (на цьому КПП немає свіжих даних для цієї комбінації)' : ''}.`;
  const docs = cross ? `<p class="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-900 ring-1 ring-amber-200 ring-inset">${CROSS_BORDER_NOTE}</p>` : '';
  return card(
    'Швидші альтернативи поруч',
    `<p class="mt-1 text-xs text-ink-muted">${sub}</p>
     ${rows ? `<ul class="mt-2 -mx-2">${rows}</ul>${docs}` : `<p class="mt-2 text-sm text-ink-muted">Поруч немає КПП з меншою чергою.</p>`}`,
    'py-3',
  );
}

// ---------- Block 3 ----------
export function trendBody(input: DrawerInput): string {
  const { live, staleAfterMin } = input;

  const rows = live
    ? queueRows(input)
        .map((r) => {
          const item = r.item;
          const kind = classifyWait(item, { staleAfterMin, sources: live.sources });
          if (!item || !isUsableKind(kind)) {
            return `<li class="flex items-center justify-between py-2"><span class="text-sm text-ink">${rowTitle(r)}</span><span class="text-sm text-ink-muted">${kind === 'unknown' ? 'Неоднозначні дані' : 'Немає свіжих даних'}</span></li>`;
          }
          const tr = TREND[item.trend];
          const d = item.trend_delta_3h;
          const unit = item.trend_delta_unit === 'min' ? 'хв очікування' : 'авто';
          const delta = d ? ` <span class="num text-xs text-ink-muted">${d > 0 ? '+' : '−'}${Math.abs(d)} ${unit} за 3 год</span>` : '';
          const spark = input.history ? sparklineSvg(input.history.get(historyKey(input.kpp.slug, r.type, item.direction)), `${VEHICLE_LABEL[r.type]}, ${DIRECTION[item.direction].arrow}`) : '';
          return `<li class="flex flex-wrap items-center justify-between gap-2 py-2"><span class="text-sm text-ink">${rowTitle(r)}</span>
            ${spark ? `<span class="order-last w-full sm:order-none sm:w-auto">${spark}</span>` : ''}
            <span class="text-right"><span class="text-sm font-semibold ${tr.cls}"><span aria-hidden="true">${tr.icon}</span> ${tr.text}</span>${delta}</span></li>`;
        })
        .join('')
    : `<li class="py-2 text-sm text-ink-muted">Немає свіжих даних</li>`;

  return `<ul class="mt-1 divide-y divide-line">${rows}</ul>
     <p class="mt-2 text-xs text-ink-muted">Розрахунковий індикатор за останні 2–3 години, не прогноз часу проходження.</p>`;
}

const trend = (input: DrawerInput) => card('Тренд зміни черги', trendBody(input));

// ---------- Block 4 ----------
function services(input: DrawerInput): string {
  const { kpp, corridor } = input;
  const vignette = VIGNETTE[corridor.country];
  const partnerBtn = (link: typeof GREEN_CARD, key: CpaKey, icon: string) =>
    `<a ${cpaLinkAttrs(link, key, kpp.slug)} class="${btn} justify-start border border-line bg-white text-ink hover:border-accent hover:bg-sky-50">
      <span aria-hidden="true" class="text-lg">${icon}</span><span class="flex-1 text-left">${esc(link.label)}</span><span aria-hidden="true" class="text-ink-muted">↗</span></a>`;
  const sources = corridor.sources
    .map((s) => `<li><a href="${s.url}" target="_blank" rel="noopener noreferrer" class="tap inline-flex items-center text-sm font-medium text-accent hover:underline">${esc(s.name)} ↗</a></li>`)
    .join('');

  return card(
    'Сервіси поруч та корисне',
    `
    <div class="mt-3 space-y-2">
      ${partnerBtn(GREEN_CARD, 'green_card', '🛡️')}
      ${partnerBtn(vignette, `vignette_${corridor.country}`, '🎫')}
      <p class="text-xs text-ink-muted"><span class="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">Партнерський сервіс</span> ${esc(CPA_DISCLOSURE)}</p>
    </div>

    <h4 class="mt-5 text-sm font-semibold text-ink">Сервіси поруч із КПП</h4>
    ${partnerSlotHtml(kpp, kyivToday())}
    ${dutyFreeHtml(input.amenities)}

    <h4 class="mt-5 text-sm font-semibold text-ink">Офіційні джерела</h4>
    <ul class="mt-1 flex flex-wrap gap-x-4">${sources}</ul>

    <a href="/${kpp.corridor}/${kpp.slug}" class="${btn} mt-4 bg-brand text-white hover:bg-[#163a5c]">Детальна сторінка КПП →</a>`,
  );
}

export function renderDrawer(input: DrawerInput): string {
  return [passport(input.kpp, input.corridor), officialQueue(input), alternatives(input), trend(input), services(input)].join('');
}
