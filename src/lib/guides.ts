// «Довідник водія» (/guides): one registry for the guides index, each guide page (title, description, JSON-LD dates),
// the related-guides block and sitemap.xml. A new guide = a new entry here + src/pages/guides/<slug>.astro.
// scripts/validate-data.ts checks that every page has an entry and the SEO limits (title ≤ 60, description 140–155).
import type { CORRIDOR_SLUGS } from './schemas.ts';

type CorridorSlug = (typeof CORRIDOR_SLUGS)[number];

export interface Guide {
  /** URL part: /guides/{slug}. Stable after publication (or add a redirect in vercel.json). */
  slug: string;
  /** <title>, ≤ 60 characters. */
  title: string;
  /** H1 and schema.org Article headline. */
  h1: string;
  /** Meta description, 140–155 characters. */
  description: string;
  /** Short teaser for the guides index card. */
  teaser: string;
  /** ISO dates (Europe/Kyiv) for Article JSON-LD and the «Оновлено» line. */
  published: string;
  updated: string;
  readingMin: number;
  /** Corridors the guide links to in its «Коридори» block. */
  corridors: CorridorSlug[];
  icon: string;
}

export const GUIDES_PATH = '/guides';
export const GUIDES_NAME = 'Довідник водія';

export const GUIDES: Guide[] = [
  {
    slug: 'echerha-yak-zapysatysya',
    title: 'єЧерга на кордоні: як записатися — інструкція',
    h1: 'Як працює єЧерга на кордоні України: покрокова інструкція для водіїв та перевізників',
    description:
      'Як записатися в єЧергу на кордоні: де вона працює, що підготувати, як обрати КПП і час, стежити за статусом та не пропустити виклик. Чекліст для водіїв.',
    teaser: 'Де працює електронна черга, що підготувати перед реєстрацією, як записатися й не пропустити виклик до пункту пропуску.',
    published: '2026-12-16',
    updated: '2026-12-16',
    readingMin: 7,
    corridors: ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'],
    icon: '🧾',
  },
  {
    slug: 'dokumenty-dlya-peretynu-kordonu-avto',
    title: 'Документи для виїзду за кордон на авто: чекліст',
    h1: 'Які документи потрібні для виїзду за кордон на авто: Зелена картка, технічний огляд, довіреність',
    description:
      'Чекліст документів для виїзду за кордон на авто: паспорт, посвідчення водія, техпаспорт, Зелена картка, довіреність, техогляд і віньєтки країн-сусідів.',
    teaser: 'Паспорт, посвідчення водія, техпаспорт, Зелена картка, довіреність на чуже авто, техогляд і віньєтки — що перевірити перед поїздкою.',
    published: '2026-12-16',
    updated: '2026-12-16',
    readingMin: 8,
    corridors: ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'],
    icon: '📄',
  },
  {
    slug: 'yak-obyikhaty-chergy-na-kordoni',
    title: 'Як обрати вільний пункт пропуску і не стояти в черзі',
    h1: 'Як обрати найвільніший пункт пропуску та не стояти в черзі: огляд коридорів PL, SK, HU, RO, MD',
    description:
      'Як обрати найвільніший КПП: читаємо офіційну чергу й тренд, рахуємо дорогу, перевіряємо графік і транспорт. Огляд кордонів з PL, SK, HU, RO та MD.',
    teaser: 'Алгоритм вибору КПП за живою чергою та трендом і короткий огляд усіх пʼяти коридорів: Польща, Словаччина, Угорщина, Румунія, Молдова.',
    published: '2026-12-16',
    updated: '2026-12-16',
    readingMin: 9,
    corridors: ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'],
    icon: '🧭',
  },
  {
    slug: 'zelena-kartka-dlya-vyizdu-za-kordon',
    title: 'Зелена картка для виїзду за кордон: як оформити і перевірити',
    h1: 'Зелена картка для поїздки за кордон на авто: як оформити, перевірити поліс і що робити у разі ДТП',
    description:
      'Зелена картка для поїздки за кордон на авто: що це, коли потрібна, як оформити й перевірити поліс у МТСБУ, що робити при ДТП. Чекліст перед виїздом.',
    teaser: 'Що покриває «Зелена картка», як обрати строк і країни, де перевірити поліс, чому варто мати копію офлайн і як діяти у разі ДТП.',
    published: '2026-12-17',
    updated: '2026-12-17',
    readingMin: 6,
    corridors: ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'],
    icon: '🟩',
  },
  {
    slug: 'e-vinyetky-platni-dorohy-eu',
    title: 'Віньєтки та платні дороги ЄС і Молдови: де купити онлайн',
    h1: 'Електронні віньєтки та платні дороги після кордону: Польща, Словаччина, Угорщина, Румунія, Молдова',
    description:
      'Віньєтки та платні дороги Польщі, Словаччини, Угорщини, Румунії й Молдови: де купити онлайн на офіційних сайтах, як не помилитися з номером авто.',
    teaser: 'Де після кордону потрібна віньєтка, а де оплата за ділянку, як купити її на офіційному сайті й не помилитися з номером та категорією.',
    published: '2026-12-17',
    updated: '2026-12-17',
    readingMin: 6,
    corridors: ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'],
    icon: '🛣️',
  },
];

export const guidePath = (g: Pick<Guide, 'slug'>) => `${GUIDES_PATH}/${g.slug}`;

export function guideBySlug(slug: string): Guide {
  const g = GUIDES.find((x) => x.slug === slug);
  if (!g) throw new Error(`Unknown guide: ${slug}`);
  return g;
}

/** «16 грудня 2026» for an ISO date. */
export const formatDateUa = (iso: string) =>
  new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Kyiv' })
    .format(new Date(`${iso}T12:00:00Z`))
    .replace(/\s*р\.$/, '');
