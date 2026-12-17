// Single source of truth for the site's URL and brand (Block 3 of the 17.12.2026 sprint).
// Used by astro.config.mjs (`site`), BaseLayout (canonical, Open Graph), ld.ts (JSON-LD), sitemap.xml.ts, the header
// and the footer. The domain is NOT changed here: PUBLIC_SITE_URL overrides it per environment (e.g. a preview domain),
// otherwise the current production value below is used.

/** Current production origin. Change only when the domain changes (README → «Вихід на власний домен»). */
export const DEFAULT_SITE_URL = 'https://kordon.live';

type Env = Record<string, string | boolean | undefined>;

/** import.meta.env inside Astro / Vite; process.env while astro.config.mjs is evaluated and in Node tests. */
function readEnv(name: string): string | undefined {
  const meta = (import.meta as ImportMeta & { env?: Env }).env;
  const fromMeta = meta?.[name];
  if (typeof fromMeta === 'string' && fromMeta) return fromMeta;
  const proc = (globalThis as { process?: { env?: Env } }).process;
  const fromProc = proc?.env?.[name];
  return typeof fromProc === 'string' && fromProc ? fromProc : undefined;
}

/** «https://kordon.live» or PUBLIC_SITE_URL, always an http(s) origin without a trailing slash. */
export function resolveSiteUrl(raw: string | undefined = readEnv('PUBLIC_SITE_URL')): string {
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch {
      // fall through to the default
    }
  }
  return DEFAULT_SITE_URL;
}

export const SITE_URL: string = resolveSiteUrl();

export const BRAND = 'Kordon Live';
export const SITE_DESCRIPTION =
  'Карта й довідник 43 автомобільних пунктів пропуску України на кордонах з Польщею, Словаччиною, Угорщиною, Румунією та Молдовою: черги з офіційних джерел, графік роботи, маршрут.';
export const DEFAULT_OG_IMAGE = '/og-default.png';
export const DEFAULT_OG_ALT = `${BRAND} — моніторинг черг на кордоні України`;
export const LOCALE = 'uk_UA';

/** Absolute URL on this site: `site` is Astro.site (set from SITE_URL), SITE_URL when absent. */
export const absUrl = (path: string, site?: URL | string): string => new URL(path, site ?? SITE_URL).href;
