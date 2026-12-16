// Checkpoint page: fills blocks 2–3, the summary badge and the alternatives' statuses from live_status.json.
// Blocks 1 and 4 are static HTML (CLAUDE.md → «Картка КПП — 4 чітко розділені блоки»).
import type { CorridorLite, KppLite } from '../lib/home-data.ts';
import { indexLive, type LiveIndex } from '../lib/live.ts';
import { fetchLiveStatus } from '../lib/liveStatus.ts';
import { DEFAULT_STALE_MIN, STATUS, VEHICLE_LABEL, formatWaitCompact, statusOf, type LiveData, type LiveItem, type VehicleType } from '../lib/status.ts';
import { officialQueueBody, servedTypes, trendBody } from './drawer.ts';
import { initShare, kppUrl, setShare, shareText } from './share.ts';

interface KppPageData {
  kpp: KppLite;
  corridor: CorridorLite;
  nearest: string[];
}

export function badge(item: LiveItem | undefined, staleMin: number, prefix = ''): string {
  const s = statusOf(item, staleMin);
  const st = STATUS[s];
  const value = s !== 'gray' && item ? ` · <span class="num">${formatWaitCompact(item.official_wait_min!)}</span>` : '';
  return `<span class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${prefix}${st.label}${value}</span>`;
}

/** Cars when the crossing has a car queue, otherwise the first type with data. */
export function primaryItem(items: Partial<Record<VehicleType, LiveItem>>): [VehicleType, LiveItem | undefined] {
  const t = (['car', 'truck', 'bus'] as const).find((x) => items[x]) ?? 'car';
  return [t, items[t]];
}

export function initKppPage(): void {
  const el = document.getElementById('kpp-data');
  if (!el?.textContent) return;
  const data = JSON.parse(el.textContent) as KppPageData;
  const queue = document.getElementById('live-queue')!;
  const trend = document.getElementById('live-trend')!;
  const summary = document.getElementById('kpp-summary')!;
  const shareBtn = document.getElementById('kpp-share');
  initShare();

  const render = (live: LiveData | null, idx: LiveIndex, failed: boolean) => {
    const staleAfterMin = live?.stale_after_min ?? DEFAULT_STALE_MIN;
    const items = idx.get(data.kpp.slug) ?? {};
    const input = { kpp: data.kpp, corridor: data.corridor, items, live, liveFailed: failed, staleAfterMin };
    queue.innerHTML = officialQueueBody(input);
    trend.innerHTML = trendBody(input);
    if (shareBtn) {
      setShare(
        shareBtn,
        kppUrl(data.kpp.corridor, data.kpp.slug),
        `КПП ${data.kpp.title} — черга онлайн · Kordon Live`,
        shareText(data.kpp.title, servedTypes(data.kpp), live ? items : null, staleAfterMin),
      );
    }

    if (live) {
      const parts = servedTypes(data.kpp).map((t) => badge(items[t], staleAfterMin, `${VEHICLE_LABEL[t]}: `));
      const demo = live.demo ? '<span class="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200 ring-inset">Демо-дані</span>' : '';
      summary.innerHTML = `<span class="flex flex-wrap gap-1.5">${parts.join('')}${demo}</span>`;
      for (const slug of data.nearest) {
        const cell = document.querySelector<HTMLElement>(`[data-alt-status="${slug}"]`);
        const [t, item] = primaryItem(idx.get(slug) ?? {});
        if (cell) cell.innerHTML = badge(item, staleAfterMin, `${VEHICLE_LABEL[t]}: `);
      }
    }
  };

  fetchLiveStatus()
    .then((d) => render(d, indexLive(d), false))
    .catch(() => render(null, new Map(), true));
}
