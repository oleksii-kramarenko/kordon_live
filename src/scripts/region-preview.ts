// Draft region preview under the «Звідки» switcher (regions.json → enabled: false): pairs, crossings, which of them
// have both sides from OpenStreetMap and which open queue source has an adapter. Never a queue value, never a status
// colour: the region has no live feed, and missing data must not read as «0 хв». The Ukrainian map, list and TOP-3
// stay as they are and say so. Every text from the data goes through esc().
import { esc } from '../lib/html.ts';
import { TYPE_UA, type GlobalPreview, type PreviewRegion } from '../lib/global-preview.ts';

export const PREVIEW_URL = '/data/global-preview.json';

let cache: Promise<GlobalPreview | null> | null = null;
export function loadPreview(fetchImpl: typeof fetch = fetch): Promise<GlobalPreview | null> {
  cache ??= fetchImpl(PREVIEW_URL, { headers: { Accept: 'application/json' } })
    .then((r) => (r.ok ? (r.json() as Promise<GlobalPreview>) : null))
    .catch(() => null)
    .then((d) => {
      if (!d) cache = null; // retry on the next choice
      return d;
    });
  return cache;
}

const chip =
  'tap flex items-center justify-center rounded-lg border border-line bg-white px-2.5 text-xs font-medium whitespace-nowrap text-ink peer-checked:border-slate-600 peer-checked:bg-slate-600 peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent';

/** Panel HTML for one region and the chosen pair (`all` = every pair). */
export function previewHtml(r: PreviewRegion, pair = 'all'): string {
  const list = r.crossings.filter((c) => pair === 'all' || c.pair === pair);
  const srcName = new Map(r.sources.map((s) => [s.id, s]));
  const pairs = [{ pair: 'all', label_ua: 'Усі пари', crossings: r.crossings.length }, ...r.pairs];
  const withSides = list.filter((c) => c.sides).length;
  const withSource = list.filter((c) => c.sources.length).length;
  return `<p class="flex flex-wrap items-center gap-1.5">
      <span data-preview-badge class="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-bold tracking-wide text-slate-700 uppercase">Чернетка · попередній перегляд</span>
      <b class="text-sm text-ink">${esc(r.label_ua)}</b>
    </p>
    <p class="mt-1 text-ink-muted">Живих черг для цього регіону ще немає: час очікування не показуємо, доки регіон не ввімкнено. Карта, ТОП-3 і список нижче — лише 43 КПП України.</p>
    <fieldset class="mt-2 min-w-0"><legend class="mb-1 font-semibold text-ink-muted uppercase">Куди: пара країн</legend>
      <div class="-mx-1 flex flex-wrap gap-1.5 px-1">${pairs
        .map(
          (p) => `<label class="relative shrink-0 cursor-pointer"><input type="radio" name="preview-pair" value="${esc(p.pair)}" ${p.pair === pair ? 'checked' : ''} class="peer sr-only" /><span class="${chip}">${esc(p.label_ua)} <span class="num ml-1 opacity-70">${p.crossings}</span></span></label>`,
        )
        .join('')}</div>
    </fieldset>
    <p class="num mt-2 text-ink-muted" data-preview-stats>Переходів у каталозі: <b class="text-ink">${list.length}</b> · координати обох сторін (OSM): <b class="text-ink">${withSides}</b> · з відкритим джерелом черг: <b class="text-ink">${withSource}</b></p>
    <ul class="mt-1.5 max-h-56 divide-y md:max-h-40 divide-line overflow-y-auto overscroll-contain rounded-lg border border-line bg-white" data-preview-list>${
      list.length
        ? list
            .map(
              (c) => `<li class="px-2.5 py-1.5"><span class="block font-semibold text-ink">${esc(c.name)}</span><span class="block text-ink-muted">${esc(c.pair)} · ${esc(TYPE_UA[c.type] ?? c.type)} · ${
                c.sides ? 'обидві сторони з OSM, не перевірено на місці' : 'без координат'
              } · ${
                c.sources.length
                  ? `джерело черг: ${c.sources.map((s) => esc(srcName.get(s)?.name ?? s)).join(', ')} (не підключено)`
                  : 'відкритого джерела черг немає'
              }</span><span class="mt-0.5 inline-block rounded bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-600">Немає живих даних</span></li>`,
            )
            .join('')
        : '<li class="px-2.5 py-2 text-ink-muted">У каталозі для цієї пари ще немає переходів.</li>'
    }</ul>
    ${
      r.sources.length
        ? `<p class="mt-2 font-semibold text-ink">Джерела черг</p><ul class="mt-0.5 space-y-0.5 text-ink-muted">${r.sources
            .map((s) => `<li>${esc(s.name)} — ${esc(s.adapter_ua)}</li>`)
            .join('')}</ul>`
        : ''
    }
    <p class="mt-2 text-ink-muted"><b class="text-ink">Коли регіон увімкнемо:</b> ${esc(r.launch_criteria_ua)}</p>
    <button type="button" data-preview-back class="tap mt-2 inline-flex items-center rounded-lg bg-white px-3 text-xs font-semibold text-accent ring-1 ring-line hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-accent">Повернутися до України (живі черги)</button>`;
}

/** Loading / failure text of the panel. */
export const previewStateHtml = (failed: boolean): string =>
  `<p class="text-ink-muted">${failed ? 'Не вдалося завантажити каталог чернеток. Спробуйте ще раз пізніше.' : 'Завантаження каталогу чернеток…'}</p>`;
