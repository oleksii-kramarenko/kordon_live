// Shared HTML pieces for queue statuses (Block 3 of the 17.12.2026 sprint): status pills, trend labels, direction
// prefixes and the «Дані не оновлювалися з …» line, used by the home drawer (drawer.ts), checkpoint pages
// (kpp-page.ts), corridor hubs (corridor-page.ts) and the home list (home-map.ts). Pure string builders, no DOM;
// every external text goes through esc().
import type { KppLite } from '../lib/home-data.ts';
import { esc } from '../lib/html.ts';
import {
  DIRECTION,
  STATUS,
  VEHICLE_LABEL,
  classifyWait,
  formatKyivDateTime,
  formatUpdated,
  formatWaitFor,
  isUsableKind,
  statusLabel,
  statusOfKind,
  type ClassifyOptions,
  type Direction,
  type LiveItem,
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
