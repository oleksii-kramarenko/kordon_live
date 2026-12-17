import { describe, expect, it, vi } from 'vitest';

// A controlled partners.json: one founder per category, expired / future / hidden cards, a CPA link with subid.
vi.mock('../../src/data/partners.json', () => ({
  default: {
    global_cpa: {
      disclosure: 'Посилання можуть бути партнерськими.',
      tracking: { utm_source: 'kordon_live', utm_medium: 'referral' },
      green_card: { label: 'Оформити Зелену картку', href: 'https://example.com/green?ref=1', is_affiliate: true, subid_param: 'sub_id' },
      vignette: {
        PL: { label: 'e-TOLL', href: 'https://etoll.example/', is_affiliate: false },
        SK: { label: 'SK', href: 'https://sk.example/', is_affiliate: false },
        HU: { label: 'HU', href: 'https://hu.example/', is_affiliate: false },
        RO: { label: 'RO', href: 'https://ro.example/', is_affiliate: false },
        MD: { label: 'MD', href: 'https://md.example/', is_affiliate: false },
      },
    },
    checkpoint_ads: [
      { id: 'own-parking', checkpoint_slug: 'shehyni-medyka', title: 'Паркінг <b>Кордон</b>', category: 'Паркінг', description: 'Охоронюваний паркінг для фур біля КПП.', phone_or_tg: '@parking_kordon', map_url: 'https://maps.example/p', is_founder_partner: true, active_until: '2027-01-31' },
      { id: 'corridor-sto', corridor_slug: 'ua-pl', title: 'СТО Захід', category: 'СТО', description: 'Шиномонтаж і ремонт вантажівок цілодобово.', phone_or_tg: '+380 67 123 45 67', map_url: 'https://maps.example/s', is_founder_partner: false, active_until: '2027-01-31' },
      { id: 'expired', checkpoint_slug: 'shehyni-medyka', title: 'Старий брокер', category: 'Брокер', description: 'Митний брокер біля КПП, архівна картка.', phone_or_tg: '@old_broker', map_url: 'https://maps.example/b', is_founder_partner: true, active_until: '2026-11-30' },
      { id: 'future', checkpoint_slug: 'shehyni-medyka', title: 'Готель', category: 'Готель', description: 'Готель для водіїв за 2 км від КПП.', phone_or_tg: '@hotel_kpp', map_url: 'https://maps.example/h', is_founder_partner: false, active_from: '2027-01-10', active_until: '2027-02-28' },
      { id: 'hidden', checkpoint_slug: 'shehyni-medyka', title: 'Чернетка', category: 'СТО', description: 'Чернетка картки, ще не опублікована.', phone_or_tg: '@draft_card', map_url: 'https://maps.example/d', is_founder_partner: true, hidden: true, active_until: '2027-12-31' },
    ],
  },
}));

const { PARTNER_REL, adCardHtml, adsFor, cpaHref, cpaLinkProps, founderCategoriesBySlug, isAdActive, kyivToday, partnerSlotHtml, GREEN_CARD } =
  await import('../../src/lib/partners.ts');
const { founderConflicts } = await import('../../src/lib/founders.ts');

const KPP = { slug: 'shehyni-medyka', corridor: 'ua-pl' };
const TODAY = '2026-12-17';

describe('CPA links', () => {
  it('adds UTM, keeps existing params and fills the sub-id with the checkpoint slug', () => {
    const u = new URL(cpaHref(GREEN_CARD, 'green_card', 'shehyni-medyka'));
    expect(u.searchParams.get('ref')).toBe('1');
    expect(u.searchParams.get('utm_source')).toBe('kordon_live');
    expect(u.searchParams.get('utm_medium')).toBe('referral');
    expect(u.searchParams.get('utm_campaign')).toBe('shehyni-medyka');
    expect(u.searchParams.get('utm_content')).toBe('green_card');
    expect(u.searchParams.get('sub_id')).toBe('shehyni-medyka');
  });
  it('every partner link is nofollow sponsored noopener noreferrer, in a new tab', () => {
    expect(PARTNER_REL).toBe('nofollow sponsored noopener noreferrer');
    const p = cpaLinkProps(GREEN_CARD, 'green_card', 'x');
    expect(p.rel).toBe(PARTNER_REL);
    expect(p.target).toBe('_blank');
    expect(adCardHtml(adsFor(KPP, TODAY)[0], { kpp: KPP.slug })).toContain(`rel="${PARTNER_REL}"`);
  });
});

describe('ad schedule', () => {
  it('isAdActive: hidden, before active_from and after active_until are off; the last day is on', () => {
    const base = { hidden: false, active_until: '2026-12-31' };
    expect(isAdActive(base, '2026-12-31')).toBe(true);
    expect(isAdActive(base, '2027-01-01')).toBe(false);
    expect(isAdActive({ ...base, active_from: '2026-12-20' }, TODAY)).toBe(false);
    expect(isAdActive({ ...base, hidden: true }, TODAY)).toBe(false);
  });
  it('adsFor: own cards first, then corridor-wide; expired, future and hidden are filtered out', () => {
    expect(adsFor(KPP, TODAY).map((a) => a.id)).toEqual(['own-parking', 'corridor-sto']);
    expect(adsFor(KPP, '2027-01-15').map((a) => a.id)).toEqual(['own-parking', 'future', 'corridor-sto']);
    expect(adsFor({ slug: 'yahodyn-dorohusk', corridor: 'ua-pl' }, TODAY).map((a) => a.id)).toEqual(['corridor-sto']);
  });
  it('escapes advertiser text', () => {
    const html = partnerSlotHtml(KPP, TODAY);
    expect(html).toContain('Паркінг &lt;b&gt;Кордон&lt;/b&gt;');
    expect(html).not.toContain('<b>Кордон</b>');
  });
  it('kyivToday uses the Kyiv calendar day', () => {
    expect(kyivToday(new Date('2026-12-16T22:30:00Z'))).toBe('2026-12-17'); // 00:30 in Kyiv
  });
});

describe('founder exclusivity', () => {
  it('reports taken founder categories per checkpoint (hidden / expired ignored)', () => {
    expect(founderCategoriesBySlug({ 'ua-pl': ['shehyni-medyka'] }, TODAY)).toEqual({ 'shehyni-medyka': ['Паркінг'] });
  });
  it('flags two founders of one category on the same checkpoint with overlapping dates', () => {
    const ad = (id: string, p: Record<string, unknown>) =>
      ({ id, category: 'Паркінг', is_founder_partner: true, active_until: '2027-06-30', ...p }) as Parameters<typeof founderConflicts>[0][number];
    const slugsOf = (a: { checkpoint_slug?: string; corridor_slug?: string }) =>
      a.checkpoint_slug ? [a.checkpoint_slug] : a.corridor_slug === 'ua-pl' ? ['shehyni-medyka', 'yahodyn-dorohusk'] : [];
    const own = ad('a', { checkpoint_slug: 'shehyni-medyka' });
    expect(founderConflicts([own, ad('b', { corridor_slug: 'ua-pl' })], slugsOf, TODAY)).toEqual([
      { a: 'a', b: 'b', category: 'Паркінг', slugs: ['shehyni-medyka'] },
    ]);
    // Different category, non-overlapping dates, hidden or expired: no conflict.
    expect(founderConflicts([own, ad('c', { checkpoint_slug: 'shehyni-medyka', category: 'СТО' })], slugsOf, TODAY)).toEqual([]);
    expect(founderConflicts([own, ad('d', { checkpoint_slug: 'shehyni-medyka', active_from: '2027-07-01', active_until: '2027-12-31' })], slugsOf, TODAY)).toEqual([]);
    expect(founderConflicts([own, ad('e', { checkpoint_slug: 'shehyni-medyka', hidden: true })], slugsOf, TODAY)).toEqual([]);
    expect(founderConflicts([own, ad('f', { checkpoint_slug: 'shehyni-medyka', active_until: '2026-12-01' })], slugsOf, TODAY)).toEqual([]);
  });
});
