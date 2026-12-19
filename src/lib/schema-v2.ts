// Universal border data schema, version 2 (docs/UNIVERSAL_BORDER_SCHEMA.md).
// Separate from src/lib/schemas.ts: the Ukrainian site keeps its own formats; v2 is the common shape for
// data/global/ and the global adapters (scripts/adapters_global/). The Python mirror of these rules is
// scripts/validate_global_v2.py; both are run over tests/fixtures/global_v2_contract.json.
import { z } from 'astro/zod';
import { COORD_PRECISION, LANE_CATEGORIES, type Checkpoint, type OsmAmenity } from './schemas.ts';

export const SCHEMA_VERSION = 2 as const;

const iso2 = z.string().regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2, upper case');
const rawText = z.string().min(1).max(200).regex(/^[^<>\u0000-\u001f]*$/, 'plain one-line text');
const osmId = z.string().regex(/^(node|way|relation)\/\d{1,15}$/);

/** Lane categories: the 9 Ukrainian ones plus categories that only exist elsewhere (US/CA programmes, pedestrians). */
export const LANE_CATEGORIES_V2 = [...LANE_CATEGORIES, 'fast_commercial', 'trusted_traveller', 'ready_lane', 'pedestrian'] as const;
export type LaneCategoryV2 = (typeof LANE_CATEGORIES_V2)[number];
export const VEHICLE_CLASSES = ['passenger', 'bus', 'truck', 'pedestrian'] as const;
/**
 * What the number means:
 * - wait_minutes — a measured or estimated wait in minutes (0 only if the source says so);
 * - wait_upper_bound — «under N» (granica.gov.pl «0 h» → 60, police.hu «no wait over 15 min» → 15);
 * - wait_hours — the source gives whole hours; wait_min is hours × 60;
 * - queue_vehicles — only a vehicle count;
 * - status_only — no number: closed, suspended, «No delay» without a value, unknown.
 */
export const METRIC_TYPES = ['wait_minutes', 'wait_upper_bound', 'wait_hours', 'queue_vehicles', 'status_only'] as const;
export const LICENSE_STATUS = ['open_licence', 'public_domain', 'public_page', 'review_required'] as const;
export const ANCHOR_PRECISION = ['registry', 'source_feed', 'unverified'] as const;

export const sideV2Schema = z.object({
  country: iso2,
  name: z.string().min(2).max(120),
  local_name: z.string().min(2).max(120).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  osm_id: osmId.optional(),
  coord_precision: z.enum(COORD_PRECISION),
  side_verified: z.boolean(),
  source: z.enum(['osm_odbl', 'verified']),
});

const ring = z.array(z.tuple([z.number(), z.number()])).min(4);
export const amenityV2Schema = z.object({
  osm_id: osmId,
  name: z.string().min(1).max(120).optional(),
  operator: z.string().min(1).max(120).optional(),
  hours: z.string().min(1).max(120).optional(),
  side: z.enum(['a', 'b', 'neutral_zone', 'unknown']),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  geometry: z
    .discriminatedUnion('type', [
      z.object({ type: z.literal('Polygon'), coordinates: z.array(ring).min(1) }),
      z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(ring).min(1)).min(1) }),
    ])
    .optional(),
  source: z.literal('osm_odbl'),
  verified: z.boolean(),
});

export const crossingSchema = z
  .object({
    id: z.string().regex(/^[a-z]{2}-[a-z]{2}-[a-z0-9-]{2,80}$/),
    region: z.string().regex(/^[a-z][a-z_]{1,15}$/),
    country_a: iso2,
    country_b: iso2,
    name: z.string().min(2).max(160),
    local_names: z.record(iso2, z.string().min(1).max(120)).optional(),
    /** Where the crossing is, if any source says so. Never invented: absent when no source gives coordinates. */
    anchor: z
      .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), precision: z.enum(ANCHOR_PRECISION) })
      .nullable(),
    side_a: sideV2Schema.optional(),
    side_b: sideV2Schema.optional(),
    side_pair_distance_m: z.number().int().min(0).max(100000).optional(),
    vehicle_classes: z.array(z.enum(VEHICLE_CLASSES)).max(4),
    hours: z.string().min(1).max(60).optional(),
    source_ids: z.array(z.string().regex(/^[a-z0-9_]{2,40}$/)).min(1),
    amenities: z.object({ duty_free: z.array(amenityV2Schema).max(50) }),
  })
  .superRefine((c, ctx) => {
    if (c.country_a === c.country_b) ctx.addIssue({ code: 'custom', message: 'country_a must differ from country_b' });
    if (c.side_a && c.side_a.country !== c.country_a) ctx.addIssue({ code: 'custom', message: 'side_a.country must be country_a' });
    if (c.side_b && c.side_b.country !== c.country_b) ctx.addIssue({ code: 'custom', message: 'side_b.country must be country_b' });
  });

export const observationSchema = z
  .object({
    crossing_id: z.string(),
    source_id: z.string().regex(/^[a-z0-9_]{2,40}$/),
    from_country: iso2,
    to_country: iso2,
    vehicle_class: z.enum(VEHICLE_CLASSES),
    lane_category: z.enum(LANE_CATEGORIES_V2),
    lane_label_raw: rawText.nullable(),
    metric_type: z.enum(METRIC_TYPES),
    wait_min: z.number().int().min(0).max(43200).nullable(),
    lanes_open: z.number().int().min(0).max(200).nullable(),
    queue_vehicles: z.number().int().min(0).max(50000).nullable(),
    status_raw: rawText.nullable(),
    /** The source's own timestamp; null when the source publishes none (then freshness counts from ingested_at). */
    observed_at: z.iso.datetime().nullable(),
    ingested_at: z.iso.datetime(),
    freshness_ttl_min: z.number().int().min(5).max(1440),
    license_status: z.enum(LICENSE_STATUS),
  })
  .superRefine((o, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (o.from_country === o.to_country) issue('from_country must differ from to_country');
    const waitMetric = o.metric_type === 'wait_minutes' || o.metric_type === 'wait_upper_bound' || o.metric_type === 'wait_hours';
    if (waitMetric && o.wait_min === null) issue(`${o.metric_type} needs wait_min`);
    if (o.metric_type === 'wait_hours' && o.wait_min !== null && o.wait_min % 60 !== 0) issue('wait_hours must be whole hours');
    if (o.metric_type === 'queue_vehicles' && o.queue_vehicles === null) issue('queue_vehicles metric needs queue_vehicles');
    if (o.metric_type === 'status_only' && (o.wait_min !== null || o.status_raw === null)) issue('status_only: no wait_min, status_raw required');
    if (o.observed_at && Date.parse(o.observed_at) > Date.parse(o.ingested_at) + 10 * 60_000) issue('observed_at is in the future');
  });

export const globalDocumentSchema = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    generated_at: z.iso.datetime(),
    crossings: z.array(crossingSchema).max(5000),
    observations: z.array(observationSchema).max(50000),
  })
  .superRefine((d, ctx) => {
    const ids = new Set<string>();
    for (const c of d.crossings) {
      if (ids.has(c.id)) ctx.addIssue({ code: 'custom', message: `duplicate crossing id ${c.id}` });
      ids.add(c.id);
    }
    for (const o of d.observations) {
      if (!ids.has(o.crossing_id)) ctx.addIssue({ code: 'custom', message: `observation for unknown crossing ${o.crossing_id}` });
    }
  });

// ---------- data/global/sources_registry.json ----------

export const ADAPTER_STATUS = ['production', 'offline_tested', 'planned', 'not_integrated'] as const;
const direction = z.string().regex(/^([A-Z]{2}|neighbour)->([A-Z]{2}|neighbour)$/, '«PL->UA», «RO->neighbour» …');

export const queueSourceSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_]{2,40}$/),
    name: z.string().min(2).max(200),
    countries: z.array(iso2).min(1),
    url: z.string().url().startsWith('https://'),
    alt_urls: z.array(z.string().url().startsWith('https://')).optional(),
    format: z.enum(['json', 'html', 'xml', 'csv', 'datex2_xml']),
    metrics: z.array(z.enum(METRIC_TYPES)),
    supports_sublanes: z.boolean(),
    sublane_categories: z.array(z.enum(LANE_CATEGORIES_V2)),
    supports_lanes_open: z.boolean(),
    directions: z.array(direction),
    freshness_ttl_min: z.number().int().min(5).max(1440),
    license_status: z.enum(LICENSE_STATUS),
    licence: z.string().min(2).max(120).optional(),
    adapter_status: z.enum(ADAPTER_STATUS),
    adapter: z.string().min(2).max(160).nullable(),
    reason: z.string().min(2).max(400).optional(),
  })
  .superRefine((s, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message: `${s.id}: ${message}` });
    const working = s.adapter_status === 'production' || s.adapter_status === 'offline_tested';
    if (working && !s.adapter) issue(`${s.adapter_status} needs an adapter path`);
    if (!working && s.adapter) issue(`${s.adapter_status} must not name an adapter`);
    if (!working && !s.reason) issue(`${s.adapter_status} needs a reason`);
    if (s.supports_sublanes && s.sublane_categories.length === 0) issue('supports_sublanes without sublane_categories');
  });

export const sourcesRegistrySchema = z
  .object({ schema_version: z.literal(SCHEMA_VERSION), updated: z.iso.date(), note: z.string(), sources: z.array(queueSourceSchema).min(1) })
  .superRefine((r, ctx) => {
    const ids = new Set<string>();
    for (const s of r.sources) {
      if (ids.has(s.id)) ctx.addIssue({ code: 'custom', message: `duplicate source id ${s.id}` });
      ids.add(s.id);
    }
  });
export type QueueSource = z.infer<typeof queueSourceSchema>;

type CatalogLike = {
  regions?: Record<string, { enabled: boolean; status: string; pairs: string[] }>;
  pairs?: Record<string, { region: string; crossings: number; with_both_sides: number; with_open_queue_source: number }>;
  crossings: (Crossing & {
    catalog?: { pair: string; live_queue: boolean; queue_sources: { id: string; adapter_status: string; license_status: string; open: boolean }[] };
  })[];
  observations: { source_id: string }[];
};
type PlannedLike = Record<string, { enabled: boolean; status: string; pairs: string[]; queue_source_ids?: string[] }>;

/**
 * Cross-file consistency of data/global/ (what the Zod schemas alone cannot see): every source id of the catalog
 * exists in the registry with the same adapter / licence state; regions and pairs of the catalog match regions.json;
 * the per-pair stats match the crossings; no live queue and no observation while a region is off. → list of problems.
 */
export function checkGlobalConsistency(catalog: CatalogLike, registry: { sources: QueueSource[] }, regions: PlannedLike): string[] {
  const out: string[] = [];
  const src = new Map(registry.sources.map((s) => [s.id, s]));
  const planned = Object.entries(regions).filter(([, r]) => !r.enabled);
  for (const [id, r] of planned) {
    const c = catalog.regions?.[id];
    if (!c) out.push(`catalog: region ${id} missing (python3 scripts/build_global_catalog.py)`);
    else {
      if (c.enabled !== r.enabled || c.status !== r.status) out.push(`catalog: region ${id} is ${c.status}/${c.enabled}, regions.json says ${r.status}/${r.enabled}`);
      if ([...c.pairs].sort().join() !== [...r.pairs].sort().join()) out.push(`catalog: region ${id} pairs differ from regions.json`);
    }
    for (const q of r.queue_source_ids ?? []) if (!src.has(q)) out.push(`regions.json: ${id} queue source ${q} is not in sources_registry.json`);
  }
  for (const id of Object.keys(catalog.regions ?? {})) if (!regions[id]) out.push(`catalog: region ${id} is not in regions.json`);
  const perPair = new Map<string, { n: number; sides: number; open: number }>();
  for (const c of catalog.crossings) {
    for (const s of c.source_ids) if (!src.has(s)) out.push(`${c.id}: source_ids ${s} is not in sources_registry.json`);
    const cat = c.catalog;
    if (!cat) {
      out.push(`${c.id}: no catalog block`);
      continue;
    }
    if (cat.live_queue) out.push(`${c.id}: live_queue must stay false while the region is off`);
    const region = regions[c.region];
    if (!region) out.push(`${c.id}: region ${c.region} is not in regions.json`);
    else if (!region.pairs.includes(cat.pair)) out.push(`${c.id}: pair ${cat.pair} is not a pair of region ${c.region}`);
    if (cat.pair !== `${c.country_a}-${c.country_b}`) out.push(`${c.id}: pair ${cat.pair} ≠ ${c.country_a}-${c.country_b}`);
    for (const q of cat.queue_sources) {
      const s = src.get(q.id);
      if (!s) out.push(`${c.id}: queue source ${q.id} is not in sources_registry.json`);
      else {
        if (s.adapter_status !== q.adapter_status) out.push(`${c.id}: ${q.id} adapter_status ${q.adapter_status} ≠ registry ${s.adapter_status}`);
        if (s.license_status !== q.license_status) out.push(`${c.id}: ${q.id} license_status ${q.license_status} ≠ registry ${s.license_status}`);
        if (!s.countries.includes(c.country_a) && !s.countries.includes(c.country_b)) out.push(`${c.id}: ${q.id} does not cover ${cat.pair}`);
      }
    }
    const p = perPair.get(cat.pair) ?? { n: 0, sides: 0, open: 0 };
    p.n++;
    if (c.side_a && c.side_b) p.sides++;
    if (cat.queue_sources.some((q) => q.open)) p.open++;
    perPair.set(cat.pair, p);
  }
  for (const [pair, st] of Object.entries(catalog.pairs ?? {})) {
    const p = perPair.get(pair) ?? { n: 0, sides: 0, open: 0 };
    if (st.crossings !== p.n || st.with_both_sides !== p.sides || st.with_open_queue_source !== p.open)
      out.push(`catalog: stats of ${pair} (${st.crossings}/${st.with_both_sides}/${st.with_open_queue_source}) ≠ crossings (${p.n}/${p.sides}/${p.open})`);
  }
  if (planned.length && catalog.observations.length) out.push('catalog: observations must stay empty while every global region is off');
  for (const o of catalog.observations) if (!src.has(o.source_id)) out.push(`observation source ${o.source_id} is not in sources_registry.json`);
  return out;
}

export type SideV2 = z.infer<typeof sideV2Schema>;
export type AmenityV2 = z.infer<typeof amenityV2Schema>;
export type Crossing = z.infer<typeof crossingSchema>;
export type Observation = z.infer<typeof observationSchema>;
export type GlobalDocument = z.infer<typeof globalDocumentSchema>;

/** Fresh = the source's time (or ingestion time when the source gives none) is within freshness_ttl_min. */
export function isFresh(o: Observation, now: number = Date.now()): boolean {
  const t = Date.parse(o.observed_at ?? o.ingested_at);
  return Number.isFinite(t) && now - t <= o.freshness_ttl_min * 60_000;
}

// ---------- Ukrainian data → v2 (proves the 43 checkpoints fit the universal format) ----------

/** Same ids as data/global/sources_registry.json. */
export const UA_SOURCES: { match: RegExp; id: string; license: (typeof LICENSE_STATUS)[number] }[] = [
  { match: /єЧерга/i, id: 'ua_echerha', license: 'review_required' },
  { match: /Straż Graniczna|granica/i, id: 'pl_granica', license: 'public_page' },
  { match: /Poliția de Frontieră/i, id: 'ro_traficonline', license: 'public_page' },
  { match: /Rendőrség|Határinfó/i, id: 'hu_hatarinfo', license: 'public_page' },
];

type UaLane = { label: string; lane_category?: string; vehicles_cnt: number | null; wait_min: number | null; wait_kind?: string };
export type UaLiveItem = {
  slug: string;
  vehicle_type: 'car' | 'truck' | 'bus';
  direction?: 'exit' | 'entry';
  official_vehicles_cnt: number | null;
  official_wait_min: number | null;
  wait_kind?: string;
  source_name: string;
  stale_after_min?: number;
  status?: string;
  updated_at: string;
  lanes?: UaLane[];
};

const VEHICLE_OF = { car: 'passenger', truck: 'truck', bus: 'bus' } as const;
const AGGREGATE_CATEGORY = { car: 'passenger', truck: 'loaded_truck', bus: 'other' } as const;

export function checkpointToCrossing(c: Checkpoint, amenities: OsmAmenity[] = []): Crossing {
  const classes: Crossing['vehicle_classes'] = [];
  if (c.vehicles.car) classes.push('passenger');
  if (c.vehicles.bus) classes.push('bus');
  if (c.vehicles.truck_under_7_5t || c.vehicles.truck_over_7_5t) classes.push('truck');
  if (c.vehicles.pedestrian) classes.push('pedestrian');
  const side = (s: NonNullable<Checkpoint['side_a']>, country: string): SideV2 => ({ ...s, country });
  return {
    id: c.id,
    region: 'ua',
    country_a: 'UA',
    country_b: c.country_to,
    name: `${c.name_ua} – ${c.name_neighbor}`,
    local_names: { UA: c.name_ua, [c.country_to]: c.name_neighbor },
    anchor: { lat: c.lat, lon: c.lon, precision: 'registry' },
    ...(c.side_a ? { side_a: side(c.side_a, 'UA') } : {}),
    ...(c.side_b ? { side_b: side(c.side_b, c.country_to) } : {}),
    ...(c.side_pair_distance_m !== undefined ? { side_pair_distance_m: c.side_pair_distance_m } : {}),
    vehicle_classes: classes,
    hours: c.working_hours,
    source_ids: ['ua_registry'],
    amenities: {
      duty_free: amenities
        .filter((a) => a.checkpoint_slug === c.slug)
        .map((a) => ({
          osm_id: a.osm_id,
          ...(a.name ? { name: a.name } : {}),
          ...(a.operator ? { operator: a.operator } : {}),
          ...(a.hours ? { hours: a.hours } : {}),
          side: a.side === 'ua' ? 'a' : a.side === 'neighbor' ? 'b' : a.side,
          lat: a.lat,
          lon: a.lon,
          ...(a.geometry ? { geometry: a.geometry } : {}),
          source: 'osm_odbl',
          verified: a.verified,
        })),
    },
  };
}

function metricOf(kind: string | undefined, wait: number | null, count: number | null) {
  if (kind === 'under_one_hour') return { metric_type: 'wait_upper_bound' as const, wait_min: 60, status_raw: null };
  if (wait !== null && kind !== 'unknown' && kind !== 'no_data') return { metric_type: 'wait_minutes' as const, wait_min: wait, status_raw: null };
  if (count !== null) return { metric_type: 'queue_vehicles' as const, wait_min: null, status_raw: null };
  return { metric_type: 'status_only' as const, wait_min: null, status_raw: kind ?? 'unknown' };
}

/** One live_status.json item → v2 observations: one per lane when the source splits lanes, else one aggregate. */
export function liveItemToObservations(item: UaLiveItem, crossing: Crossing, ingestedAt: string): Observation[] {
  const src = UA_SOURCES.find((s) => s.match.test(item.source_name)) ?? { id: 'ua_other', license: 'review_required' as const };
  const exit = (item.direction ?? 'exit') === 'exit';
  const base = {
    crossing_id: crossing.id,
    source_id: src.id,
    from_country: exit ? crossing.country_a : crossing.country_b,
    to_country: exit ? crossing.country_b : crossing.country_a,
    vehicle_class: VEHICLE_OF[item.vehicle_type],
    lanes_open: null,
    observed_at: item.updated_at,
    ingested_at: ingestedAt,
    freshness_ttl_min: item.stale_after_min ?? 120,
    license_status: src.license,
  };
  // granica.gov.pl publishes whole hours only: say so instead of pretending minute precision.
  const hours = <T extends { metric_type: string; wait_min: number | null }>(o: T): T =>
    src.id === 'pl_granica' && o.metric_type === 'wait_minutes' && o.wait_min !== null && o.wait_min % 60 === 0
      ? { ...o, metric_type: 'wait_hours' }
      : o;
  const lanes = item.lanes ?? [];
  if (lanes.length) {
    return lanes.map((l) => hours({
      ...base,
      lane_category: (LANE_CATEGORIES as readonly string[]).includes(l.lane_category ?? '') ? (l.lane_category as LaneCategoryV2) : 'other',
      lane_label_raw: l.label,
      queue_vehicles: l.vehicles_cnt,
      ...metricOf(l.wait_kind, l.wait_min, l.vehicles_cnt),
    }));
  }
  return [
    hours({
      ...base,
      lane_category: AGGREGATE_CATEGORY[item.vehicle_type],
      lane_label_raw: null,
      queue_vehicles: item.official_vehicles_cnt,
      ...metricOf(item.status === 'no_data' ? 'no_data' : item.wait_kind, item.official_wait_min, item.official_vehicles_cnt),
    }),
  ];
}
