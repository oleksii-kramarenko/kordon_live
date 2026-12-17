// Best guess of the visitor's country, used only to preselect the «Звідки» switcher. Never redirects and never
// changes what search engines see: the static HTML is the same for everyone, this runs after render.
// Order: the visitor's own earlier choice (localStorage) → a geo endpoint, only if one is configured at build time
// (PUBLIC_GEO_API; the static site has none, so no request is made and the console stays clean) → browser
// language and time zone. Every step is wrapped: storage blocked, offline or a bad answer just falls through.

export const FROM_KEY = 'kl:from';
export type GeoSource = 'stored' | 'api' | 'language' | 'timezone' | 'default';
export interface GeoGuess {
  country: string;
  source: GeoSource;
}

const TZ_COUNTRY: Record<string, string> = {
  'Europe/Kyiv': 'UA',
  'Europe/Kiev': 'UA',
  'Europe/Uzhgorod': 'UA',
  'Europe/Zaporozhye': 'UA',
  'Europe/Simferopol': 'UA',
  'Europe/Warsaw': 'PL',
  'Europe/Bratislava': 'SK',
  'Europe/Budapest': 'HU',
  'Europe/Bucharest': 'RO',
  'Europe/Chisinau': 'MD',
  // Planned regions (regions.json → eu_external, na): only a guess for a «скоро» note, never a redirect.
  'Europe/Sofia': 'BG',
  'Europe/Belgrade': 'RS',
  'Europe/Zagreb': 'HR',
  'Europe/Sarajevo': 'BA',
  'Europe/Istanbul': 'TR',
  'America/Tijuana': 'MX',
  'America/Mexico_City': 'MX',
  'America/Monterrey': 'MX',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
};
const LANG_COUNTRY: Record<string, string> = { uk: 'UA', pl: 'PL', sk: 'SK', hu: 'HU', ro: 'RO', bg: 'BG', sr: 'RS', hr: 'HR', bs: 'BA', tr: 'TR' };
const ISO2 = /^[A-Z]{2}$/;

export function readStored(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): string | null {
  try {
    const v = storage?.getItem(FROM_KEY) ?? null;
    return v && ISO2.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function storeChoice(country: string, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  if (!ISO2.test(country)) return;
  try {
    storage?.setItem(FROM_KEY, country);
  } catch {
    /* private mode / storage disabled: the choice just is not remembered */
  }
}

/** From browser hints only (no network). Language region first («ro-MD» → MD), then language, then time zone. */
export function guessFromBrowser(languages: readonly string[], timeZone: string | undefined): GeoGuess | null {
  for (const l of languages) {
    const [lang, region] = l.split('-');
    if (region && ISO2.test(region.toUpperCase()) && LANG_COUNTRY[lang?.toLowerCase()] !== undefined) {
      return { country: region.toUpperCase(), source: 'language' };
    }
    const c = LANG_COUNTRY[lang?.toLowerCase()];
    if (c) return { country: c, source: 'language' };
  }
  if (timeZone && TZ_COUNTRY[timeZone]) return { country: TZ_COUNTRY[timeZone], source: 'timezone' };
  return null;
}

/** GET {api} → {"country":"PL"}; null on any problem (timeout 1.5 s). Called only when an endpoint is configured. */
export async function fetchGeo(api: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 1500) : null;
  try {
    const r = await fetchImpl(api, { signal: ctrl?.signal, headers: { Accept: 'application/json' }, credentials: 'omit' });
    if (!r.ok) return null;
    const j = (await r.json()) as { country?: unknown };
    return typeof j?.country === 'string' && ISO2.test(j.country) ? j.country : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function detectCountry(
  opts: {
    api?: string | null;
    storage?: Pick<Storage, 'getItem'>;
    languages?: readonly string[];
    timeZone?: string;
    fallback?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<GeoGuess> {
  const stored = readStored(opts.storage ?? globalThis.localStorage);
  if (stored) return { country: stored, source: 'stored' };
  const api = opts.api === undefined ? (import.meta.env.PUBLIC_GEO_API as string | undefined) || null : opts.api;
  if (api) {
    const c = await fetchGeo(api, opts.fetchImpl);
    if (c) return { country: c, source: 'api' };
  }
  let tz = opts.timeZone;
  try {
    tz ??= Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    /* no Intl time zone */
  }
  const b = guessFromBrowser(opts.languages ?? (globalThis.navigator?.languages || []), tz);
  return b ?? { country: opts.fallback ?? 'UA', source: 'default' };
}

/**
 * The visitor's guess mapped to the site's regions (regions.json): `live` — the region is served now; `planned` — it
 * is prepared in data/global/ but switched off (enabled: false), so the page may say «скоро», nothing else changes.
 */
export async function detectRegion(
  regionOf: (country: string) => { id: string; enabled: boolean } | null,
  opts: Parameters<typeof detectCountry>[0] = {},
): Promise<GeoGuess & { region: string | null; live: boolean }> {
  const g = await detectCountry(opts);
  const r = regionOf(g.country);
  return { ...g, region: r?.id ?? null, live: r?.enabled ?? false };
}
