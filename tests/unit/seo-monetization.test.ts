// SEO FAQ builders, «Перед поїздкою» partner block, share message, install hint and the ad config.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import checkpointsRaw from '../../src/data/checkpoints.json';
import corridorsRaw from '../../src/data/corridors.json';
import partnersRaw from '../../src/data/partners.json';
import adsRaw from '../../src/data/ads.json';
import type { Checkpoint, Corridor } from '../../src/lib/schemas.ts';
import { adsConfigSchema, partnersSchema } from '../../src/lib/schemas.ts';
import { checkpointExtraFaq, corridorFaq, dutyFreeBySlug, hasVerifiedDutyFree } from '../../src/lib/faq.ts';
import { faqLd } from '../../src/lib/ld.ts';
import { PARTNER_REL, TRAVEL_INSURANCE, beforeTripHtml } from '../../src/lib/partners.ts';
import { WITH_COUNTRY, joinUa, vehicleWords } from '../../src/lib/trip.ts';
import { shareLinks, shareMessage, shareText } from '../../src/scripts/share.ts';
import { detectPlatform, instructionFor, shouldShow } from '../../src/scripts/install-hint.ts';
import { NOW, ago, item } from './fixtures.ts';

const checkpoints = checkpointsRaw as unknown as Checkpoint[];
const corridors = corridorsRaw as unknown as Corridor[];
const kpp = (slug: string) => checkpoints.find((c) => c.slug === slug)!;

describe('checkpoint FAQ', () => {
  const df = dutyFreeBySlug();

  it('adds queue, єЧерга and documents questions to every checkpoint, all unique', () => {
    for (const c of checkpoints) {
      const all = [...c.faq, ...checkpointExtraFaq(c, df[c.slug])];
      expect(all.length).toBeGreaterThanOrEqual(6);
      expect(new Set(all.map((f) => f.q)).size).toBe(all.length);
      for (const f of all) expect(f.q).toContain(c.title_ua);
    }
  });

  it('єЧерга answer follows echerha.ts: «Так» where it operates, live queue elsewhere', () => {
    const yes = checkpointExtraFaq(kpp('shehyni-medyka')).find((f) => f.q.includes('єЧерга'))!;
    expect(yes.a).toMatch(/^Так, для вантажівок/);
    const no = checkpointExtraFaq(kpp('nyzhankovychi-malhowice')).find((f) => f.q.includes('єЧерга'))!;
    expect(no.a).toContain('жива черга');
  });

  it('Duty Free from OpenStreetMap is never stated as confirmed and never reaches titles while unverified', () => {
    const list = df['shehyni-medyka'];
    expect(list?.length).toBeGreaterThan(0);
    expect(hasVerifiedDutyFree(list)).toBe(false);
    const q = checkpointExtraFaq(kpp('shehyni-medyka'), list).find((f) => f.q.includes('Duty Free'))!;
    expect(q.a).toContain('За даними OpenStreetMap');
    expect(q.a).toContain('уточнюйте на місці');
    // A checkpoint without OSM data gets no Duty Free question (no claim either way).
    expect(checkpointExtraFaq(kpp('ustyluh-zosin'), []).some((f) => f.q.includes('Duty Free'))).toBe(false);
    // A verified entry is stated plainly.
    const v = checkpointExtraFaq(kpp('shehyni-medyka'), [{ name: 'DF', side: 'ua', verified: true }]).find((f) => f.q.includes('Duty Free'))!;
    expect(v.a).toMatch(/^Так/);
  });

  it('FAQPage JSON-LD mirrors the visible list', () => {
    const c = kpp('krakivets-korczowa');
    const all = [...c.faq, ...checkpointExtraFaq(c, df[c.slug])];
    const ld = faqLd(all);
    expect(ld['@type']).toBe('FAQPage');
    expect(ld.mainEntity.map((q) => q.name)).toEqual(all.map((f) => f.q));
  });
});

describe('corridor FAQ', () => {
  it('lists real checkpoints for every corridor and uses the right preposition', () => {
    for (const cor of corridors) {
      const list = checkpoints.filter((c) => c.corridor_slug === cor.slug);
      const faq = corridorFaq(cor, list, dutyFreeBySlug());
      expect(faq.length).toBeGreaterThanOrEqual(4);
      expect(faq[0].q).toContain(WITH_COUNTRY[cor.country_to]);
      expect(faq.some((f) => f.q.includes(' з Словаччиною'))).toBe(false);
    }
    const sk = corridors.find((c) => c.slug === 'ua-sk')!;
    expect(corridorFaq(sk, checkpoints.filter((c) => c.corridor_slug === 'ua-sk'))[0].q).toContain('зі Словаччиною');
  });
});

describe('trip helpers', () => {
  it('vehicle words and Ukrainian joins', () => {
    expect(vehicleWords({ car: true, bus: true, truck_under_7_5t: false, truck_over_7_5t: true, pedestrian: true })).toEqual(['легкові', 'вантажні', 'автобуси']);
    expect(joinUa(['a', 'b', 'c'])).toBe('a, b та c');
    expect(joinUa(['a'])).toBe('a');
  });
});

describe('«Перед поїздкою» block', () => {
  it('country-specific vignette, green card, honest disclosure, sponsored rel, guide links', () => {
    const html = beforeTripHtml('HU', 'chop-zahony', 'btn');
    expect(html).toContain('Перед поїздкою в Угорщину');
    expect(html).toContain('vignette_HU');
    expect(html).toContain('green_card');
    expect(html).toContain(`rel="${PARTNER_REL}"`);
    expect(html).toContain('Партнерський сервіс');
    expect(html).toContain('href="/guides/zelena-kartka-dlya-vyizdu-za-kordon"');
    expect(html).toContain('href="/guides/e-vinyetky-platni-dorohy-eu"');
    expect(html).toContain('utm_campaign=chop-zahony');
  });

  it('travel insurance stays hidden until the owner pastes a URL', () => {
    expect(TRAVEL_INSURANCE).toBeNull();
    expect(beforeTripHtml('PL', 'x', 'btn')).not.toContain('travel_insurance');
  });

  it('partners.json and ads.json pass their schemas; ads are off by default', () => {
    expect(partnersSchema.safeParse(partnersRaw).success).toBe(true);
    const ads = adsConfigSchema.parse(adsRaw);
    expect(ads.enabled).toBe(false);
    expect(ads.slots.corridor).toBe('');
  });
});

describe('share message', () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterAll(() => vi.useRealTimers());

  it('both names, country, status per type with direction, update time and source; stale values never quoted', () => {
    const row = {
      car: { exit: item({ slug: 'shehyni-medyka', official_wait_min: 45, official_vehicles_cnt: 12, updated_at: ago(14) }) },
      truck: { exit: item({ slug: 'shehyni-medyka', vehicle_type: 'truck', official_wait_min: 600, updated_at: ago(500) }) },
    };
    const text = shareText('Шегині — Медика', ['car', 'truck'], row, 120, { countryUa: 'Польща', now: NOW });
    const lines = text.split('\n');
    expect(lines[0]).toBe('🚗 КПП Шегині — Медика (Україна — Польща)');
    expect(lines[1]).toMatch(/^• Легкові .*: 45 хв, 12 авто \(мала черга\)$/);
    expect(lines[2]).toBe('• Вантажні: немає свіжих даних');
    expect(lines[3]).toMatch(/^🕒 Оновлено \d{2}:\d{2} \(Київ\) · єЧерга$/);
    expect(text).not.toContain('600');
  });

  it('without live data: no numbers, just the call to open the link', () => {
    expect(shareText('Ягодин — Дорогуськ', ['car'], null, 120)).toBe('🚗 КПП Ягодин — Дорогуськ\nАктуальна черга онлайн — Kordon Live.');
  });

  it('Telegram / Viber / WhatsApp links carry the text and the direct checkpoint URL', () => {
    const url = 'https://kordon.live/ua-pl/shehyni-medyka';
    const links = Object.fromEntries(shareLinks('Текст', url).map((l) => [l.key, l.href]));
    expect(links.telegram).toBe(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent('Текст')}`);
    expect(decodeURIComponent(links.whatsapp.split('text=')[1])).toBe(shareMessage('Текст', url));
    expect(links.viber.startsWith('viber://forward?text=')).toBe(true);
    expect(shareMessage('Текст', url).endsWith(`👉 ${url}`)).toBe(true);
  });
});

describe('install hint', () => {
  const base = { visits: 3, dismissedAt: null, now: NOW, standalone: false, coarse: true, home: false, forced: false };
  it('shows only on phones from the second visit, never on the map, in the app or within 30 days of a dismissal', () => {
    expect(shouldShow(base)).toBe(true);
    expect(shouldShow({ ...base, visits: 1 })).toBe(false);
    expect(shouldShow({ ...base, home: true })).toBe(false);
    expect(shouldShow({ ...base, standalone: true })).toBe(false);
    expect(shouldShow({ ...base, coarse: false })).toBe(false);
    expect(shouldShow({ ...base, dismissedAt: NOW - 86_400_000 })).toBe(false);
    expect(shouldShow({ ...base, dismissedAt: NOW - 31 * 86_400_000 })).toBe(true);
    expect(shouldShow({ ...base, visits: 1, home: true, forced: true })).toBe(true);
  });
  it('platform-specific instruction', () => {
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('android');
    expect(instructionFor('ios')).toContain('На екран Додому');
    expect(instructionFor('android')).toContain('Додати на головний екран');
  });
});
