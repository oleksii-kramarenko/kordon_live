// Checkpoint page: fills blocks 2–3, the summary badge and the alternatives' statuses from live_status.json.
// Blocks 1 and 4 are static HTML (CLAUDE.md → «Картка КПП — 4 чітко розділені блоки»).
import type { CorridorLite, KppLite } from '../lib/home-data.ts';
import { indexLive, type LiveIndex, type LiveRow } from '../lib/live.ts';
import { liveSignature, startAgoTicker, subscribeLiveStatus } from '../lib/liveStatus.ts';
import { basisFor, itemsFor } from '../lib/queue.ts';
import {
  DEFAULT_STALE_MIN,
  DIRECTION,
  STATUS,
  VEHICLE_LABEL,
  classifyWait,
  formatWaitFor,
  isUsableKind,
  statusLabel,
  statusOfKind,
  type ClassifyOptions,
  type LiveData,
  type LiveItem,
  type VehicleType,
} from '../lib/status.ts';
import { officialQueueBody, servedTypes, trendBody } from './drawer.ts';
import { initShare, kppUrl, setShare, shareText } from './share.ts';

interface KppPageData {
  kpp: KppLite;
  corridor: CorridorLite;
  nearest: string[];
}

/** Status pill: colour + text + value (colour is never the only carrier). `prefix` is plain HTML-safe text. */
export function badge(item: LiveItem | undefined, opts: ClassifyOptions | number, prefix = ''): string {
  const o = typeof opts === 'number' ? { staleAfterMin: opts } : opts;
  const kind = classifyWait(item, o);
  const s = statusOfKind(item, kind);
  const st = STATUS[s];
  const value = item && isUsableKind(kind) ? ` · <span class="num">${formatWaitFor(item, kind)}</span>` : '';
  return `<span class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${st.badge}"><span class="size-2 rounded-full" style="background:${st.color}"></span>${prefix}${statusLabel(s, kind)}${value}</span>`;
}

/** Cars when the crossing has a car queue, otherwise the first type with data; the direction with a usable value (UA → EU first). */
export function primaryItem(row: LiveRow, opts: ClassifyOptions = {}): [VehicleType, LiveItem | undefined] {
  const t = (['car', 'truck', 'bus'] as const).find((x) => itemsFor(row, x, 'all').length) ?? 'car';
  const b = basisFor(row, [t], 'all', opts);
  return [t, b.item && isUsableKind(b.kind) ? b.item : itemsFor(row, t, 'all')[0]];
}

/** «Легкові · UA → EU: » */
const prefixFor = (t: VehicleType, item: LiveItem | undefined) =>
  `${VEHICLE_LABEL[t]}${item ? ` · ${DIRECTION[item.direction].arrow}` : ''}: `;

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
      const opts = { staleAfterMin, sources: live.sources };
      const parts = servedTypes(data.kpp).flatMap((t) => {
        const list = itemsFor(items, t, 'all');
        return list.length ? list.map((item) => badge(item, opts, prefixFor(t, item))) : [badge(undefined, opts, prefixFor(t, undefined))];
      });
      const demo = live.demo ? '<span class="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200 ring-inset">Демо-дані</span>' : '';
      summary.innerHTML = `<span class="flex flex-wrap gap-1.5">${parts.join('')}${demo}</span>`;
      for (const slug of data.nearest) {
        const cell = document.querySelector<HTMLElement>(`[data-alt-status="${slug}"]`);
        const [t, item] = primaryItem(idx.get(slug) ?? {}, opts);
        if (cell) cell.innerHTML = badge(item, opts, prefixFor(t, item));
      }
    }
  };

  // First load + a refresh every 5 minutes (newer files only); statuses re-rendered each minute only if they changed.
  let live: LiveData | null = null;
  let idx: LiveIndex = new Map();
  let shown = '';
  const show = (failed: boolean) => {
    shown = liveSignature(live);
    render(live, idx, failed);
  };
  subscribeLiveStatus(
    (d) => {
      live = d;
      idx = indexLive(d);
      show(false);
    },
    () => show(true),
  );
  startAgoTicker(() => {
    if (live && liveSignature(live) !== shown) show(false);
  });
}
