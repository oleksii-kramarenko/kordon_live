// Queue status rules (see CLAUDE.md → «Статуси черг»). Used in the browser only:
// live_status.json is fetched after render, static HTML never shows a status colour.

export type VehicleType = 'car' | 'truck' | 'bus';
export type StatusKey = 'green' | 'yellow' | 'red' | 'gray';

export interface LiveItem {
  checkpoint_id: string;
  slug: string;
  vehicle_type: VehicleType;
  /** null when the source publishes only a waiting time (e.g. granica.gov.pl). */
  official_vehicles_cnt: number | null;
  official_wait_min: number | null;
  source_name: string;
  updated_at: string;
  trend: 'up' | 'stable' | 'down';
  trend_delta_3h?: number;
  /** Unit of trend_delta_3h: vehicles in queue (default) or minutes of waiting. */
  trend_delta_unit?: 'vehicles' | 'min';
}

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

export function isFresh(item: LiveItem | undefined, staleAfterMin: number, now: number = Date.now()): boolean {
  return !!item && item.official_wait_min !== null && ageMin(item.updated_at, now) <= staleAfterMin;
}

/** < 60 min green, 60–180 yellow, > 180 red; stale or missing → gray (never a stale green). */
export function statusOf(item: LiveItem | undefined, staleAfterMin: number, now: number = Date.now()): StatusKey {
  if (!item || !isFresh(item, staleAfterMin, now)) return 'gray';
  const w = item.official_wait_min as number;
  if (w < 60) return 'green';
  if (w <= 180) return 'yellow';
  return 'red';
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
 * Compact waiting time for map pins and short lists: 30 → «30 хв», 360 → «6 год», 1008 → «16.8 год»,
 * 7980 → «5.5 дн». Detailed «год + хв» stays in the checkpoint card (drawer / checkpoint page).
 */
export function formatWaitCompact(min: number): string {
  const m = Math.max(0, Math.round(min));
  const one = (x: number) => String(Math.round(x * 10) / 10);
  if (m < 60) return `${m} хв`;
  if (m <= 48 * 60) return `${one(m / 60)} год`;
  return `${one(m / 1440)} дн`;
}

export type Direction = 'exit' | 'entry';

/**
 * Direction of the queue a source reports. єЧерга / ДПСУ count vehicles leaving Ukraine (UA → EU);
 * Polish, Romanian and Hungarian border police publish the queue to leave their country towards Ukraine (EU → UA).
 */
export function directionOf(sourceName: string | undefined): Direction {
  return sourceName && /^(Straż Graniczna|Poliția de Frontieră|Rendőrség)/.test(sourceName) ? 'entry' : 'exit';
}

export const DIRECTION: Record<Direction, { arrow: string; text: string; badge: string }> = {
  exit: { arrow: 'UA → EU', text: 'виїзд з України', badge: 'bg-sky-100 text-sky-900 ring-sky-300' },
  entry: { arrow: 'EU → UA', text: 'вʼїзд в Україну', badge: 'bg-violet-100 text-violet-900 ring-violet-300' },
};

/** «UA → EU (виїзд з України)» pill shown next to every queue source. */
export function directionBadge(sourceName: string | undefined): string {
  const d = DIRECTION[directionOf(sourceName)];
  return `<span class="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold whitespace-nowrap ring-1 ring-inset ${d.badge}" title="Напрямок руху, для якого джерело публікує чергу"><span class="num">${d.arrow}</span><span class="font-semibold">(${d.text})</span></span>`;
}
