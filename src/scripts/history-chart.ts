// 24-hour queue history (facts, not a forecast) as plain SVG: zero dependencies, no inline scripts (CSP), one colour
// (#0369A1, the accent). Data: public/data/queue_history.json, written by scripts/fetch_queues.py → write_public_history()
// from data/queue_history.json. Loaded after render: GitHub Raw first (the Action commits it with «[skip ci]», so the
// Vercel copy lags behind), the copy of the last deploy as fallback. Every value is validated before use.
import type { Direction, VehicleType } from '../lib/status.ts';

export const HISTORY_RAW_URL: string =
  import.meta.env.PUBLIC_HISTORY_URL || 'https://raw.githubusercontent.com/oleksii-kramarenko/kordon_live/main/public/data/queue_history.json';
export const HISTORY_LOCAL_URL = '/data/queue_history.json';
export const CHART_COLOR = '#0369A1';

/** One measured point: time (ms), vehicles in queue, waiting minutes (either may be null). */
export interface HistoryPoint {
  t: number;
  cnt: number | null;
  wait: number | null;
}
/** "slug/type/direction" → points in time order. */
export type HistoryIndex = Map<string, HistoryPoint[]>;

const KEY_RE = /^[a-z0-9-]{3,80}\/(car|truck|bus)\/(exit|entry)$/;
const MAX_POINTS = 2000;
const intOrNull = (v: unknown, max: number): number | null | undefined =>
  v === null ? null : typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;

/** Validated index of a parsed queue_history.json, or null when the file is unusable. Bad series / points are skipped. */
export function sanitizeHistory(x: unknown, now: number = Date.now()): HistoryIndex | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  if (!r.series || typeof r.series !== 'object' || Array.isArray(r.series)) return null;
  const idx: HistoryIndex = new Map();
  for (const [key, rows] of Object.entries(r.series as Record<string, unknown>).slice(0, 500)) {
    if (!KEY_RE.test(key) || !Array.isArray(rows)) continue;
    const pts: HistoryPoint[] = [];
    for (const row of rows.slice(0, MAX_POINTS)) {
      if (!Array.isArray(row) || row.length !== 3) continue;
      const [t, c, w] = row;
      const cnt = intOrNull(c, 50000);
      const wait = intOrNull(w, 43200);
      if (typeof t !== 'number' || !Number.isInteger(t) || t <= 0 || t * 1000 > now + 600_000) continue;
      if (cnt === undefined || wait === undefined || (cnt === null && wait === null)) continue;
      pts.push({ t: t * 1000, cnt, wait });
    }
    pts.sort((a, b) => a.t - b.t);
    if (pts.length) idx.set(key, pts);
  }
  return idx;
}

async function getJson(url: string, timeoutMs = 4000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<HistoryIndex | null> | null = null;

/** History index (one request per page load), or null when neither copy can be read. Never throws. */
export function loadHistory(): Promise<HistoryIndex | null> {
  pending ??= (async () => {
    const bucket = Math.floor(Date.now() / 300000);
    for (const url of [`${HISTORY_RAW_URL}?v=${bucket}`, HISTORY_LOCAL_URL]) {
      try {
        const idx = sanitizeHistory(await getJson(url));
        if (idx) return idx;
      } catch {
        /* try the next copy */
      }
    }
    return null;
  })();
  return pending;
}

export const historyKey = (slug: string, type: VehicleType, direction: Direction) => `${slug}/${type}/${direction}`;

/** Points of the last 24 h, and which metric to draw: waiting minutes when published, else vehicles. */
export function chartSeries(points: HistoryPoint[] | undefined, now: number = Date.now()): { metric: 'wait' | 'cnt'; pts: { t: number; v: number }[] } {
  const recent = (points ?? []).filter((p) => p.t >= now - 24 * 3600_000);
  const metric = recent.some((p) => p.wait !== null) ? 'wait' : 'cnt';
  return { metric, pts: recent.filter((p) => p[metric] !== null).map((p) => ({ t: p.t, v: p[metric] as number })) };
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
const fmt = (v: number, metric: 'wait' | 'cnt') =>
  metric === 'cnt' ? `${v} авто` : v < 60 ? `${v} хв` : v <= 2880 ? `${Math.round((v / 60) * 10) / 10} год` : `${Math.round((v / 1440) * 10) / 10} дн`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export const PLACEHOLDER = 'Історія накопичується';

/**
 * Full chart for a checkpoint page: an SVG line of the measured values over the last 24 h, the min / max on the
 * y-axis, start / end time on the x-axis. Fewer than 2 points → a short placeholder, never an invented line.
 */
export function historyChartSvg(points: HistoryPoint[] | undefined, title: string, now: number = Date.now()): string {
  const { metric, pts } = chartSeries(points, now);
  if (pts.length < 2) {
    return `<p class="rounded-lg bg-slate-50 px-3 py-2 text-xs text-ink-muted" data-history-empty>${esc(title)}: ${PLACEHOLDER}</p>`;
  }
  const W = 320;
  const H = 110;
  const pad = { l: 44, r: 8, t: 10, b: 20 };
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const vMax = Math.max(...pts.map((p) => p.v));
  const vMin = Math.min(...pts.map((p) => p.v));
  const span = vMax - vMin || 1;
  const x = (t: number) => pad.l + ((t - t0) / (t1 - t0 || 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - vMin) / span) * (H - pad.t - pad.b);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  const label = `${title}: фактичні заміри за останні 24 год (не прогноз), від ${fmt(vMin, metric)} до ${fmt(vMax, metric)}, останнє ${fmt(last.v, metric)} о ${hhmm(last.t)}`;
  return `<figure class="mt-2" data-history-chart>
  <figcaption class="text-xs font-semibold text-ink-muted">${esc(title)} <span class="font-normal">· ${metric === 'wait' ? 'час очікування' : 'авто в черзі'}</span></figcaption>
  <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="${esc(label)}" class="num mt-1 block" preserveAspectRatio="none">
    <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="#E2E8F0"/>
    <line x1="${pad.l}" y1="${pad.t}" x2="${W - pad.r}" y2="${pad.t}" stroke="#E2E8F0" stroke-dasharray="3 3"/>
    <text x="${pad.l - 4}" y="${pad.t + 4}" text-anchor="end" font-size="10" fill="#475569">${esc(fmt(vMax, metric))}</text>
    <text x="${pad.l - 4}" y="${H - pad.b}" text-anchor="end" font-size="10" fill="#475569">${esc(fmt(vMin, metric))}</text>
    <text x="${pad.l}" y="${H - 6}" font-size="10" fill="#475569">${hhmm(t0)}</text>
    <text x="${W - pad.r}" y="${H - 6}" text-anchor="end" font-size="10" fill="#475569">${hhmm(t1)}</text>
    <path d="${path}" fill="none" stroke="${CHART_COLOR}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${x(last.t).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="3" fill="${CHART_COLOR}"/>
  </svg>
</figure>`;
}

/** Compact sparkline for the drawer (no axes). '' with fewer than 2 points (the caller shows nothing). */
export function sparklineSvg(points: HistoryPoint[] | undefined, title: string, now: number = Date.now()): string {
  const { metric, pts } = chartSeries(points, now);
  if (pts.length < 2) return '';
  const W = 96;
  const H = 24;
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const vs = pts.map((p) => p.v);
  const vMin = Math.min(...vs);
  const vMax = Math.max(...vs);
  const span = vMax - vMin || 1;
  const path = pts
    .map((p, i) => `${i ? 'L' : 'M'}${(((p.t - t0) / (t1 - t0 || 1)) * (W - 4) + 2).toFixed(1)} ${((1 - (p.v - vMin) / span) * (H - 4) + 2).toFixed(1)}`)
    .join(' ');
  const label = `${title}: динаміка за 24 год (фактичні заміри), від ${fmt(vMin, metric)} до ${fmt(vMax, metric)}`;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}" class="inline-block align-middle" data-sparkline><path d="${path}" fill="none" stroke="${CHART_COLOR}" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}
