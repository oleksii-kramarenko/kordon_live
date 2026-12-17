// Helpers for live_status.json data (demo rebasing, per-checkpoint index). Loading: ./liveStatus.ts → fetchLiveStatus().
import {
  LANE_ORDER,
  PUBLISHED_WAIT_KINDS,
  directionOf,
  waitKindMatches,
  type Direction,
  type LaneCategory,
  type LiveData,
  type LiveItem,
  type LiveLane,
  type LiveSource,
  type PublishedWaitKind,
  type SourceStatus,
  type VehicleType,
} from './status.ts';

// ---------- Strict client-side validation of live_status.json ----------
// The file comes from GitHub Raw (outside this build), so every field is checked before the page uses it:
// unknown keys are dropped, numbers must be finite non-negative integers, enums must match, strings are
// length-limited. An item that fails is skipped (its checkpoint shows grey), never rendered half-valid.
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VEHICLES: readonly VehicleType[] = ['car', 'truck', 'bus'];
const TRENDS = ['up', 'stable', 'down'] as const;
/** 30 days: the longest truck queues on the Moldovan / Polish border reach several days. */
const MAX_WAIT_MIN = 43200;
const MAX_VEHICLES = 50000;

/** RFC 3339 / ISO 8601 date-time only: other formats Date.parse() accepts are implementation-dependent. */
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const isIso = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && ISO_RE.test(v) && Number.isFinite(Date.parse(v));
const intOrNull = (v: unknown, max: number): number | null | undefined =>
  v === null ? null : typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;
const shortText = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim().length >= 2 && v.length <= max ? v : undefined;

/** Plain one-line text: no tags, no control characters, collapsed spaces, 2…max chars. */
const plainText = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string' || v.length > max * 2) return undefined;
  const t = v.replace(/[<>\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length >= 2 ? t.slice(0, max) : undefined;
};

export const MAX_LANES = 60;

/** One lane → LiveLane, or null. Older files have only label / vehicles_cnt / wait_min: the category is then "other". */
export function sanitizeLane(x: unknown): LiveLane | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const name = plainText(r.name ?? r.label, 120);
  const vehicles = intOrNull(r.vehicles ?? r.vehicles_cnt ?? null, MAX_VEHICLES);
  const wait = intOrNull(r.wait_min ?? null, MAX_WAIT_MIN);
  if (!name || vehicles === undefined || wait === undefined) return null;
  const category = LANE_ORDER.includes(r.lane_category as LaneCategory) ? (r.lane_category as LaneCategory) : 'other';
  const lane: LiveLane = { name, category, vehicles, wait_min: wait };
  const kind = r.wait_kind as PublishedWaitKind;
  if (PUBLISHED_WAIT_KINDS.includes(kind) && waitKindMatches(kind, vehicles, wait)) lane.wait_kind = kind;
  const meta = r.raw_meta && typeof r.raw_meta === 'object' ? (r.raw_meta as Record<string, unknown>) : {};
  if (meta.paused === true) lane.paused = true;
  const note = plainText(meta.notice, 120) ?? plainText(meta.additional, 120) ?? plainText(meta.status_raw, 120);
  if (note && note !== name) lane.note = note;
  return lane;
}

function sanitizeItem(x: unknown): LiveItem | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const cnt = intOrNull(r.official_vehicles_cnt, MAX_VEHICLES);
  const wait = intOrNull(r.official_wait_min, MAX_WAIT_MIN);
  const source = shortText(r.source_name, 120);
  if (
    typeof r.slug !== 'string' || !SLUG_RE.test(r.slug) || r.slug.length > 80 ||
    typeof r.checkpoint_id !== 'string' || !/^[a-z]{2}-[a-z]{2}-\d{2}$/.test(r.checkpoint_id) ||
    !VEHICLES.includes(r.vehicle_type as VehicleType) ||
    cnt === undefined || wait === undefined || !source || !isIso(r.updated_at)
  ) {
    return null;
  }
  // Direction: explicit field, else derived from the source name (files written before the field existed).
  // An explicit but invalid value makes the item unusable rather than guessed.
  let direction: Direction;
  if (r.direction === undefined) direction = directionOf(source);
  else if (r.direction === 'exit' || r.direction === 'entry') direction = r.direction;
  else return null;
  const item: LiveItem = {
    checkpoint_id: r.checkpoint_id,
    slug: r.slug,
    vehicle_type: r.vehicle_type as VehicleType,
    official_vehicles_cnt: cnt,
    official_wait_min: wait,
    source_name: source,
    updated_at: r.updated_at,
    direction,
    trend: TRENDS.includes(r.trend as (typeof TRENDS)[number]) ? (r.trend as LiveItem['trend']) : 'stable',
  };
  // wait_kind is kept only when it agrees with the numbers; otherwise the browser derives it (inferWaitKind).
  const kind = r.wait_kind as PublishedWaitKind;
  if (PUBLISHED_WAIT_KINDS.includes(kind) && waitKindMatches(kind, cnt, wait)) item.wait_kind = kind;
  if (r.status === 'no_data' && wait === null) item.wait_kind = 'no_data';
  const st = r.stale_after_min;
  if (typeof st === 'number' && Number.isInteger(st) && st > 0 && st <= 1440) item.stale_after_min = st;
  const d = r.trend_delta_3h;
  if (typeof d === 'number' && Number.isInteger(d) && Math.abs(d) <= Math.max(MAX_WAIT_MIN, MAX_VEHICLES)) {
    item.trend_delta_3h = d;
    item.trend_delta_unit = r.trend_delta_unit === 'min' ? 'min' : 'vehicles';
  }
  if (Array.isArray(r.lanes)) {
    const lanes = r.lanes.slice(0, MAX_LANES).map(sanitizeLane).filter((l): l is LiveLane => l !== null);
    if (lanes.length) item.lanes = lanes;
  }
  return item;
}

const SOURCE_STATUSES: readonly SourceStatus[] = ['ok', 'degraded', 'error', 'disabled'];
const MAX_DURATION_MS = 3_600_000;

/**
 * One sources[] entry → LiveSource, or null when unusable. Backward compatible: files written before the ETL
 * metrics have only `ok` / `items`, so `status` falls back to ok → "ok", otherwise "error".
 */
function sanitizeSource(x: unknown): LiveSource | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const id = typeof r.id === 'string' && /^[a-z0-9_-]{1,30}$/.test(r.id) ? r.id : undefined;
  const name = shortText(r.name, 120);
  if (!id || !name) return null;
  const status = SOURCE_STATUSES.includes(r.status as SourceStatus)
    ? (r.status as SourceStatus)
    : r.ok === true ? 'ok' : 'error';
  const count = intOrNull(r.items_count, MAX_VEHICLES) ?? intOrNull(r.items, MAX_VEHICLES) ?? 0;
  const duration = intOrNull(r.duration_ms, MAX_DURATION_MS) ?? null;
  return { id, name, status, items_count: count, duration_ms: duration, last_success_at: isIso(r.last_success_at) ? r.last_success_at : null };
}

/**
 * Validated copy of a parsed live_status.json, or null when the file itself is unusable.
 * Only the fields the site reads are kept (notes and etl are dropped; lanes and sources are normalised).
 * Unknown or missing fields never make the file unusable: older and newer files both load.
 */
export function sanitizeLiveData(x: unknown): LiveData | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  if (!isIso(r.generated_at) || !Array.isArray(r.items)) return null;
  const stale = r.stale_after_min;
  const seen = new Set<string>();
  const items: LiveItem[] = [];
  for (const raw of r.items.slice(0, 1000)) {
    const it = sanitizeItem(raw);
    const key = it && `${it.slug}/${it.vehicle_type}/${it.direction}`;
    if (!it || !key || seen.has(key)) continue;
    seen.add(key);
    items.push(it);
  }
  const data: LiveData = {
    demo: r.demo === true,
    generated_at: r.generated_at,
    stale_after_min: typeof stale === 'number' && Number.isInteger(stale) && stale > 0 && stale <= 1440 ? stale : 120,
    items,
  };
  if (Array.isArray(r.sources)) {
    data.sources = r.sources.slice(0, 20).map(sanitizeSource).filter((s): s is LiveSource => s !== null);
  }
  return data;
}

/** Items of one checkpoint: by vehicle type, then by direction. */
export type LiveRow = Partial<Record<VehicleType, Partial<Record<Direction, LiveItem>>>>;
export type LiveIndex = Map<string, LiveRow>;

/**
 * Used by every page load (lib/liveStatus.ts → loadLiveStatus), but it changes only demo files: a fork without the
 * collector, local development with scripts/build_demo_data.py, tests. Real data passes through untouched.
 *
 * Demo data (`demo: true`) is "rolling": every timestamp is shifted by the time elapsed since
 * `generated_at`, so the demo keeps its green / yellow / red mix (and its deliberately stale greys)
 * however long ago the file was generated. Real data (`demo: false`) is never shifted, so the
 * freshness rule «never show a stale green» applies to it unchanged.
 */
export function rebaseDemo(d: LiveData, now: number = Date.now()): LiveData {
  if (!d.demo) return d;
  const shift = now - Date.parse(d.generated_at);
  if (!Number.isFinite(shift) || shift <= 0) return d;
  const move = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
  return { ...d, generated_at: move(d.generated_at), items: d.items.map((i) => ({ ...i, updated_at: move(i.updated_at) })) };
}

export function indexLive(d: LiveData): LiveIndex {
  const idx: LiveIndex = new Map();
  for (const it of d.items) {
    const row = idx.get(it.slug) ?? {};
    (row[it.vehicle_type] ??= {})[it.direction] = it;
    idx.set(it.slug, row);
  }
  return idx;
}
