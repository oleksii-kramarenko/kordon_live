// «Звідки: [UA ▾] → Куди: [PL/SK/HU/RO/MD]» on the home page. The origin select is preselected from the visitor's
// earlier choice or a browser guess (src/lib/geoCountry.ts) — only among the origins the site supports, so a visitor
// from Poland still sees UA. Nothing redirects; the static HTML is the same for everyone (no SEO effect).
// A change is remembered and announced as a `kl:route` event ({from, to}) for the native corridor ad hook, which
// stays inert while regions.json → native_corridor_ads is false.
// Draft regions (regions.json → enabled: false) are offered as «region:<id>»: the border chips of Ukraine give way
// to a preview of that region's pairs and crossings (region-preview.ts), without queues; nothing is remembered.
import { detectCountry, storeChoice } from '../lib/geoCountry.ts';
import { REGION, previewRegionId } from '../lib/regions.ts';
import { loadPreview, previewHtml, previewStateHtml } from './region-preview.ts';

export interface RouteDetail {
  from: string;
  to: string | null;
  /** A draft region chosen in «Звідки»: no live data, the Ukrainian filters do not apply to it. */
  preview?: string;
}

export function currentRoute(form: HTMLFormElement): RouteDetail {
  const fd = new FormData(form);
  const from = (fd.get('from') as string | null) ?? REGION.country;
  const preview = previewRegionId(from);
  if (preview) {
    const pair = (fd.get('preview-pair') as string | null) ?? 'all';
    return { from, to: pair === 'all' ? null : pair, preview };
  }
  const to = (fd.get('country') as string | null) ?? 'all';
  return { from, to: to === 'all' ? null : to };
}

/** Native ad hook: renders nothing unless enabled in regions.json (and then only a placeholder data attribute). */
export function updateCorridorAd(el: HTMLElement | null, route: RouteDetail, enabled = REGION.native_corridor_ads): void {
  if (!el) return;
  if (!enabled || !route.to || route.preview) {
    el.hidden = true;
    el.removeAttribute('data-route');
    return;
  }
  el.dataset.route = `${route.from}-${route.to}`;
}

export function initRouteSwitcher(doc: Document = document): void {
  const select = doc.getElementById('from-country') as HTMLSelectElement | null;
  const form = doc.getElementById('filters') as HTMLFormElement | null;
  if (!select || !form) return;
  const ad = doc.getElementById('corridor-native-ad');
  const panel = doc.getElementById('region-preview');
  const destinations = doc.querySelector<HTMLElement>('[data-ua-destinations]');
  const options = [...select.options].map((o) => o.value);
  let userChose = false;
  const announce = () => {
    const route = currentRoute(form);
    updateCorridorAd(ad, route);
    doc.dispatchEvent(new CustomEvent<RouteDetail>('kl:route', { detail: route }));
  };
  let token = 0;
  async function renderPreview(pair = 'all') {
    const id = previewRegionId(select!.value);
    if (destinations) destinations.hidden = !!id;
    if (!panel) return;
    panel.hidden = !id;
    panel.dataset.region = id ?? '';
    if (!id) return void (panel.innerHTML = '');
    const mine = ++token;
    if (!panel.innerHTML || panel.dataset.loaded !== id) panel.innerHTML = previewStateHtml(false);
    const data = await loadPreview();
    if (mine !== token) return; // a newer choice won
    const region = data?.regions.find((r) => r.id === id);
    panel.innerHTML = region ? previewHtml(region, pair) : previewStateHtml(true);
    panel.dataset.loaded = region ? id : '';
  }
  select.addEventListener('change', () => {
    userChose = true;
    storeChoice(select.value); // ISO codes only: a draft region is never remembered
    void renderPreview();
    announce();
  });
  form.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'country') announce();
    if (t.name === 'preview-pair') {
      void renderPreview(t.value).then(() => panel?.querySelector<HTMLInputElement>(`input[name=preview-pair][value="${CSS.escape(t.value)}"]`)?.focus({ preventScroll: true }));
      announce();
    }
  });
  panel?.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('[data-preview-back]')) return;
    select.value = REGION.country;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    select.focus({ preventScroll: true });
  });
  // A browser restoring the form (back / forward) may bring a draft region back.
  if (previewRegionId(select.value)) void renderPreview();
  void detectCountry().then((g) => {
    if (!userChose && !previewRegionId(select.value) && options.includes(g.country) && select.value !== g.country) {
      select.value = g.country;
      announce();
    }
    select.dataset.geoSource = g.source;
  });
}
