// HTML for the checkpoint drawer: four separate cards (CLAUDE.md → «Картка КПП — 4 чітко розділені блоки»).
import type { CorridorLite, KppLite } from '../lib/home-data.ts';
import { hoursLabel } from '../lib/home-data.ts';
import { GREEN_CARD, VIGNETTE } from '../lib/partners.ts';
import { copyButtonHtml } from './copy-coords.ts';
import { ECHERHA_URL, echerhaFor } from '../lib/echerha.ts';
import {
  STATUS,
  VEHICLE_LABEL,
  directionBadge,
  formatKyivDateTime,
  formatWaitCompact,
  formatUpdated,
  isFresh,
  sourceUrl,
  splitWait,
  statusOf,
  type LiveData,
  type LiveItem,
  type VehicleType,
} from '../lib/status.ts';

export interface DrawerInput {
  kpp: KppLite;
  corridor: CorridorLite;
  items: Partial<Record<VehicleType, LiveItem>>;
  live: LiveData | null;
  liveFailed: boolean;
  staleAfterMin: number;
  /** «Швидші альтернативи поруч» (home drawer only). */
  alternatives?: AlternativesInput;
}

export interface Alternative {
  kpp: KppLite;
  km: number;
  item: LiveItem;
}

export interface AlternativesInput {
  type: VehicleType;
  /** Wait at the selected checkpoint for `type`, null when it has no fresh data. */
  currentWait: number | null;
  list: Alternative[];
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const card = (title: string, body: string, extra = '') =>
  `<section class="rounded-xl border border-line bg-surface p-4 ${extra}"><h3 class="text-sm font-bold tracking-wide text-brand uppercase">${title}</h3>${body}</section>`;

const btn =
  'tap flex w-full items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

const ECHERHA = ECHERHA_URL;

/** «Перевірити / Записатися в єЧергу» for checkpoints where the electronic queue operates; '' elsewhere. */
export function echerhaButtonHtml(slug: string, cls: string): string {
  const types = echerhaFor(slug);
  if (!types) return '';
  return `<a href="${ECHERHA}" target="_blank" rel="noopener" data-event="click_echerha" class="${cls}">
      <span aria-hidden="true">🎫</span> Перевірити / Записатися в єЧергу <span aria-hidden="true">↗</span></a>
    <p class="mt-1 text-xs text-ink-muted">Електронна черга на цьому КПП діє для ${types}.</p>`;
}

export function servedTypes(k: KppLite): VehicleType[] {
  const v = k.vehicles;
  return (['car', 'truck', 'bus'] as const).filter((t) =>
    t === 'car' ? v.car : t === 'bus' ? v.bus : v.truck_under_7_5t || v.truck_over_7_5t,
  );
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
    <div class="mt-4 grid grid-cols-2 gap-2">
      <a href="${gmaps}" target="_blank" rel="noopener" data-event="click_route" class="${btn} col-span-2 bg-accent text-white hover:bg-sky-700">
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21.7 11.3l-9-9a1 1 0 0 0-1.4 0l-9 9a1 1 0 0 0 0 1.4l9 9a1 1 0 0 0 1.4 0l9-9a1 1 0 0 0 0-1.4ZM14 14.5V12h-4v3H8v-4a1 1 0 0 1 1-1h5V7.5l3.5 3.5-3.5 3.5Z"/></svg>
        Маршрут у Google Maps
      </a>
      <a href="${waze}" target="_blank" rel="noopener" data-event="click_route" class="${btn} border border-line bg-white text-ink hover:bg-slate-50">Waze</a>
      ${copyButtonHtml(k.lat, k.lon, `${btn} border border-line bg-white text-ink hover:bg-slate-50`)}
    </div>
    ${echerhaButtonHtml(k.slug, `${btn} mt-2 border-2 border-accent bg-sky-50 text-accent hover:bg-sky-100`)}`,
  );
}

// ---------- Block 2 ----------
function waitFigure(min: number): string {
  const { h, m } = splitWait(min);
  const big = (n: number) => `<span class="num text-3xl font-bold tracking-tight text-ink">${n}</span>`;
  return h ? `${big(h)} <span class="text-sm text-ink-muted">год</span> ${big(m)} <span class="text-sm text-ink-muted">хв</span>` : `${big(m)} <span class="text-sm text-ink-muted">хв</span>`;
}

export function officialQueueBody(input: DrawerInput): string {
  const { kpp, items, live, liveFailed, staleAfterMin } = input;
  const types = servedTypes(kpp);
  const demo = live?.demo ? ' • <span class="font-semibold text-amber-800">Демо-дані</span>' : '';

  if (!live) {
    return `<p class="mt-3 inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS.gray.badge}">${liveFailed ? 'Немає свіжих даних' : 'Завантаження…'}</p>
       <p class="mt-3 text-xs text-ink-muted">Джерело: <a class="text-accent underline" href="${ECHERHA}" target="_blank" rel="noopener">єЧерга</a>, ДПСУ</p>`;
  }

  const rows = types
    .map((t) => {
      const item = items[t];
      const s = statusOf(item, staleAfterMin);
      const st = STATUS[s];
      const head = `<div class="flex items-center justify-between gap-2">
          <span class="text-sm font-semibold text-ink">${VEHICLE_LABEL[t]}</span>
          <span class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${st.label}</span>
        </div>`;
      if (!item || !isFresh(item, staleAfterMin)) {
        const since = item
          ? `Дані не оновлювалися з <span class="num">${formatKyivDateTime(item.updated_at)}</span>. Перевірте офіційне джерело.`
          : 'Офіційне джерело не публікує дані для цього типу транспорту.';
        return `<li class="py-3">${head}<p class="mt-1.5 text-sm text-ink-muted">${since}</p>
          <p class="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-muted">${item ? directionBadge(item.source_name) : ''}<span>Джерело: <a class="text-accent underline" href="${sourceUrl(item?.source_name)}" target="_blank" rel="noopener">${esc(item?.source_name ?? 'єЧерга')}</a>${demo}</span></p></li>`;
      }
      return `<li class="py-3">${head}
        <div class="mt-2 grid grid-cols-2 gap-3">
          <div><p class="text-xs text-ink-muted">Час очікування</p><p class="mt-0.5 leading-none">${waitFigure(item.official_wait_min as number)}</p></div>
          <div><p class="text-xs text-ink-muted">Авто в черзі</p><p class="mt-0.5 leading-none">${
            item.official_vehicles_cnt === null
              ? '<span class="num text-3xl font-bold tracking-tight text-ink-muted">—</span> <span class="text-sm text-ink-muted">не публікується</span>'
              : `<span class="num text-3xl font-bold tracking-tight text-ink">${item.official_vehicles_cnt}</span> <span class="text-sm text-ink-muted">авто</span>`
          }</p></div>
        </div>
        <p class="mt-2.5">${directionBadge(item.source_name)}</p>
        <p class="mt-1 text-xs text-ink-muted">Джерело: <a class="text-accent underline" href="${sourceUrl(item.source_name)}" target="_blank" rel="noopener">${esc(item.source_name)}</a> • <span class="num">${formatUpdated(item.updated_at)}</span>${demo}</p>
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
  const rows = a.list
    .map(({ kpp, km, item }) => {
      const st = STATUS[statusOf(item, input.staleAfterMin)];
      const wait = item.official_wait_min as number;
      const gain = a.currentWait !== null ? a.currentWait - wait : 0;
      return `<li><button type="button" data-alt-kpp="${kpp.slug}" class="tap flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-sky-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          <span class="size-2.5 shrink-0 rounded-full" style="background:${st.color}" aria-hidden="true"></span>
          <span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold text-ink">${esc(kpp.title)}</span>
            <span class="block text-xs text-ink-muted"><span class="num">${Math.round(km)} км</span> · ${st.label}${gain > 0 ? ` · <span class="num font-semibold text-emerald-700">на ${formatWaitCompact(gain)} швидше</span>` : ''}</span></span>
          <span class="num shrink-0 text-right text-sm font-bold text-ink">${formatWaitCompact(wait)}</span>
          <span class="shrink-0 text-accent" aria-hidden="true">➜</span>
        </button></li>`;
    })
    .join('');
  const sub = `Для ${TYPE_GEN[a.type]}, той самий коридор і напрямок${a.currentWait === null ? ' (на цьому КПП немає свіжих даних)' : ''}.`;
  return card(
    'Швидші альтернативи поруч',
    `<p class="mt-1 text-xs text-ink-muted">${sub}</p>
     ${rows ? `<ul class="mt-2 -mx-2">${rows}</ul>` : `<p class="mt-2 text-sm text-ink-muted">Поруч немає КПП з меншою чергою.</p>`}`,
    'py-3',
  );
}

// ---------- Block 3 ----------
export function trendBody(input: DrawerInput): string {
  const { kpp, items, live, staleAfterMin } = input;
  const types = servedTypes(kpp);
  const T = {
    up: { icon: '▲', text: 'Зростає', cls: 'text-red-700' },
    stable: { icon: '▬', text: 'Стабільна', cls: 'text-slate-600' },
    down: { icon: '▼', text: 'Зменшується', cls: 'text-emerald-700' },
  } as const;

  const rows = live
    ? types
        .map((t) => {
          const item = items[t];
          if (!item || !isFresh(item, staleAfterMin)) {
            return `<li class="flex items-center justify-between py-2"><span class="text-sm text-ink">${VEHICLE_LABEL[t]}</span><span class="text-sm text-ink-muted">Немає свіжих даних</span></li>`;
          }
          const tr = T[item.trend];
          const d = item.trend_delta_3h;
          const unit = item.trend_delta_unit === 'min' ? 'хв очікування' : 'авто';
          const delta = d ? ` <span class="num text-xs text-ink-muted">${d > 0 ? '+' : '−'}${Math.abs(d)} ${unit} за 3 год</span>` : '';
          return `<li class="flex items-center justify-between gap-2 py-2"><span class="text-sm text-ink">${VEHICLE_LABEL[t]}</span>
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
  const partnerBtn = (label: string, href: string, icon: string) =>
    `<a href="${href}" target="_blank" rel="sponsored noopener" data-event="click_affiliate" class="${btn} justify-start border border-line bg-white text-ink hover:border-accent hover:bg-sky-50">
      <span aria-hidden="true" class="text-lg">${icon}</span><span class="flex-1 text-left">${esc(label)}</span><span aria-hidden="true" class="text-ink-muted">↗</span></a>`;
  const sources = corridor.sources
    .map((s) => `<li><a href="${s.url}" target="_blank" rel="noopener" class="tap inline-flex items-center text-sm font-medium text-accent hover:underline">${esc(s.name)} ↗</a></li>`)
    .join('');

  return card(
    'Сервіси поруч та корисне',
    `
    <div class="mt-3 space-y-2">
      ${partnerBtn(GREEN_CARD.label, GREEN_CARD.href, '🛡️')}
      ${partnerBtn(vignette.label, vignette.href, '🎫')}
      <p class="text-xs text-ink-muted"><span class="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">Партнерський сервіс</span> Посилання можуть бути партнерськими.</p>
    </div>

    <h4 class="mt-5 text-sm font-semibold text-ink">Сервіси поруч із КПП</h4>
    <a href="/advertise?kpp=${encodeURIComponent(kpp.slug)}" data-event="open_advertise_form"
       class="mt-2 flex min-h-[44px] items-center gap-3 rounded-xl border-2 border-dashed border-slate-300 p-3 text-sm text-ink-muted hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
      <span aria-hidden="true" class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xl">+</span>
      <span><span class="block font-semibold text-ink">Тут може бути ваша реклама</span>Паркінг, СТО, брокер — розмістіть свій бізнес біля цього КПП</span>
    </a>

    <h4 class="mt-5 text-sm font-semibold text-ink">Офіційні джерела</h4>
    <ul class="mt-1 flex flex-wrap gap-x-4">${sources}</ul>

    <a href="/${kpp.corridor}/${kpp.slug}" class="${btn} mt-4 bg-brand text-white hover:bg-[#163a5c]">Детальна сторінка КПП →</a>`,
  );
}

export function renderDrawer(input: DrawerInput): string {
  return [passport(input.kpp, input.corridor), officialQueue(input), alternatives(input), trend(input), services(input)].join('');
}
