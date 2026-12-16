// Browser-side loader for live queue statuses, shared by the homepage, corridor hubs and checkpoint pages.
//
// The GitHub Action (.github/workflows/update-queues.yml) commits public/data/live_status.json to `main`
// every 30 minutes with «[skip ci]», so Vercel does not rebuild. The browser therefore reads the fresh file
// straight from GitHub Raw; the copy bundled into the last Vercel deploy (/data/live_status.json) is the
// fallback when GitHub is slow (> 4 s), unreachable or returns an error.
import { rebaseDemo } from './live.ts';
import type { LiveData } from './status.ts';

/** GitHub Raw URL of the file the Action commits. Override with PUBLIC_LIVE_STATUS_URL (e.g. for a fork). */
export const LIVE_STATUS_RAW_URL: string =
  import.meta.env.PUBLIC_LIVE_STATUS_URL ||
  'https://raw.githubusercontent.com/oleksii-kramarenko/kordon_live/main/public/data/live_status.json';

/** Copy bundled into the static build. */
export const LIVE_STATUS_LOCAL_URL = '/data/live_status.json';

export const LIVE_STATUS_TIMEOUT_MS = 4000;

/** Changes every 5 minutes, so GitHub's CDN cache (max-age 300) is bypassed at most once per window. */
export function cacheBucket(now: number = Date.now()): number {
  return Math.floor(now / 300000);
}

function isLiveData(x: unknown): x is LiveData {
  const d = x as LiveData;
  return !!d && typeof d === 'object' && typeof d.generated_at === 'string' && Array.isArray(d.items);
}

async function getJson(url: string, init: RequestInit = {}, timeoutMs = LIVE_STATUS_TIMEOUT_MS): Promise<LiveData> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const data: unknown = await r.json();
    if (!isLiveData(data)) throw new Error(`${url}: unexpected format`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<LiveData> | null = null;

/**
 * Fresh statuses from GitHub Raw (4 s timeout), else the local /data/live_status.json.
 * Demo data is rebased (see rebaseDemo); real data keeps its timestamps, so stale items turn grey.
 * One request per page load: repeated calls share the same promise.
 */
export function fetchLiveStatus(): Promise<LiveData> {
  pending ??= (async () => {
    let data: LiveData;
    try {
      data = await getJson(`${LIVE_STATUS_RAW_URL}?v=${cacheBucket()}`);
    } catch {
      data = await getJson(LIVE_STATUS_LOCAL_URL, { cache: 'no-cache' });
    }
    return rebaseDemo(data);
  })();
  pending.catch(() => (pending = null));
  return pending;
}
