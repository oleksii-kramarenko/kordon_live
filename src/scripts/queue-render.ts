// Shared HTML pieces for queue statuses (Block 3 of the 17.12.2026 sprint): status pills, trend labels, direction
// prefixes and the «Дані не оновлювалися з …» line, used by the home drawer (drawer.ts), checkpoint pages
// (kpp-page.ts), corridor hubs (corridor-page.ts) and the home list (home-map.ts). Pure string builders, no DOM;
// every external text goes through esc().
import type { KppLite } from '../lib/home-data.ts';
import { esc } from '../lib/html.ts';
import {
  DIRECTION,
  LANE_LABEL,
  LANE_ORDER,
  STATUS,
  VEHICLE_LABEL,
  classifyWait,
  formatKyivDateTime,
  formatUpdated,
  formatWaitCompact,
  formatWaitFor,
  isUsableKind,
  statusLabel,
  statusOfKind,
  type ClassifyOptions,
  type Direction,
  type LaneCategory,
  type LiveItem,
  type LiveLane,
  type VehicleType,
  type WaitKind,
} from '../lib/status.ts';

/** Vehicle types a checkpoint serves, in display order (trucks of either weight class count as «truck»). */
export function servedTypes(k: Pick<KppLite, 'vehicles'>): VehicleType[] {
  const v = k.vehicles;
  return (['car', 'truck', 'bus'] as const).filter((t) => (t === 'car' ? v.car : t === 'bus' ? v.bus : v.truck_under_7_5t || v.truck_over_7_5t));
}

/** Trend of the last 2–3 hours: icon, label and colour. A computed indicator, not a forecast. */
export const TREND = {
  up: { icon: '▲', text: 'Зростає', cls: 'text-red-700' },
  stable: { icon: '▬', text: 'Стабільна', cls: 'text-slate-600' },
  down: { icon: '▼', text: 'Зменшується', cls: 'text-emerald-700' },
} as const;

/** «▲ зростає» for compact lines (corridor hub). */
export const trendLabel = (t: LiveItem['trend']) => `${TREND[t].icon} ${TREND[t].text.toLowerCase()}`;

/** «UA → EU: » / «» */
export const dirPrefix = (d: Direction | null | undefined) => (d ? `${DIRECTION[d].arrow}: ` : '');

/** «Легкові · UA → EU: » */
export const typeDirPrefix = (t: VehicleType, item: Pick<LiveItem, 'direction'> | undefined) =>
  `${VEHICLE_LABEL[t]}${item ? ` · ${DIRECTION[item.direction].arrow}` : ''}: `;

/** «Оновлено …, 14 хв тому» with the «тому» part refreshed every minute ([data-ago], see lib/liveStatus.ts). */
export const agoHtml = (iso: string) => `<span data-ago="${esc(iso)}">${esc(formatUpdated(iso))}</span>`;

/**
 * Status pill: colour dot + text + value (colour is never the only carrier). `prefix` is plain HTML-safe text
 * (use typeDirPrefix / dirPrefix). Grey for stale, missing or ambiguous values, never a stale green.
 */
export function statusBadge(item: LiveItem | undefined, opts: ClassifyOptions | number, prefix = ''): string {
  const o = typeof opts === 'number' ? { staleAfterMin: opts } : opts;
  const kind = classifyWait(item, o);
  const s = statusOfKind(item, kind);
  const st = STATUS[s];
  const value = item && isUsableKind(kind) ? ` · <span class="num">${formatWaitFor(item, kind)}</span>` : '';
  return `<span class="inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-xl px-2.5 py-1 text-xs font-semibold ${st.badge}"><span class="size-2 shrink-0 rounded-full" style="background:${st.color}"></span>${prefix}${statusLabel(s, kind)}${value}</span>`;
}

/**
 * Plain-text explanation for a value that cannot be shown: stale / source error / no data / ambiguous.
 * '' for usable kinds. Same wording on every page (CLAUDE.md → «Дані не оновлювалися з [час]»).
 */
export function unusableText(item: LiveItem | undefined, kind: WaitKind): string {
  if (isUsableKind(kind)) return '';
  if (!item || kind === 'no_data') return 'Офіційне джерело не публікує дані';
  if (kind === 'unknown') return `Неоднозначне значення джерела (${item.official_vehicles_cnt ?? '—'} авто, 0 хв). Перевірте офіційне джерело`;
  const err = kind === 'error' ? ' Джерело зараз повертає помилку.' : '';
  return `Дані не оновлювалися з ${formatKyivDateTime(item.updated_at)}.${err} Перевірте офіційне джерело`;
}

// ---------- «Черги по категоріях / смугах» ----------
const LANE_BADGE: Record<LaneCategory, string> = {
  loaded_truck: 'bg-sky-50 text-sky-900 ring-sky-200',
  empty_truck: 'bg-slate-100 text-slate-800 ring-slate-300',
  light_cargo: 'bg-sky-50 text-sky-900 ring-sky-200',
  tanker: 'bg-indigo-50 text-indigo-900 ring-indigo-200',
  priority_cargo: 'bg-violet-50 text-violet-900 ring-violet-200',
  bus_regular: 'bg-cyan-50 text-cyan-900 ring-cyan-200',
  bus_irregular: 'bg-cyan-50 text-cyan-900 ring-cyan-200',
  passenger: 'bg-slate-100 text-slate-800 ring-slate-300',
  other: 'bg-slate-100 text-slate-800 ring-slate-300',
};

/** Category label; an unqualified «other» lane of a bus / car queue reads as that vehicle type. */
export function laneLabel(l: Pick<LiveLane, 'category'>, type?: VehicleType): string {
  if (l.category === 'other' && type && type !== 'truck') return VEHICLE_LABEL[type];
  return LANE_LABEL[l.category];
}

/**
 * «14 год», «< 1 год», «0 хв», «—» for one lane (never «0 хв» for an unconfirmed zero). A paused lane keeps its
 * published figure (the flag is shown as a separate tag, see lanesHtml); «Призупинено» only when it has no figure.
 */
export function laneWait(l: LiveLane): string {
  if (l.wait_min === null) return l.paused ? 'Призупинено' : '—';
  if (l.wait_kind === 'under_one_hour') return '&lt; 1 год';
  if (l.wait_min === 0 && l.wait_kind !== 'confirmed_zero') return '—';
  return formatWaitCompact(l.wait_min);
}

/** Lanes in display order: main truck lane first, then empty trucks, light cargo, tankers, priority, buses, cars. */
export const sortLanes = (lanes: LiveLane[]): LiveLane[] =>
  [...lanes].sort((a, b) => LANE_ORDER.indexOf(a.category) - LANE_ORDER.indexOf(b.category));

/**
 * Compact block «Черги по категоріях / смугах» for one item: a badge per lane (category), its waiting time and vehicles,
 * and the exact lane name of the source in small print. '' when the source publishes no lanes for this item.
 */
const PAUSED_TAG =
  '<span class="ml-1 inline-block rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-900 ring-1 ring-amber-200 ring-inset" data-lane-paused>призупинено</span>';

export function lanesHtml(item: Pick<LiveItem, 'lanes' | 'official_wait_min' | 'official_vehicles_cnt'> | undefined, type?: VehicleType): string {
  const lanes = item?.lanes;
  if (!lanes?.length) return '';
  // One lane that only repeats the figures above (granica.gov.pl, the police sites): its exact name in one line
  // instead of a block with the same numbers again.
  const [only] = lanes;
  if (
    lanes.length === 1 &&
    !only.paused &&
    !only.note &&
    only.wait_min === (item?.official_wait_min ?? null) &&
    (only.vehicles === null || only.vehicles === (item?.official_vehicles_cnt ?? null))
  ) {
    return `<p class="mt-2 text-xs break-words text-ink-muted" data-lanes="single">Смуга джерела: ${esc(only.name)}</p>`;
  }
  // The same flag on every lane is said once, above the list.
  const allPaused = lanes.length > 1 && lanes.every((l) => l.paused);
  const rows = sortLanes(lanes)
    .map((l) => {
      const cnt = l.vehicles === null ? '' : `<span class="block text-xs font-normal text-ink-muted">${l.vehicles} авто</span>`;
      const note = l.note ? ` · ${esc(l.note)}` : '';
      return `<li class="flex items-start justify-between gap-2 py-1.5" data-lane="${l.category}">
        <span class="min-w-0"><span class="inline-block rounded-md px-1.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${LANE_BADGE[l.category]}">${laneLabel(l, type)}</span>${l.paused && !allPaused && l.wait_min !== null ? PAUSED_TAG : ''}
          <span class="mt-0.5 block text-xs break-words text-ink-muted">${esc(l.name)}${note}</span></span>
        <span class="num shrink-0 text-right text-sm font-bold text-ink">${laneWait(l)}${cnt}</span></li>`;
    })
    .join('');
  const pausedNote = allPaused
    ? '<p class="mt-1 text-xs text-amber-900" data-lanes-paused>Джерело позначає всі смуги як «призупинено»; показано останні опубліковані значення.</p>'
    : '';
  return `<div class="mt-2.5 rounded-lg border border-line px-2.5 py-1" data-lanes>
    <p class="pt-1 text-xs font-semibold text-ink-muted">Черги по категоріях / смугах</p>${pausedNote}
    <ul class="divide-y divide-line">${rows}</ul></div>`;
}
