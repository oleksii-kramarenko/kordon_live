// Corridor hub: queue status per checkpoint for the chosen transport type, sorted by wait.
import type { Checkpoint } from '../lib/schemas.ts';
import { indexLive, type LiveIndex } from '../lib/live.ts';
import { liveSignature, startAgoTicker, subscribeLiveStatus } from '../lib/liveStatus.ts';
import { basisFor } from '../lib/queue.ts';
import { DEFAULT_STALE_MIN, DIRECTION, formatAgo, formatKyivDateTime, isUsableKind, sortWait, type DirectionFilter, type LiveData, type VehicleType } from '../lib/status.ts';
import { dirPrefix, servedTypes, statusBadge, trendLabel, unusableText } from './queue-render.ts';

const serves = (vehicles: Checkpoint['vehicles'], t: VehicleType) => servedTypes({ vehicles }).includes(t);

export function initCorridorPage(): void {
  const form = document.getElementById('corridor-filters') as HTMLFormElement | null;
  const list = document.getElementById('kpp-list');
  if (!form || !list) return;
  form.addEventListener('submit', (e) => e.preventDefault()); // no inline onsubmit: the CSP forbids inline handlers
  const rows = [...list.querySelectorAll<HTMLLIElement>('li[data-kpp]')];
  let live: LiveData | null = null;
  let idx: LiveIndex = new Map();
  let failed = false;

  let shown = '';
  function refresh() {
    shown = liveSignature(live);
    const fd = new FormData(form!);
    const t = (fd.get('transport') as VehicleType) ?? 'car';
    const dir = (fd.get('direction') as DirectionFilter) ?? 'all';
    const sort = fd.get('sort') === 'geo' ? 'geo' : 'wait';
    const stale = live?.stale_after_min ?? DEFAULT_STALE_MIN;
    const key = new Map<HTMLLIElement, number>();

    for (const li of rows) {
      const v = JSON.parse(li.dataset.vehicles!) as Checkpoint['vehicles'];
      const status = li.querySelector<HTMLElement>('[data-cell="status"]')!;
      const meta = li.querySelector<HTMLElement>('[data-cell="meta"]')!;
      const opts = { staleAfterMin: stale, sources: live?.sources };
      // Strictly this vehicle type + direction; «Усі напрямки» → the worst usable of the two directions.
      const b = basisFor(idx.get(li.dataset.kpp!), [t], dir, opts);
      const item = b.item;
      li.classList.toggle('opacity-60', !serves(v, t));
      if (!serves(v, t)) {
        status.innerHTML = '<span class="text-sm text-ink-muted">не обслуговує</span>';
        meta.textContent = '';
        key.set(li, 1e7);
        continue;
      }
      if (!live) {
        status.innerHTML = `<span class="text-sm text-ink-muted">${failed ? 'немає даних' : '…'}</span>`;
        meta.textContent = '';
        key.set(li, 1e6);
        continue;
      }
      status.innerHTML = statusBadge(item, opts, dirPrefix(item?.direction));
      const fresh = isUsableKind(b.kind);
      meta.textContent = item
        ? fresh
          ? `${item.official_vehicles_cnt === null ? '' : `${item.official_vehicles_cnt} авто · `}${trendLabel(item.trend)} · ${item.source_name}, ${formatKyivDateTime(item.updated_at)} (`
          : `${unusableText(item, b.kind)} · ${item.source_name}`
        : dir === 'all'
          ? 'Джерело не публікує дані'
          : `Немає даних для напрямку ${DIRECTION[dir].arrow}`;
      if (item && fresh) {
        // «(14 хв тому)» as its own node, refreshed every minute by startAgoTicker; text only, no innerHTML.
        const ago = document.createElement('span');
        ago.dataset.ago = item.updated_at;
        ago.dataset.agoMode = 'short';
        ago.textContent = formatAgo(item.updated_at);
        meta.append(ago, ')');
      }
      key.set(li, fresh ? sortWait(item, b.kind) : 1e6);
    }

    const sorted = [...rows].sort((a, b) =>
      sort === 'geo' ? Number(a.dataset.order) - Number(b.dataset.order) : key.get(a)! - key.get(b)! || Number(a.dataset.order) - Number(b.dataset.order),
    );
    sorted.forEach((li) => list!.appendChild(li));
  }

  form.addEventListener('change', refresh);
  // First load + a refresh every 5 minutes (newer files only); the chosen filters and sort stay as they are.
  subscribeLiveStatus(
    (d) => {
      live = d;
      idx = indexLive(d);
      failed = false;
      document.getElementById('demo-note')?.classList.toggle('hidden', !d.demo);
      refresh();
    },
    () => {
      failed = true;
      refresh();
    },
  );
  startAgoTicker(() => {
    if (live && liveSignature(live) !== shown) refresh();
  });
}
