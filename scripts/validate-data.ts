// Validates src/data/*.json (checkpoints, corridors, partners, ads), public/data/live_status.json and public/ads.txt. Runs before every build.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { z } from 'astro/zod';
import { directionOf } from '../src/lib/status.ts';
import {
  SIDE_PAIR_MAX_M,
  SIDE_PAIR_MIN_M,
  adsConfigSchema,
  checkpointSchema,
  corridorSchema,
  liveStatusSchema,
  osmAmenitiesSchema,
  partnersSchema,
  publicHistorySchema,
  regionsSchema,
} from '../src/lib/schemas.ts';
import { distanceKm } from '../src/lib/geo.ts';
import { GUIDES } from '../src/lib/guides.ts';
import { founderConflicts } from '../src/lib/founders.ts';
import { DESC_MAX, DESC_MIN, TITLE_MAX } from '../src/lib/seo.ts';
import { checkGlobalConsistency, globalDocumentSchema, sourcesRegistrySchema } from '../src/lib/schema-v2.ts';

const EXPECTED_CHECKPOINTS = 43;
const EXPECTED_BY_CORRIDOR = { 'ua-pl': 9, 'ua-sk': 2, 'ua-hu': 6, 'ua-ro': 5, 'ua-md': 21 };

const read = (p: string): unknown => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);
const warnings: string[] = [];

function parse<T extends z.ZodType>(schema: T, data: unknown, label: string): z.infer<T> | null {
  const r = schema.safeParse(data);
  if (!r.success) fail(`${label}: ${z.prettifyError(r.error)}`);
  return r.success ? r.data : null;
}

const checkpoints = parse(z.array(checkpointSchema), read('src/data/checkpoints.json'), 'checkpoints.json') ?? [];
const corridors = parse(z.array(corridorSchema).length(5), read('src/data/corridors.json'), 'corridors.json') ?? [];
const live = parse(liveStatusSchema, read('public/data/live_status.json'), 'live_status.json');
const partners = parse(partnersSchema, read('src/data/partners.json'), 'partners.json');
const ads = parse(adsConfigSchema, read('src/data/ads.json'), 'ads.json');

// AdSense: once ads are switched on, public/ads.txt must authorise the same publisher (Google's ads.txt line).
if (ads?.enabled) {
  const pub = ads.publisher_id.replace(/^ca-/, '');
  const lines = readFileSync(new URL('../public/ads.txt', import.meta.url), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (!lines.some((l) => l.replace(/\s/g, '') === `google.com,${pub},DIRECT,f08c47fec0942fa0`))
    fail(`ads.txt: missing the line «google.com, ${pub}, DIRECT, f08c47fec0942fa0» required by ads.json → enabled`);
}

if (checkpoints.length !== EXPECTED_CHECKPOINTS) fail(`checkpoints.json: expected ${EXPECTED_CHECKPOINTS}, got ${checkpoints.length}`);

const dupes = (arr: string[]) => arr.filter((v, i) => arr.indexOf(v) !== i);
for (const key of ['id', 'slug'] as const) {
  const d = dupes(checkpoints.map((c) => c[key]));
  if (d.length) fail(`checkpoints.json: duplicate ${key}: ${d.join(', ')}`);
}
const coords = dupes(checkpoints.map((c) => `${c.lat},${c.lon}`));
if (coords.length) fail(`checkpoints.json: duplicate coordinates: ${coords.join('; ')}`);

for (const [corridor, n] of Object.entries(EXPECTED_BY_CORRIDOR)) {
  const got = checkpoints.filter((c) => c.corridor_slug === corridor).length;
  if (got !== n) fail(`checkpoints.json: ${corridor} expected ${n}, got ${got}`);
  const meta = corridors.find((c) => c.slug === corridor);
  if (!meta) fail(`corridors.json: missing ${corridor}`);
  else {
    if (meta.checkpoints_count !== got) fail(`corridors.json: ${corridor} checkpoints_count ${meta.checkpoints_count} != ${got}`);
    const missing = meta.checkpoint_slugs.filter((s) => !checkpoints.some((c) => c.slug === s && c.corridor_slug === corridor));
    if (missing.length) fail(`corridors.json: ${corridor} unknown checkpoint_slugs: ${missing.join(', ')}`);
  }
}

if (live) {
  const unknown = live.items.filter((i) => !checkpoints.some((c) => c.slug === i.slug && c.id === i.checkpoint_id));
  if (unknown.length) fail(`live_status.json: unknown checkpoints: ${[...new Set(unknown.map((i) => i.slug))].join(', ')}`);
  const pairs = dupes(live.items.map((i) => `${i.slug}/${i.vehicle_type}/${i.direction ?? directionOf(i.source_name)}`));
  if (pairs.length) fail(`live_status.json: duplicate entries: ${pairs.join(', ')}`);

  // ETL metrics (optional: older files have only ok / items / error). When present they must agree with the old fields.
  const srcs = live.sources ?? [];
  const sd = dupes(srcs.map((s) => s.id));
  if (sd.length) fail(`live_status.json: duplicate source id: ${sd.join(', ')}`);
  for (const s of srcs) {
    const where = `live_status.json: sources.${s.id}`;
    if (s.items_count !== undefined && s.items_count !== s.items) fail(`${where}: items_count ${s.items_count} != items ${s.items}`);
    if (s.status === 'ok' && !s.ok) fail(`${where}: status "ok" but ok: false`);
    if ((s.status === 'error' || s.status === 'disabled') && s.ok) fail(`${where}: status "${s.status}" but ok: true`);
    if (s.status && s.status !== 'ok' && !s.error) fail(`${where}: status "${s.status}" without an error message`);
    if (s.last_success_at && s.last_success_at > live.generated_at)
      warnings.push(`${where}: last_success_at ${s.last_success_at} is after generated_at ${live.generated_at}`);
  }
  if (live.etl) {
    const problemSources = srcs.filter((s) => s.status === 'error' || s.status === 'degraded').length;
    if (live.etl.status === 'ok' && (problemSources > 0 || live.etl.problems.length > 0))
      fail('live_status.json: etl.status is "ok" but there are problems / failing sources');
    if (live.etl.status === 'alert' && live.etl.problems.length === 0) fail('live_status.json: etl.status is "alert" without problems');
    if (live.etl.status === 'alert') warnings.push(`live_status.json: last collection run reported problems:\n  ${live.etl.problems.join('\n  ')}`);
  }
}

// Exact posts of both sides (optional): from OSM or verified by hand, never one point twice or a far-away match.
for (const c of checkpoints) {
  if (!c.side_a && !c.side_b) continue;
  if (c.side_a && c.side_b) {
    const m = Math.round(distanceKm(c.side_a, c.side_b) * 1000);
    if (m < SIDE_PAIR_MIN_M || m > SIDE_PAIR_MAX_M) fail(`checkpoints.json: ${c.slug}: side_a / side_b are ${m} m apart (allowed ${SIDE_PAIR_MIN_M}–${SIDE_PAIR_MAX_M} m)`);
    if (c.side_pair_distance_m !== undefined && Math.abs(c.side_pair_distance_m - m) > 5) fail(`checkpoints.json: ${c.slug}: side_pair_distance_m ${c.side_pair_distance_m} != ${m}`);
  } else if (c.side_pair_distance_m !== undefined) fail(`checkpoints.json: ${c.slug}: side_pair_distance_m without both sides`);
  for (const side of [c.side_a, c.side_b]) {
    if (side && distanceKm(side, c) > 10) fail(`checkpoints.json: ${c.slug}: a side post is ${distanceKm(side, c).toFixed(1)} km from the checkpoint`);
  }
}

// Duty Free zones from OSM (public/data/osm_amenities.json): known checkpoints, unique OSM ids.
const amenities = parse(osmAmenitiesSchema, read('public/data/osm_amenities.json'), 'osm_amenities.json');
if (amenities) {
  const ad = dupes(amenities.items.map((a) => a.osm_id));
  if (ad.length) fail(`osm_amenities.json: duplicate osm_id: ${ad.join(', ')}`);
  for (const a of amenities.items) {
    const cp = checkpoints.find((c) => c.slug === a.checkpoint_slug);
    if (!cp) fail(`osm_amenities.json: ${a.id}: unknown checkpoint_slug "${a.checkpoint_slug}"`);
    else if (distanceKm(a, cp) > 6) fail(`osm_amenities.json: ${a.id} is ${distanceKm(a, cp).toFixed(1)} km from ${cp.slug}`);
  }
}

// 24-hour history slice for the charts.
const history = parse(publicHistorySchema, read('public/data/queue_history.json'), 'public/data/queue_history.json');
if (history) {
  const unknownSeries = Object.keys(history.series).filter((k) => !checkpoints.some((c) => c.slug === k.split('/')[0]));
  if (unknownSeries.length) fail(`public/data/queue_history.json: unknown checkpoints: ${unknownSeries.join(', ')}`);
}

if (partners) {
  const ads = partners.checkpoint_ads;
  const d = dupes(ads.map((a) => a.id));
  if (d.length) fail(`partners.json: duplicate ad id: ${d.join(', ')}`);
  for (const a of ads) {
    if (a.checkpoint_slug && !checkpoints.some((c) => c.slug === a.checkpoint_slug)) fail(`partners.json: ${a.id}: unknown checkpoint_slug "${a.checkpoint_slug}"`);
  }
  // «Партнер-засновник КПП» is exclusive: one founder per category per checkpoint at any time.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());
  const slugsOf = (a: (typeof ads)[number]) =>
    a.checkpoint_slug ? [a.checkpoint_slug] : checkpoints.filter((c) => c.corridor_slug === a.corridor_slug).map((c) => c.slug);
  for (const c of founderConflicts(ads, slugsOf, today))
    fail(`partners.json: founder exclusivity: ${c.a} and ${c.b} are both «${c.category}» founders at ${c.slugs.join(', ')}`);
  const expired = ads.filter((a) => !a.hidden && a.active_until < today);
  if (expired.length) warnings.push(`partners.json: expired (not shown, can be removed): ${expired.map((a) => a.id).join(', ')}`);
}

// Regions (src/data/regions.json): schema, active region; the Ukrainian region must list exactly the 5 corridors.
const regions = parse(regionsSchema, read('src/data/regions.json'), 'regions.json');
const activeEntry = regions?.regions[regions.active];
const activeRegion = activeEntry?.enabled === true ? activeEntry : undefined;
if (activeRegion?.country === 'UA') {
  const want = [...new Set(checkpoints.map((c) => c.country_to))].sort().join(',');
  if ([...activeRegion.destinations].sort().join(',') !== want) fail(`regions.json: ua destinations must be ${want}`);
}
if (activeRegion?.native_corridor_ads) console.warn('regions.json: native_corridor_ads is ON for the active region');
// Planned regions (enabled: false) must point at pairs that exist in the global catalog, and stay out of production.
if (regions) {
  const catalogPath = new URL('../data/global/crossings_catalog.json', import.meta.url);
  const catalog = existsSync(catalogPath) ? (JSON.parse(readFileSync(catalogPath, 'utf8')) as { pairs?: Record<string, unknown> }) : null;
  for (const [id, r] of Object.entries(regions.regions)) {
    if (r.enabled) continue;
    if (!catalog) fail(`regions.json: ${id} is planned but data/global/crossings_catalog.json is missing (python3 scripts/build_global_catalog.py)`);
    else for (const p of r.pairs) if (!catalog.pairs?.[p]) fail(`regions.json: ${id} pair ${p} is not in data/global/crossings_catalog.json`);
    for (const c of r.countries) if (c === 'UA') fail(`regions.json: planned region ${id} must not include UA (production)`);
  }
  // data/global/: the registry against schema-v2, the catalog against the registry and regions.json.
  const registryPath = new URL('../data/global/sources_registry.json', import.meta.url);
  const registry = existsSync(registryPath) ? parse(sourcesRegistrySchema, JSON.parse(readFileSync(registryPath, 'utf8')), 'sources_registry.json') : null;
  if (catalog && registry) {
    const g = parse(globalDocumentSchema, catalog, 'crossings_catalog.json');
    if (g) for (const m of checkGlobalConsistency(catalog as never, registry, regions.regions as never)) fail(`data/global: ${m}`);
  }
}

// «Довідник водія»: every page in src/pages/guides has a registry entry (sitemap, index) and fits the SEO limits.
const guidePages = readdirSync(new URL('../src/pages/guides/', import.meta.url))
  .filter((f) => f.endsWith('.astro') && f !== 'index.astro')
  .map((f) => f.replace(/\.astro$/, ''));
for (const p of guidePages) if (!GUIDES.some((g) => g.slug === p)) fail(`guides: src/pages/guides/${p}.astro has no entry in src/lib/guides.ts`);
for (const g of GUIDES) {
  if (!guidePages.includes(g.slug)) fail(`guides: ${g.slug} has no page src/pages/guides/${g.slug}.astro`);
  if (g.title.length > TITLE_MAX) fail(`guides: ${g.slug} title is ${g.title.length} chars (max ${TITLE_MAX})`);
  if (g.description.length < DESC_MIN || g.description.length > DESC_MAX)
    fail(`guides: ${g.slug} description is ${g.description.length} chars (need ${DESC_MIN}–${DESC_MAX})`);
}
const gd = dupes(GUIDES.map((g) => g.slug));
if (gd.length) fail(`guides: duplicate slug: ${gd.join(', ')}`);

if (warnings.length) console.warn(`! ${warnings.join('\n! ')}`);
if (errors.length) {
  console.error(`✗ Data validation failed:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(`✓ Data OK: ${checkpoints.length} checkpoints (unique slugs), ${corridors.length} corridors, ${live?.items.length ?? 0} live status items, ${partners?.checkpoint_ads.length ?? 0} partner ads, ${GUIDES.length} guides`);
