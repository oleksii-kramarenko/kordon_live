// Corridor hub: queue status per checkpoint for the chosen transport type, sorted by wait.
import type { Checkpoint } from '../lib/schemas.ts';
import { indexLive, type LiveIndex } from '../lib/live.ts';
import { fetchLiveStatus } from '../lib/liveStatus.ts';
import { DEFAULT_STALE_MIN, formatAgo, formatKyivDateTime, isFresh, statusOf, type LiveData, type VehicleType } from '../lib/status.ts';
import { badge } from './kpp-page.ts';

const serves = (v: Checkpoint['vehicles'], t: VehicleType) =>
  t === 'car' ? v.car : t === 'bus' ? v.bus : v.truck_under_7_5t || v.truck_over_7_5t;

const TREND = { up: '▲ зростає', stable: '▬ стабільна', down: '▼ зменшується' } as const;

export function initCorridorPage(): void {
  const form = document.getElementById('corridor-filters') as HTMLFormElement | null;
  const list = document.getElementById('kpp-list');
  if (!form || !list) return;
  form.addEventListener('submit', (e) => e.preventDefault()); // no inline onsubmit: the CSP forbids inline handlers
  const rows = [...list.querySelectorAll<HTMLLIElement>('li[data-kpp]')];
  let live: LiveData | null = null;
  let idx: LiveIndex = new Map();
  let failed = false;

  function refresh() {
    const fd = new FormData(form!);
    const t = (fd.get('transport') as VehicleType) ?? 'car';
    const sort = fd.get('sort') === 'geo' ? 'geo' : 'wait';
    const stale = live?.stale_after_min ?? DEFAULT_STALE_MIN;
    const key = new Map<HTMLLIElement, number>();

    for (const li of rows) {
      const v = JSON.parse(li.dataset.vehicles!) as Checkpoint['vehicles'];
      const status = li.querySelector<HTMLElement>('[data-cell="status"]')!;
      const meta = li.querySelector<HTMLElement>('[data-cell="meta"]')!;
      const item = idx.get(li.dataset.kpp!)?.[t];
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
      status.innerHTML = badge(item, stale);
      const fresh = isFresh(item, stale);
      meta.textContent = item
        ? fresh
          ? `${item.official_vehicles_cnt === null ? '' : `${item.official_vehicles_cnt} авто · `}${TREND[item.trend]} · ${item.source_name}, ${formatKyivDateTime(item.updated_at)} (${formatAgo(item.updated_at)})`
          : `Дані не оновлювалися з ${formatKyivDateTime(item.updated_at)}. Перевірте офіційне джерело`
        : 'Джерело не публікує дані';
      key.set(li, statusOf(item, stale) === 'gray' ? 1e6 : (item!.official_wait_min as number));
    }

    const sorted = [...rows].sort((a, b) =>
      sort === 'geo' ? Number(a.dataset.order) - Number(b.dataset.order) : key.get(a)! - key.get(b)! || Number(a.dataset.order) - Number(b.dataset.order),
    );
    sorted.forEach((li) => list!.appendChild(li));
  }

  form.addEventListener('change', refresh);
  fetchLiveStatus()
    .then((d) => {
      live = d;
      idx = indexLive(d);
      if (d.demo) document.getElementById('demo-note')?.classList.remove('hidden');
    })
    .catch(() => {
      failed = true;
    })
    .finally(refresh);
}
