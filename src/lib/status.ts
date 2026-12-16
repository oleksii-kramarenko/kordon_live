// Queue status rules (see CLAUDE.md → «Статуси черг»). Used in the browser only:
// live_status.json is fetched after render, static HTML never shows a status colour.

export type VehicleType = 'car' | 'truck' | 'bus';
export type StatusKey = 'green' | 'yellow' | 'red' | 'gray';

export interface LiveItem {
  checkpoint_id: string;
  slug: string;
  vehicle_type: VehicleType;
  official_vehicles_cnt: number;
  official_wait_min: number | null;
  source_name: string;
  updated_at: string;
  trend: 'up' | 'stable' | 'down';
  trend_delta_3h?: number;
}

export interface LiveData {
  demo: boolean;
  generated_at: string;
  stale_after_min: number;
  items: LiveItem[];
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

/** Splits minutes into hours/minutes for the big wait figure. */
export function splitWait(min: number): { h: number; m: number } {
  return { h: Math.floor(min / 60), m: min % 60 };
}
