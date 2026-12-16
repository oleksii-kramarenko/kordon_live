// Browser-side loader for /data/live_status.json, shared by the homepage, corridor hubs and checkpoint pages.
import type { LiveData, LiveItem, VehicleType } from './status.ts';

export type LiveIndex = Map<string, Partial<Record<VehicleType, LiveItem>>>;

/**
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

export async function loadLive(): Promise<LiveData> {
  const r = await fetch('/data/live_status.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error(`live_status.json: HTTP ${r.status}`);
  return rebaseDemo((await r.json()) as LiveData);
}

export function indexLive(d: LiveData): LiveIndex {
  const idx: LiveIndex = new Map();
  for (const it of d.items) {
    const row = idx.get(it.slug) ?? {};
    row[it.vehicle_type] = it;
    idx.set(it.slug, row);
  }
  return idx;
}
