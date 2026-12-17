// «Звідки: [UA ▾] → Куди: [PL/SK/HU/RO/MD]» on the home page. The origin select is preselected from the visitor's
// earlier choice or a browser guess (src/lib/geoCountry.ts) — only among the origins the site supports, so a visitor
// from Poland still sees UA. Nothing redirects; the static HTML is the same for everyone (no SEO effect).
// A change is remembered and announced as a `kl:route` event ({from, to}) for the native corridor ad hook, which
// stays inert while regions.json → native_corridor_ads is false.
import { detectCountry, storeChoice } from '../lib/geoCountry.ts';
import { REGION } from '../lib/regions.ts';

export interface RouteDetail {
  from: string;
  to: string | null;
}

export function currentRoute(form: HTMLFormElement): RouteDetail {
  const fd = new FormData(form);
  const to = (fd.get('country') as string | null) ?? 'all';
  return { from: (fd.get('from') as string | null) ?? REGION.country, to: to === 'all' ? null : to };
}

/** Native ad hook: renders nothing unless enabled in regions.json (and then only a placeholder data attribute). */
export function updateCorridorAd(el: HTMLElement | null, route: RouteDetail, enabled = REGION.native_corridor_ads): void {
  if (!el) return;
  if (!enabled || !route.to) {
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
  const options = [...select.options].map((o) => o.value);
  const announce = () => {
    const route = currentRoute(form);
    updateCorridorAd(ad, route);
    doc.dispatchEvent(new CustomEvent<RouteDetail>('kl:route', { detail: route }));
  };
  select.addEventListener('change', () => {
    storeChoice(select.value);
    announce();
  });
  form.addEventListener('change', (e) => {
    if ((e.target as HTMLInputElement).name === 'country') announce();
  });
  void detectCountry().then((g) => {
    if (options.includes(g.country) && select.value !== g.country) {
      select.value = g.country;
      announce();
    }
    select.dataset.geoSource = g.source;
  });
}
