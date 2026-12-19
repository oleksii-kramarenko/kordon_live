// Partners & ads: one place for every monetised link and card on the site.
// Data lives in src/data/partners.json (format and an example entry: README → «Партнери й реклама»).
// The file is validated by scripts/validate-data.ts before every build (schema: partnersSchema in schemas.ts).
//
// This module is shared by the static pages (Astro, `set:html`) and the home-page Drawer (browser),
// so it only returns HTML strings and imports no runtime dependencies.
import raw from '../data/partners.json';
import { esc } from './html.ts';
import type { CheckpointAd, Corridor, PartnersConfig } from './schemas.ts';
import { OF_COUNTRY, ROAD_TOLL_NOTE, TO_COUNTRY, TRIP_GUIDES } from './trip.ts';

type CountryTo = Corridor['country_to'];
type CpaLink = PartnersConfig['global_cpa']['green_card'];

const config = raw as PartnersConfig;

// ---------- Global CPA buttons (Зелена картка / е-віньєтка) ----------
export const GREEN_CARD: CpaLink = config.global_cpa.green_card;
export const VIGNETTE: Record<CountryTo, CpaLink> = config.global_cpa.vignette;
export const CPA_DISCLOSURE = config.global_cpa.disclosure;
/** Travel insurance button, or null while partners.json has no URL for it (the button is then not rendered). */
export const TRAVEL_INSURANCE: CpaLink | null = config.global_cpa.travel_insurance?.href
  ? (config.global_cpa.travel_insurance as CpaLink)
  : null;

/**
 * `rel` for every partner / advertiser link (CPA buttons and checkpoint ad cards), affiliate or not yet:
 * no PageRank is passed (nofollow, sponsored — Google's rules for paid links) and the partner gets no
 * `window.opener` and no full referrer URL.
 */
export const PARTNER_REL = 'nofollow sponsored noopener noreferrer';

/** Key of a CPA button, sent with the click event: green_card, vignette_PL, … */
export type CpaKey = 'green_card' | 'travel_insurance' | `vignette_${CountryTo}`;

/**
 * Partner URL with analytics parameters: utm_source / utm_medium from partners.json → global_cpa.tracking,
 * utm_campaign = checkpoint slug (or the guide slug off checkpoint pages), utm_content = button key, and,
 * when the link sets `subid_param`, the same slug in that CPA-network parameter (e.g. sub_id).
 * Existing parameters of the partner URL are kept.
 */
export function cpaHref(link: CpaLink, key: CpaKey, campaign: string): string {
  const u = new URL(link.href);
  const t = config.global_cpa.tracking;
  u.searchParams.set('utm_source', t.utm_source);
  u.searchParams.set('utm_medium', t.utm_medium);
  u.searchParams.set('utm_campaign', campaign);
  u.searchParams.set('utm_content', key);
  if (link.subid_param) u.searchParams.set(link.subid_param, campaign);
  return u.toString();
}

/**
 * Attributes of a CPA button `<a>`: decorated href, new tab, PARTNER_REL and the data-* that
 * src/scripts/track-clicks.ts sends to Vercel Analytics (event «click_affiliate», partner, kpp).
 */
export function cpaLinkProps(link: CpaLink, key: CpaKey, campaign: string): Record<string, string> {
  return {
    href: cpaHref(link, key, campaign),
    target: '_blank',
    rel: PARTNER_REL,
    'data-event': 'click_affiliate',
    'data-partner': key,
    'data-kpp': campaign,
  };
}

/** Same attributes as an HTML string, for markup built in the browser (home-page drawer). */
export const cpaLinkAttrs = (link: CpaLink, key: CpaKey, campaign: string): string =>
  Object.entries(cpaLinkProps(link, key, campaign))
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(' ');

/**
 * «Перед поїздкою в Польщу»: contextual partner buttons for the destination country (Зелена картка, the toll / vignette
 * portal of that country, travel insurance once its URL is set) with an explicit disclosure, plus plain internal links
 * to the matching guides. Shared by the checkpoint page (set:html) and the home-page drawer.
 */
export function beforeTripHtml(country: CountryTo, campaign: string, btnCls: string, opts: { heading?: 'h3' | 'h4'; twoCols?: boolean } = {}): string {
  const heading = opts.heading ?? 'h3';
  const v = VIGNETTE[country];
  const button = (link: CpaLink, key: CpaKey, icon: string, hint: string) =>
    `<a ${cpaLinkAttrs(link, key, campaign)} class="${btnCls}">
      <span aria-hidden="true" class="text-lg">${icon}</span><span class="min-w-0 flex-1 text-left"><span class="block">${esc(link.label)}</span><span class="block text-xs font-normal text-ink-muted">${hint}</span></span><span aria-hidden="true" class="text-ink-muted">↗</span></a>`;
  const buttons = [
    button(GREEN_CARD, 'green_card', '🛡️', 'Обовʼязкова для авто з українською реєстрацією'),
    button(v, `vignette_${country}`, '🎫', `Дороги ${OF_COUNTRY[country]}`),
    TRAVEL_INSURANCE ? button(TRAVEL_INSURANCE, 'travel_insurance', '🩺', 'Медичні витрати за кордоном') : '',
  ].join('');
  const guide = (slug: string, text: string) =>
    `<a href="/guides/${slug}" class="tap inline-flex items-center text-sm font-medium text-accent hover:underline">${text} →</a>`;
  return `<div data-before-trip="${country}">
    <${heading} class="mt-3 text-sm font-semibold text-ink">Перед поїздкою в ${TO_COUNTRY[country]}</${heading}>
    <p class="mt-1 text-xs text-ink-muted">Після кордону: ${ROAD_TOLL_NOTE[country]}.</p>
    <div class="mt-2 grid gap-2${opts.twoCols === false ? '' : ' sm:grid-cols-2'}">${buttons}</div>
    <p class="mt-2 text-xs text-ink-muted"><span class="rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">Партнерський сервіс</span> ${esc(CPA_DISCLOSURE)}</p>
    <div class="mt-1 flex flex-wrap gap-x-4">${guide(TRIP_GUIDES.greenCard, 'Як оформити Зелену картку')}${guide(TRIP_GUIDES.vignettes, 'Віньєтки й платні дороги')}</div>
  </div>`;
}

/** Categories offered in the advertiser form (the ad cards themselves use AD_CATEGORY from schemas.ts). */
export const AD_CATEGORIES = ['Паркінг', 'СТО', 'Брокер', 'Страхування', 'Готель', 'Інше'] as const;

export const CATEGORY_ICON: Record<CheckpointAd['category'], string> = {
  Паркінг: '🅿️',
  СТО: '🔧',
  Брокер: '📑',
  Страхування: '🛡️',
  Готель: '🛏️',
};

/** /advertise with the checkpoint preselected in the form. */
export const advertiseUrl = (slug: string) => `/advertise?checkpoint=${encodeURIComponent(slug)}`;

// ---------- Schedule ----------
/** Today's date in Kyiv as YYYY-MM-DD (ad dates are Kyiv calendar days). */
export const kyivToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export const isAdActive = (ad: Pick<CheckpointAd, 'hidden' | 'active_from' | 'active_until'>, today: string) =>
  !ad.hidden && (!ad.active_from || ad.active_from <= today) && today <= ad.active_until;

/**
 * Ads for a checkpoint: its own cards first, then corridor-wide ones; founder partners on top.
 * With `today` set, only cards active that day; without it, every card that is not hidden
 * (static pages render those and let `applyAdSchedule` drop the ones outside their dates in the browser).
 */
export function adsFor(kpp: { slug: string; corridor: string }, today?: string): CheckpointAd[] {
  return config.checkpoint_ads
    .filter((a) => a.checkpoint_slug === kpp.slug || (!a.checkpoint_slug && a.corridor_slug === kpp.corridor))
    .filter((a) => (today ? isAdActive(a, today) : !a.hidden && kyivToday() <= a.active_until))
    .sort((a, b) => Number(!a.checkpoint_slug) - Number(!b.checkpoint_slug) || Number(b.is_founder_partner) - Number(a.is_founder_partner));
}

/** Categories already taken by an active founder partner, per checkpoint slug (for the /advertise form). */
export function founderCategoriesBySlug(slugsByCorridor: Record<string, string[]>, today = kyivToday()): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const a of config.checkpoint_ads) {
    if (!a.is_founder_partner || a.hidden || today > a.active_until) continue;
    const slugs = a.checkpoint_slug ? [a.checkpoint_slug] : (slugsByCorridor[a.corridor_slug!] ?? []);
    for (const s of slugs) (out[s] ??= []).includes(a.category) || out[s].push(a.category);
  }
  return out;
}

// ---------- HTML ----------
const btn =
  'tap flex items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

function contactLink(v: string): { href: string; label: string; icon: string } {
  if (v.startsWith('@') || v.startsWith('https://t.me/')) {
    const user = v.replace(/^@|^https:\/\/t\.me\//, '');
    return { href: `https://t.me/${user}`, label: 'Telegram', icon: '✈️' };
  }
  return { href: `tel:${v.replace(/[^\d+]/g, '')}`, label: 'Подзвонити', icon: '📞' };
}

/**
 * Advertiser card for block 4. `preview: true` renders the same card with inert buttons
 * (used on /advertise as a sample of what a business gets).
 */
export function adCardHtml(ad: CheckpointAd, opts: { preview?: boolean; kpp?: string } = {}): string {
  const c = contactLink(ad.phone_or_tg);
  const tag = (label: string, cls: string) => `<span class="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${cls}">${label}</span>`;
  const action = (href: string, inner: string, cls: string, ext: boolean) =>
    opts.preview
      ? `<span class="${btn} ${cls}" aria-hidden="true">${inner}</span>`
      : `<a href="${esc(href)}" ${ext ? 'target="_blank" ' : ''}rel="${PARTNER_REL}" data-event="click_partner" data-partner="${esc(ad.id)}"${opts.kpp ? ` data-kpp="${esc(opts.kpp)}"` : ''} class="${btn} ${cls}">${inner}</a>`;
  const contactLine = c.label === 'Подзвонити' ? ` · <span class="num whitespace-nowrap">${esc(ad.phone_or_tg)}</span>` : '';

  return `<article class="rounded-xl border border-sky-200 bg-sky-50/60 p-3" data-ad data-active-until="${esc(ad.active_until)}"${ad.active_from ? ` data-active-from="${esc(ad.active_from)}"` : ''}>
    <div class="flex flex-wrap items-center gap-1.5">
      ${tag('Партнер КПП', 'bg-brand text-white')}
      ${ad.is_founder_partner ? tag('★ Партнер-засновник', 'bg-amber-100 text-amber-800') : ''}
      <span class="ml-auto text-xs text-ink-muted">Реклама</span>
    </div>
    <div class="mt-2 flex items-start gap-3">
      <span aria-hidden="true" class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white text-xl ring-1 ring-line">${CATEGORY_ICON[ad.category]}</span>
      <div class="min-w-0">
        <p class="font-semibold text-ink">${esc(ad.title)}</p>
        <p class="text-xs font-medium text-ink-muted">${esc(ad.category)}${contactLine}</p>
        <p class="mt-1 text-sm text-ink-muted">${esc(ad.description)}</p>
      </div>
    </div>
    <div class="mt-3 grid grid-cols-2 gap-2">
      ${action(c.href, `<span aria-hidden="true">${c.icon}</span> ${c.label}`, 'bg-accent text-white hover:bg-sky-800', c.label === 'Telegram')}
      ${action(ad.map_url, '<span aria-hidden="true">🧭</span> Маршрут', 'border border-line bg-white text-ink hover:border-accent hover:bg-sky-50', true)}
    </div>
  </article>`;
}

/** Dashed native slot that leads to /advertise with the checkpoint preselected. */
export function freeSlotHtml(slug: string, hidden = false): string {
  return `<a href="${advertiseUrl(slug)}" data-event="open_advertise_form" data-kpp="${esc(slug)}" data-free-slot${hidden ? ' hidden' : ''}
    class="flex min-h-[44px] items-center gap-3 rounded-xl border-2 border-dashed border-slate-300 p-3 text-sm text-ink-muted hover:border-accent hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
    <span aria-hidden="true" class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xl">+</span>
    <span><span class="block font-semibold text-ink">Вільне місце для бізнесу біля цього КПП</span>Паркінг, СТО, Брокер: ваша точка з кнопками дзвінка й маршруту</span>
  </a>`;
}

/**
 * «Сервіси поруч із КПП»: active advertiser cards, or the free slot when there are none.
 * Pass `today` in the browser; static pages omit it and call `applyAdSchedule` on load.
 */
export function partnerSlotHtml(kpp: { slug: string; corridor: string }, today?: string): string {
  const ads = adsFor(kpp, today);
  const more = `<a href="${advertiseUrl(kpp.slug)}" data-event="open_advertise_form" data-kpp="${esc(kpp.slug)}" data-more-link${ads.length ? '' : ' hidden'}
    class="tap inline-flex items-center text-sm font-semibold text-accent hover:underline">Розмістити свій бізнес / рекламу тут →</a>`;
  return `<div class="mt-2 space-y-2" data-partner-slot>
    ${ads.map((a) => adCardHtml(a, { kpp: kpp.slug })).join('')}
    ${freeSlotHtml(kpp.slug, ads.length > 0)}
    ${more}
  </div>`;
}

/** Browser: drop ad cards outside their dates (static HTML may be older than today) and show the free slot if none remain. */
export function applyAdSchedule(root: ParentNode = document, today = kyivToday()): void {
  root.querySelectorAll<HTMLElement>('[data-partner-slot]').forEach((slot) => {
    slot.querySelectorAll<HTMLElement>('[data-ad]').forEach((el) => {
      const from = el.dataset.activeFrom;
      if ((from && from > today) || today > (el.dataset.activeUntil ?? '')) el.remove();
    });
    const any = slot.querySelector('[data-ad]') !== null;
    slot.querySelector<HTMLElement>('[data-free-slot]')?.toggleAttribute('hidden', any);
    slot.querySelector<HTMLElement>('[data-more-link]')?.toggleAttribute('hidden', !any);
  });
}
