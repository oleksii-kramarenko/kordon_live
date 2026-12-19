// Extra FAQ for checkpoint and corridor pages, built from data the site already has (no invented facts):
// єЧерга coverage (echerha.ts), working hours and vehicles (checkpoints.json), Duty Free zones from OpenStreetMap
// (public/data/osm_amenities.json, verified: false → always worded as «за даними OpenStreetMap, уточнюйте на місці»),
// documents and road tolls (trip.ts, same wording as the guides). The visible FAQ and FAQPage JSON-LD use the same list.
import amenitiesRaw from '../../public/data/osm_amenities.json';
import { ECHERHA_CHECKPOINTS, echerhaFor } from './echerha.ts';
import type { Checkpoint, Corridor } from './schemas.ts';
import { OF_COUNTRY, ROAD_TOLL_NOTE, TO_COUNTRY, WITH_COUNTRY, joinUa } from './trip.ts';

export interface FaqItem {
  q: string;
  a: string;
}

export interface DutyFreeFact {
  name: string;
  side: 'ua' | 'neighbor' | 'neutral_zone' | 'unknown';
  distance_m?: number;
  /** Confirmed by an official / on-site check (never set by the OSM discovery script). */
  verified: boolean;
}

/** Duty Free zones per checkpoint slug, read at build time (the browser loads the full file separately). */
export function dutyFreeBySlug(raw: unknown = amenitiesRaw): Record<string, DutyFreeFact[]> {
  const out: Record<string, DutyFreeFact[]> = {};
  const items = (raw as { items?: unknown[] })?.items;
  if (!Array.isArray(items)) return out;
  for (const it of items) {
    const a = it as Record<string, unknown>;
    if (a.kind !== 'duty_free' || typeof a.checkpoint_slug !== 'string') continue;
    const side = ['ua', 'neighbor', 'neutral_zone'].includes(a.side as string) ? (a.side as DutyFreeFact['side']) : 'unknown';
    (out[a.checkpoint_slug] ??= []).push({
      name: typeof a.name === 'string' && a.name.length <= 80 ? a.name.replace(/[<>]/g, '') : 'Duty Free',
      side,
      distance_m: typeof a.distance_m === 'number' ? a.distance_m : undefined,
      verified: a.verified === true,
    });
  }
  return out;
}

/** Duty Free is mentioned in titles / descriptions only once it is confirmed. */
export const hasVerifiedDutyFree = (list: DutyFreeFact[] | undefined) => Boolean(list?.some((d) => d.verified));

const sideWord = (side: DutyFreeFact['side'], country: Corridor['country_to']) =>
  side === 'ua' ? 'на боці України' : side === 'neighbor' ? `на боці ${OF_COUNTRY[country]}` : side === 'neutral_zone' ? 'у нейтральній зоні' : 'біля переходу';

const distanceWord = (m?: number) => (m === undefined ? '' : m < 1000 ? ` (≈ ${Math.max(10, Math.round(m / 10) * 10)} м від КПП)` : ` (≈ ${(m / 1000).toFixed(1).replace('.', ',')} км від КПП)`);

export const DOCS_LINE =
  'закордонний паспорт, посвідчення водія, свідоцтво про реєстрацію авто (техпаспорт) і поліс «Зелена картка»; якщо ви не власник авто — довіреність або інший документ про право користування';

/** 3–4 generated questions appended to a checkpoint's own FAQ from checkpoints.json. */
export function checkpointExtraFaq(c: Checkpoint, dutyFree: DutyFreeFact[] = []): FaqItem[] {
  const t = c.title_ua;
  const out: FaqItem[] = [
    {
      q: `Як дізнатися чергу на КПП ${t} зараз?`,
      a: `Блок «Офіційна черга» на цій сторінці показує кількість авто й час очікування окремо для кожного типу транспорту та напрямку, з назвою джерела й часом оновлення. Дані беруться з єЧерги та прикордонних служб суміжних країн. Якщо дані застаріли або неоднозначні, статус сірий — тоді перевірте офіційне джерело.`,
    },
  ];
  const ech = echerhaFor(c.slug);
  const types = ECHERHA_CHECKPOINTS[c.slug] ?? [];
  out.push(
    ech
      ? {
          q: `Чи потрібна єЧерга на КПП ${t}?`,
          a: `Так, для ${ech} на КПП ${t} діє електронна черга єЧерга (echerha.gov.ua): місце в черзі бронюють онлайн і чекають виклику до пункту пропуску.${types.length < 3 ? ' Інший транспорт проходить у порядку живої черги.' : ''}`,
        }
      : {
          q: `Чи потрібна єЧерга на КПП ${t}?`,
          a: `Станом на грудень 2026 року єЧерга (echerha.gov.ua) не публікує КПП ${t}, тож тут діє жива черга в порядку прибуття. Перед поїздкою перевірте актуальний перелік на echerha.gov.ua.`,
        },
  );
  if (dutyFree.length) {
    const places = dutyFree.map((d) => `«${d.name}» ${sideWord(d.side, c.country_to)}${distanceWord(d.distance_m)}`);
    out.push({
      q: `Чи є Duty Free на КПП ${t}?`,
      a: dutyFree.every((d) => d.verified)
        ? `Так, поруч із КПП ${t} працює Duty Free: ${joinUa(places, 'і')}.`
        : `За даними OpenStreetMap, поруч із КПП ${t} позначено Duty Free: ${joinUa(places, 'і')}. Дані не перевірені офіційно, графік і асортимент уточнюйте на місці.`,
    });
  }
  out.push({
    q: `Які документи потрібні для поїздки в ${TO_COUNTRY[c.country_to]} на авто через КПП ${t}?`,
    a: `Підготуйте ${DOCS_LINE}. Після кордону: ${ROAD_TOLL_NOTE[c.country_to]}. Повний чекліст — у довіднику водія «Документи для виїзду за кордон на авто».`,
  });
  return out;
}

const names = (list: Checkpoint[]) => list.map((c) => c.title_ua).join(', ');

/** FAQ of a corridor hub, computed from its checkpoints. */
export function corridorFaq(corridor: Corridor, checkpoints: Checkpoint[], dutyFree: Record<string, DutyFreeFact[]> = {}): FaqItem[] {
  const w = WITH_COUNTRY[corridor.country_to];
  const sources = corridor.official_sources.map((s) => s.name);
  const allDay = checkpoints.filter((c) => c.working_hours === '24/7');
  const partDay = checkpoints.filter((c) => c.working_hours !== '24/7');
  const ech = checkpoints.filter((c) => echerhaFor(c.slug));
  const heavy = checkpoints.filter((c) => c.vehicles.truck_over_7_5t);
  const df = checkpoints.filter((c) => dutyFree[c.slug]?.length);

  const out: FaqItem[] = [
    {
      q: `Як дізнатися черги на кордоні ${w} онлайн?`,
      a: `Таблиця «Порівняння черг» на цій сторінці показує статус, час очікування й кількість авто на кожному з ${checkpoints.length} КПП окремо для легкових, вантажних і автобусів та для кожного напрямку. Джерела: ${joinUa(sources, 'і')}. Сірий статус означає, що свіжих даних немає.`,
    },
    {
      q: `Які КПП на кордоні ${w} працюють цілодобово?`,
      a: partDay.length
        ? `Цілодобово: ${names(allDay) || 'немає'}. За графіком: ${partDay.map((c) => `${c.title_ua} (${c.working_hours})`).join(', ')}. Графік — за реєстром КПП, уточнюйте перед виїздом.`
        : `Усі ${checkpoints.length} КПП на кордоні ${w} працюють цілодобово (за реєстром КПП, уточнюйте перед виїздом).`,
    },
    {
      q: `Де на кордоні ${w} діє єЧерга?`,
      a: ech.length
        ? `Електронна черга (echerha.gov.ua) діє на КПП: ${ech.map((c) => `${c.title_ua} — для ${echerhaFor(c.slug)}`).join('; ')}. На решті переходів — жива черга.`
        : `Станом на грудень 2026 року єЧерга не публікує КПП на кордоні ${w}: тут діє жива черга в порядку прибуття.`,
    },
  ];
  if (heavy.length && heavy.length < checkpoints.length) {
    out.push({
      q: `Через які КПП на кордоні ${w} можна проїхати вантажівці понад 7,5 т?`,
      a: `За реєстром КПП вантажівки понад 7,5 т оформлюють: ${names(heavy)}. Категорії транспорту ще звіряються з ДПСУ — перевіряйте перед поїздкою.`,
    });
  }
  if (df.length) {
    out.push({
      q: `На яких КПП кордону ${w} є Duty Free?`,
      a: `За даними OpenStreetMap, Duty Free позначено поруч із КПП: ${names(df)}. Дані не перевірені офіційно, уточнюйте на місці.`,
    });
  }
  out.push({
    q: `Що потрібно для поїздки в ${TO_COUNTRY[corridor.country_to]} на авто?`,
    a: `Документи: ${DOCS_LINE}. Дороги ${OF_COUNTRY[corridor.country_to]}: ${ROAD_TOLL_NOTE[corridor.country_to]}.`,
  });
  return out;
}
