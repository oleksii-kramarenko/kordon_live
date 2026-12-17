// schema.org JSON-LD builders (emitted in <head> by BaseLayout).
import type { Checkpoint, Corridor } from './schemas.ts';
import { REGION } from './regions.ts';
import { BRAND, DEFAULT_OG_IMAGE, SITE_DESCRIPTION, absUrl } from './site.ts';

const abs = (site: URL | undefined, path: string) => absUrl(path, site);

/** schema.org WebSite for the home page. No SearchAction: the checkpoint search works in the browser, without a URL. */
export function websiteLd(site: URL | undefined) {
  const url = abs(site, '/');
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${url}#website`,
    name: BRAND,
    url,
    description: SITE_DESCRIPTION,
    inLanguage: 'uk',
    publisher: { '@type': 'Organization', name: BRAND, url, logo: { '@type': 'ImageObject', url: abs(site, '/favicon.svg') } },
  };
}

export function breadcrumbLd(site: URL | undefined, items: { name: string; href: string }[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: abs(site, it.href) })),
  };
}

export function placeLd(site: URL | undefined, c: Checkpoint, corridor: Corridor) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Place',
    '@id': `${abs(site, `/${c.corridor_slug}/${c.slug}`)}#place`,
    name: `Пункт пропуску ${c.title_ua}`,
    alternateName: [c.name_en, `${c.name_ua} — ${c.name_neighbor}`],
    description: c.description_ua,
    url: abs(site, `/${c.corridor_slug}/${c.slug}`),
    geo: { '@type': 'GeoCoordinates', latitude: c.lat, longitude: c.lon },
    address: { '@type': 'PostalAddress', addressCountry: REGION.address_country, addressLocality: c.name_ua },
    containedInPlace: { '@type': 'Country', name: REGION.contained_in_ua },
    hasMap: `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lon}`,
    publicAccess: true,
    isAccessibleForFree: true,
    ...(c.working_hours === '24/7'
      ? {
          openingHoursSpecification: {
            '@type': 'OpeningHoursSpecification',
            dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
            opens: '00:00',
            closes: '23:59',
          },
        }
      : {
          openingHoursSpecification: {
            '@type': 'OpeningHoursSpecification',
            dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
            opens: c.working_hours.split('–')[0],
            closes: c.working_hours.split('–')[1],
          },
        }),
    additionalProperty: [{ '@type': 'PropertyValue', name: 'Кордон', value: corridor.name_ua }],
  };
}

export function faqLd(faq: Checkpoint['faq']) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  };
}

export function itemListLd(site: URL | undefined, corridor: Corridor, checkpoints: Checkpoint[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: `Пункти пропуску: ${corridor.name_ua}`,
    numberOfItems: checkpoints.length,
    itemListElement: checkpoints.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.title_ua,
      url: abs(site, `/${c.corridor_slug}/${c.slug}`),
    })),
  };
}

/** schema.org Article for a «Довідник водія» guide. Dates are ISO (YYYY-MM-DD), Europe/Kyiv. */
export function articleLd(
  site: URL | undefined,
  a: { path: string; headline: string; description: string; published: string; updated: string; image?: string; sections?: string[] },
) {
  const url = abs(site, a.path);
  const org = { '@type': 'Organization', name: BRAND, url: abs(site, '/') };
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    '@id': `${url}#article`,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    headline: a.headline.length > 110 ? a.headline.slice(0, 109).trimEnd() + '…' : a.headline,
    description: a.description,
    inLanguage: 'uk',
    datePublished: `${a.published}T09:00:00+02:00`,
    dateModified: `${a.updated}T09:00:00+02:00`,
    image: [abs(site, a.image ?? DEFAULT_OG_IMAGE)],
    author: org,
    publisher: { ...org, logo: { '@type': 'ImageObject', url: abs(site, '/favicon.svg') } },
    ...(a.sections?.length ? { articleSection: a.sections } : {}),
    isAccessibleForFree: true,
  };
}
