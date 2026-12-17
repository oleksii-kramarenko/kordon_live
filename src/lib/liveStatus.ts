// Browser-side loader for live queue statuses, shared by the homepage, corridor hubs and checkpoint pages.
//
// The GitHub Action (.github/workflows/update-queues.yml) commits public/data/live_status.json to `main`
// every 30 minutes with «[skip ci]», so Vercel does not rebuild. The browser therefore reads the fresh file
// straight from GitHub Raw; the copy bundled into the last Vercel deploy (/data/live_status.json) is the
// fallback when GitHub is slow (> 4 s), unreachable or returns an error.
//
// Open pages stay current without a reload (Task 4 / P1.1): subscribeLiveStatus() re-reads the file every 5 minutes
// (paused while the tab is hidden) and never lets an older file replace newer data in memory; startAgoTicker()
// refreshes the «… хв тому» labels every minute. Both clear their intervals on `pagehide` (and resume if the page comes back from the back/forward cache).
import { rebaseDemo, sanitizeLiveData } from './live.ts';
import { classifyWait, formatAgo, formatUpdated, type LiveData } from './status.ts';

/** GitHub Raw URL of the file the Action commits. Override with PUBLIC_LIVE_STATUS_URL (e.g. for a fork). */
export const LIVE_STATUS_RAW_URL: string =
  import.meta.env.PUBLIC_LIVE_STATUS_URL ||
  'https://raw.githubusercontent.com/oleksii-kramarenko/kordon_live/main/public/data/live_status.json';

/** Copy bundled into the static build. */
export const LIVE_STATUS_LOCAL_URL = '/data/live_status.json';

export const LIVE_STATUS_TIMEOUT_MS = 4000;

/** Background refresh of open pages. The Action writes every 30 min; GitHub's CDN caches for 5 min. */
export const LIVE_REFRESH_MS = 5 * 60_000;
/** «14 хв тому» labels and grey-on-stale transitions. */
export const AGO_TICK_MS = 60_000;

/** Changes every 5 minutes, so GitHub's CDN cache (max-age 300) is bypassed at most once per window. */
export function cacheBucket(now: number = Date.now()): number {
  return Math.floor(now / 300000);
}

async function getJson(url: string, init: RequestInit = {}, timeoutMs = LIVE_STATUS_TIMEOUT_MS): Promise<LiveData> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const data = sanitizeLiveData(await r.json());
    if (!data) throw new Error(`${url}: unexpected format`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/** Manual «Оновити дані»: at most one request per this window (the button is disabled meanwhile). */
export const MANUAL_REFRESH_COOLDOWN_MS = 30_000;

/**
 * GitHub Raw first, the copy of the last deploy as fallback; demo data rebased. Always a new request.
 * `manual`: the user pressed «Оновити дані» — a 30-second cache key and a revalidated browser cache, so a fresh
 * commit shows up without waiting for the 5-minute bucket (the button's cooldown keeps this to ≤ 2 requests a minute).
 */
export async function loadLiveStatus(manual = false, now: number = Date.now()): Promise<LiveData> {
  let data: LiveData;
  const key = manual ? `m${Math.floor(now / MANUAL_REFRESH_COOLDOWN_MS)}` : String(cacheBucket(now));
  try {
    data = await getJson(`${LIVE_STATUS_RAW_URL}?v=${key}`, manual ? { cache: 'no-cache' } : {});
  } catch {
    data = await getJson(LIVE_STATUS_LOCAL_URL, { cache: 'no-cache' });
  }
  return rebaseDemo(data);
}

let pending: Promise<LiveData> | null = null;

/**
 * Fresh statuses from GitHub Raw (4 s timeout), else the local /data/live_status.json.
 * Demo data is rebased (see rebaseDemo); real data keeps its timestamps, so stale items turn grey.
 * One request per page load: repeated calls share the same promise.
 */
export function fetchLiveStatus(): Promise<LiveData> {
  pending ??= loadLiveStatus();
  pending.catch(() => (pending = null));
  return pending;
}

/**
 * Monotonic time check: true only when `next` was generated strictly after `current`. A response that is older
 * (e.g. the deploy's fallback copy after GitHub Raw failed) or the same never replaces the data in memory.
 */
export function isNewer(next: LiveData, current: LiveData | null): boolean {
  if (!current) return true;
  const a = Date.parse(next.generated_at);
  const b = Date.parse(current.generated_at);
  return Number.isFinite(a) && (!Number.isFinite(b) || a > b);
}

/**
 * What the UI shows from a file at `now`: the classification of every item. Unchanged signature → no re-render
 * (so a minute tick does not rebuild lists the user is interacting with).
 */
export function liveSignature(d: LiveData | null, now: number = Date.now()): string {
  if (!d) return '';
  return d.generated_at + '|' + d.items.map((i) => classifyWait(i, { staleAfterMin: d.stale_after_min, now, sources: d.sources })[0]).join('');
}

/** Outcome of a manual refresh: a newer file was applied, the file is the same, a refresh is already running, or it failed. */
export type RefreshResult = 'updated' | 'unchanged' | 'busy' | 'error';

export interface LiveSubscription {
  /** Stops the timers and listeners (also done automatically on `pagehide`). */
  stop(): void;
  /** Re-reads the file now (the «Оновити дані» button); an older or identical file still never replaces newer data. */
  refresh(): Promise<RefreshResult>;
}

interface SubscribeOptions {
  intervalMs?: number;
  /** Loader, replaceable in tests. `manual` is true for refresh(). */
  load?: (manual?: boolean) => Promise<LiveData>;
  /** First load, default: the shared fetchLiveStatus() promise. */
  first?: () => Promise<LiveData>;
}

/**
 * Calls `onData` with the first file and then with every NEWER file (by generated_at), re-reading every
 * `intervalMs` (5 min). While the tab is hidden nothing is fetched; when it becomes visible again and a refresh is
 * due, one runs at once. `onError` is called only when the first load fails (later failures keep the data shown).
 * Filters and selection live in the page, so a refresh never resets them.
 */
export function subscribeLiveStatus(
  onData: (d: LiveData) => void,
  onError: () => void = () => {},
  opts: SubscribeOptions = {},
): LiveSubscription {
  const interval = opts.intervalMs ?? LIVE_REFRESH_MS;
  const load = opts.load ?? loadLiveStatus;
  let latest: LiveData | null = null;
  let lastAttempt = Date.now();
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let inFlight = false;

  const accept = (d: LiveData): boolean => {
    if (stopped || !isNewer(d, latest)) return false;
    latest = d;
    onData(d);
    return true;
  };
  const tick = async () => {
    if (stopped || inFlight || (typeof document !== 'undefined' && document.hidden)) return;
    inFlight = true;
    lastAttempt = Date.now();
    try {
      accept(await load());
    } catch {
      // Keep what is shown; the next tick tries again.
    } finally {
      inFlight = false;
    }
  };
  const onVisible = () => {
    if (typeof document !== 'undefined' && !document.hidden && Date.now() - lastAttempt >= interval) void tick();
  };
  const startTimer = () => {
    if (!timer && !stopped) timer = setInterval(() => void tick(), interval);
  };
  const clearTimer = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  // Leaving the page clears the interval; a page restored from the back/forward cache resumes and refreshes.
  const onPageHide = () => clearTimer();
  const onPageShow = (e: PageTransitionEvent) => {
    if (!e.persisted || stopped) return;
    startTimer();
    void tick();
  };
  const stop = () => {
    stopped = true;
    clearTimer();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    }
  };

  const refresh = async (): Promise<RefreshResult> => {
    if (stopped) return 'error';
    if (inFlight) return 'busy';
    inFlight = true;
    lastAttempt = Date.now();
    try {
      return accept(await load(true)) ? 'updated' : 'unchanged';
    } catch {
      return 'error';
    } finally {
      inFlight = false;
    }
  };

  (opts.first ?? fetchLiveStatus)()
    .then(accept)
    .catch(() => {
      if (!stopped) onError();
    });
  startTimer();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
  }
  return { stop, refresh };
}

/** Text of a [data-ago] element: «14 хв тому» (data-ago-mode="short") or «Оновлено 16.12.2026 о 21:37 (Київ), 14 хв тому». */
export function agoText(iso: string, mode: string | undefined, now: number = Date.now()): string {
  return mode === 'short' ? formatAgo(iso, now) : formatUpdated(iso, now);
}

/**
 * Every minute: updates every [data-ago] label, then calls `onTick` (pages re-render only when liveSignature
 * changed, e.g. an item just turned stale). Stops on `pagehide`; returns a stop function.
 */
export function startAgoTicker(onTick: () => void = () => {}, intervalMs = AGO_TICK_MS): () => void {
  const run = () => {
    if (document.hidden) return;
    const now = Date.now();
    document.querySelectorAll<HTMLElement>('[data-ago]').forEach((el) => {
      const iso = el.dataset.ago!;
      if (Number.isFinite(Date.parse(iso))) el.textContent = agoText(iso, el.dataset.agoMode, now);
    });
    onTick();
  };
  let timer: ReturnType<typeof setInterval> | null = setInterval(run, intervalMs);
  const onVisible = () => !document.hidden && run();
  const onPageHide = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  const onPageShow = (e: PageTransitionEvent) => {
    if (!e.persisted || timer) return;
    timer = setInterval(run, intervalMs);
    run();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  return () => {
    onPageHide();
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
  };
}
