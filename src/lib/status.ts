// Queue status rules (see CLAUDE.md → «Статуси черг»). Used in the browser only:
// live_status.json is fetched after render, static HTML never shows a status colour.
import { REGION } from './regions.ts';

export type VehicleType = 'car' | 'truck' | 'bus';
export type StatusKey = 'green' | 'yellow' | 'red' | 'gray';

/** Direction of a queue from Ukraine's point of view: exit = UA → EU (leaving Ukraine), entry = EU → UA. */
export type Direction = 'exit' | 'entry';
export type DirectionFilter = 'all' | Direction;
export const DIRECTIONS: readonly Direction[] = ['exit', 'entry'];

/**
 * What a queue value means (README → «Семантика очікування»):
 * - confirmed_zero: the source explicitly reports a 0-minute wait (no vehicles, where it counts them);
 * - under_one_hour: whole-hour rounding (granica.gov.pl «0 h») — shown as «< 1 год», never «0 хв»;
 * - measured: a numeric wait > 0 min;
 * - unknown: ambiguous (vehicles queue but 0 min, or 0 / 0 the source does not confirm) — shown neutral;
 * - stale: older than the source's freshness threshold; error: stale while the source reports an error;
 * - no_data: no value at all.
 * Only the first three are «usable» values: they get a colour and can be ranked in «Найменша черга зараз».
 */
export type WaitKind = 'confirmed_zero' | 'under_one_hour' | 'measured' | 'unknown' | 'stale' | 'no_data' | 'error';
/** Kinds scripts/fetch_queues.py writes into live_status.json (stale / error depend on the viewing time). */
export const PUBLISHED_WAIT_KINDS = ['confirmed_zero', 'under_one_hour', 'measured', 'unknown', 'no_data'] as const;
export type PublishedWaitKind = (typeof PUBLISHED_WAIT_KINDS)[number];
export const USABLE_WAIT_KINDS: readonly WaitKind[] = ['confirmed_zero', 'under_one_hour', 'measured'];

export interface LiveItem {
  checkpoint_id: string;
  slug: string;
  vehicle_type: VehicleType;
  /** null when the source publishes only a waiting time (e.g. granica.gov.pl). */
  official_vehicles_cnt: number | null;
  official_wait_min: number | null;
  source_name: string;
  updated_at: string;
  /** Always set by sanitizeLiveData (from the file, or derived from the source name for older files). */
  direction: Direction;
  /** Meaning of the value as the collector classified it; absent in older files (then derived, see inferWaitKind). */
  wait_kind?: PublishedWaitKind;
  /** Freshness threshold of this item's source, minutes (210 for granica.gov.pl, else 120). */
  stale_after_min?: number;
  trend: 'up' | 'stable' | 'down';
  trend_delta_3h?: number;
  /** Unit of trend_delta_3h: vehicles in queue (default) or minutes of waiting. */
  trend_delta_unit?: 'vehicles' | 'min';
  /** Every lane the source publishes for this type + direction (empty / loaded trucks, tankers, buses …). */
  lanes?: LiveLane[];
}

/** Narrow sub-queue categories (same list as schemas.ts → LANE_CATEGORIES and scripts/fetch_queues.py). */
export type LaneCategory =
  | 'empty_truck'
  | 'loaded_truck'
  | 'light_cargo'
  | 'tanker'
  | 'priority_cargo'
  | 'bus_regular'
  | 'bus_irregular'
  | 'passenger'
  | 'other';

/** One lane of a queue, as sanitizeLiveData() keeps it (plain text only, length-limited). */
export interface LiveLane {
  name: string;
  category: LaneCategory;
  vehicles: number | null;
  wait_min: number | null;
  wait_kind?: PublishedWaitKind;
  /** Short notes of the source: paused lane, notice text, raw status text, empty tanker. */
  note?: string;
  paused?: boolean;
}

/** Short Ukrainian names of lane categories, in display order. */
export const LANE_LABEL: Record<LaneCategory, string> = {
  loaded_truck: 'Вантажні (основна)',
  empty_truck: 'Порожні вантажівки',
  light_cargo: 'Малотоннажні (≤ 7,5 т)',
  tanker: 'Цистерни / паливовози',
  priority_cargo: 'Пріоритетні вантажі',
  bus_regular: 'Автобуси за розкладом',
  bus_irregular: 'Нерегулярні автобуси',
  passenger: 'Легкові',
  other: 'Інша смуга',
};
export const LANE_ORDER: readonly LaneCategory[] = Object.keys(LANE_LABEL) as LaneCategory[];

export type SourceStatus = 'ok' | 'degraded' | 'error' | 'disabled';

/** Health of one data source (live_status.json → sources[]), normalised by sanitizeLiveData(). */
export interface LiveSource {
  id: string;
  name: string;
  /** Derived from `ok` for files written before the ETL metrics existed. */
  status: SourceStatus;
  items_count: number;
  duration_ms: number | null;
  last_success_at: string | null;
}

export interface LiveData {
  demo: boolean;
  generated_at: string;
  stale_after_min: number;
  items: LiveItem[];
  /** Present only when the file has a valid sources[] block (real data). */
  sources?: LiveSource[];
}

export const STATUS: Record<StatusKey, { color: string; label: string; badge: string; sev: number }> = {
  green: { color: '#16A34A', label: 'Мала черга', badge: 'bg-emerald-100 text-emerald-800', sev: 1 },
  yellow: { color: '#D97706', label: 'Помірна черга', badge: 'bg-amber-100 text-amber-800', sev: 2 },
  red: { color: '#DC2626', label: 'Велика черга', badge: 'bg-red-100 text-red-800', sev: 3 },
  gray: { color: '#64748B', label: 'Немає свіжих даних', badge: 'bg-slate-100 text-slate-600', sev: 0 },
};

export const VEHICLE_LABEL: Record<VehicleType, string> = {
  car: 'Легкові',
  truck: 'Вантажні',
  bus: 'Автобуси',
};

export const DEFAULT_STALE_MIN = 120;
/** granica.gov.pl publishes ~8×/day (about every 3 h): its values stay fresh for 210 min. */
export const GRANICA_STALE_MIN = 210;

const isGranica = (name: string | undefined) => !!name && /^Straż Graniczna/.test(name);

/** Freshness threshold of an item: its own `stale_after_min`, else by source (granica 210), else the file default. */
export function staleAfterFor(item: Pick<LiveItem, 'source_name' | 'stale_after_min'>, fallback: number = DEFAULT_STALE_MIN): number {
  if (item.stale_after_min && item.stale_after_min > 0) return item.stale_after_min;
  return isGranica(item.source_name) ? Math.max(GRANICA_STALE_MIN, fallback) : fallback;
}

/** Same rules as scripts/fetch_queues.py → classify_wait(), for files written before `wait_kind` existed. */
export function inferWaitKind(sourceName: string | undefined, cnt: number | null, wait: number | null): PublishedWaitKind {
  if (wait === null) return cnt === null ? 'no_data' : 'unknown';
  if (isGranica(sourceName)) return wait === 0 ? 'under_one_hour' : 'measured';
  if (wait > 0) return 'measured';
  if (cnt !== null && cnt > 0) return 'unknown';
  if (sourceName && /^(Poliția de Frontieră|Rendőrség)/.test(sourceName)) return 'confirmed_zero';
  return 'unknown';
}

/** Is a published wait_kind consistent with the numbers? (A file must not turn 120 min into «confirmed 0».) */
export function waitKindMatches(kind: PublishedWaitKind, cnt: number | null, wait: number | null): boolean {
  switch (kind) {
    case 'confirmed_zero':
      return wait === 0 && (cnt === null || cnt === 0);
    case 'under_one_hour':
      return wait !== null && wait < 60;
    case 'measured':
      return wait !== null && wait > 0;
    case 'no_data':
      return wait === null;
    default:
      return true;
  }
}

/** sources[] id of the collector that wrote this source name. */
export function sourceIdOf(name: string | undefined): string | null {
  if (!name) return null;
  if (/^єЧерга/.test(name)) return 'echerha';
  if (isGranica(name)) return 'granica';
  if (/^Poliția de Frontieră/.test(name)) return 'ro';
  if (/^Rendőrség/.test(name)) return 'hu';
  if (/^ДПСУ/.test(name)) return 'dpsu';
  return null;
}

export interface ClassifyOptions {
  /** File-level default threshold (live_status.json → stale_after_min). */
  staleAfterMin?: number;
  now?: number;
  /** sources[] of the file: a stale item whose source is in error is classified "error". */
  sources?: LiveSource[];
}

/** WaitKind of an item at `now`. Missing, stale or unconfirmed data is never a usable «0 min». */
export function classifyWait(item: LiveItem | undefined, opts: ClassifyOptions = {}): WaitKind {
  if (!item || item.official_wait_min === null || item.wait_kind === 'no_data') return 'no_data';
  const now = opts.now ?? Date.now();
  if (ageMin(item.updated_at, now) > staleAfterFor(item, opts.staleAfterMin ?? DEFAULT_STALE_MIN)) {
    const id = sourceIdOf(item.source_name);
    return opts.sources?.some((s) => s.id === id && s.status === 'error') ? 'error' : 'stale';
  }
  return item.wait_kind ?? inferWaitKind(item.source_name, item.official_vehicles_cnt, item.official_wait_min);
}

export const isUsableKind = (k: WaitKind) => USABLE_WAIT_KINDS.includes(k);

/** Grey badge text per kind (a coloured status uses STATUS[s].label). */
export const KIND_LABEL: Record<WaitKind, string> = {
  confirmed_zero: 'Черги немає',
  under_one_hour: 'Менше 1 год',
  measured: '',
  unknown: 'Неоднозначні дані',
  stale: 'Немає свіжих даних',
  no_data: 'Немає даних',
  error: 'Помилка джерела',
};

/**
 * Minutes used to sort usable values (TOP-3, corridor list, alternatives): «< 1 год» counts as 59 min (its upper
 * bound), so it never outranks a measured 45 min. Not usable → Infinity.
 */
export function sortWait(item: LiveItem | undefined, kind: WaitKind): number {
  if (!item || !isUsableKind(kind)) return Number.POSITIVE_INFINITY;
  if (kind === 'confirmed_zero') return 0;
  if (kind === 'under_one_hour') return 59;
  return item.official_wait_min as number;
}

/** Compact wait for pins, lists and badges: «< 1 год» for under_one_hour, else formatWaitCompact. */
export function formatWaitFor(item: LiveItem, kind: WaitKind): string {
  if (kind === 'under_one_hour') return '< 1 год';
  return formatWaitCompact(item.official_wait_min ?? 0);
}

/** Status colour for a kind + value: < 60 min green, 60–180 yellow, > 180 red; anything not usable → gray. */
export function statusOfKind(item: LiveItem | undefined, kind: WaitKind): StatusKey {
  if (!item || !isUsableKind(kind)) return 'gray';
  if (kind !== 'measured') return 'green';
  const w = item.official_wait_min as number;
  if (w < 60) return 'green';
  if (w <= 180) return 'yellow';
  return 'red';
}

/** Badge text: the status label for a colour, the kind's own text for grey. */
export function statusLabel(s: StatusKey, kind: WaitKind): string {
  return s === 'gray' ? KIND_LABEL[kind] || STATUS.gray.label : STATUS[s].label;
}

/** Public page of the source named in live_status.json `source_name` (names as scripts/fetch_queues.py writes them). */
const SOURCE_URLS: [RegExp, string][] = [
  [/^єЧерга/, 'https://echerha.gov.ua/'],
  [/^Straż Graniczna/, 'https://granica.gov.pl/index.php?option=com_content&view=article&id=208&p=u&c=t&v=pl&k=w'],
  [/^Poliția de Frontieră/, 'https://www.politiadefrontiera.ro/ro/traficonline/'],
  [/^Rendőrség/, 'https://www.police.hu/hu/hirek-es-informaciok/hatarinfo'],
  [/^ДПСУ/, 'https://dpsu.gov.ua/'],
];

export function sourceUrl(name: string | undefined): string {
  return SOURCE_URLS.find(([re]) => name && re.test(name))?.[1] ?? 'https://echerha.gov.ua/';
}

/** Minutes since `iso`, never negative. */
export function ageMin(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
}

/**
 * Fresh AND usable: a confirmed 0, «< 1 год» or a measured wait, younger than the source's threshold.
 * `staleAfterMin` is the file default; granica.gov.pl items use their own (longer) threshold.
 */
export function isFresh(item: LiveItem | undefined, staleAfterMin: number, now: number = Date.now()): boolean {
  return isUsableKind(classifyWait(item, { staleAfterMin, now }));
}

/** < 60 min green, 60–180 yellow, > 180 red; stale, missing or ambiguous → gray (never a stale or unconfirmed green). */
export function statusOf(item: LiveItem | undefined, staleAfterMin: number, now: number = Date.now()): StatusKey {
  return statusOfKind(item, classifyWait(item, { staleAfterMin, now }));
}

/** «14 хв тому», «2 год 5 хв тому». */
export function formatAgo(iso: string, now: number = Date.now()): string {
  const m = ageMin(iso, now);
  if (m < 1) return 'щойно';
  if (m < 60) return `${m} хв тому`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} год${m % 60 ? ` ${m % 60} хв` : ''} тому`;
  return `${Math.floor(h / 24)} дн тому`;
}

/** Wall-clock time in Kyiv, with the date when it is not today. */
export function formatKyivTime(iso: string, now: number = Date.now()): string {
  const d = new Date(iso);
  const tz = 'Europe/Kyiv';
  const day = (x: Date) => x.toLocaleDateString('uk-UA', { timeZone: tz });
  const time = d.toLocaleTimeString('uk-UA', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  return day(d) === day(new Date(now)) ? time : `${d.toLocaleDateString('uk-UA', { timeZone: tz, day: 'numeric', month: 'long' })}, ${time}`;
}

/** «16.12.2026 о 21:37 (Київ)»: always the full date, in Europe/Kyiv. */
export function formatKyivDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('uk-UA', {
      timeZone: 'Europe/Kyiv',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.day}.${parts.month}.${parts.year} о ${parts.hour}:${parts.minute} (Київ)`;
}

/** «Оновлено 16.12.2026 о 21:37 (Київ), 14 хв тому». */
export function formatUpdated(iso: string, now: number = Date.now()): string {
  return `Оновлено ${formatKyivDateTime(iso)}, ${formatAgo(iso, now)}`;
}

/** Splits minutes into hours/minutes for the big wait figure. */
export function splitWait(min: number): { h: number; m: number } {
  return { h: Math.floor(min / 60), m: min % 60 };
}

/**
 * Compact waiting time for map pins and short lists: 30 → «30 хв», 360 → «6 год», 1008 → «16,8 год»,
 * 7980 → «5,5 дн» (Ukrainian decimal comma). Detailed «год + хв» stays in the checkpoint card (drawer / checkpoint page).
 */
export function formatWaitCompact(min: number): string {
  const m = Math.max(0, Math.round(min));
  const one = (x: number) => String(Math.round(x * 10) / 10).replace('.', ',');
  if (m < 60) return `${m} хв`;
  if (m <= 48 * 60) return `${one(m / 60)} год`;
  return `${one(m / 1440)} дн`;
}

/**
 * Direction of the queue a source reports, from its name (files written before items carried `direction`).
 * єЧерга / ДПСУ count vehicles leaving Ukraine (UA → EU). Polish, Romanian and Hungarian border police publish the
 * queue to leave their country towards Ukraine (EU → UA), except names with «вʼїзд до …» (entry into the neighbour
 * country = UA → EU).
 */
export function directionOf(sourceName: string | undefined): Direction {
  if (!sourceName || !/^(Straż Graniczna|Poliția de Frontieră|Rendőrség)/.test(sourceName)) return 'exit';
  return /вʼїзд до/.test(sourceName) ? 'exit' : 'entry';
}

/** Direction of an item: its own field, else from the source name. */
export const itemDirection = (item: Pick<LiveItem, 'source_name'> & { direction?: Direction }): Direction =>
  item.direction ?? directionOf(item.source_name);

export const DIRECTION: Record<Direction, { arrow: string; text: string; badge: string }> = {
  exit: { arrow: REGION.direction.exit.arrow, text: REGION.direction.exit.text, badge: 'bg-sky-100 text-sky-900 ring-sky-300' },
  entry: { arrow: REGION.direction.entry.arrow, text: REGION.direction.entry.text, badge: 'bg-violet-100 text-violet-900 ring-violet-300' },
};

/** «UA → EU (виїзд з України)» pill shown next to every queue source. */
export function directionBadge(direction: Direction): string {
  const d = DIRECTION[direction];
  return `<span class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold whitespace-nowrap ring-1 ring-inset ${d.badge}" title="Напрямок руху, для якого джерело публікує чергу"><span class="num">${d.arrow}</span><span class="font-semibold">(${d.text})</span></span>`;
}
