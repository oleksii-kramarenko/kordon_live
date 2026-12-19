// Shared data schemas. Used by scripts/validate-data.ts (prebuild check)
// and src/content.config.ts (Astro content collections), so both validate the same rules.
import { z } from 'astro/zod';

export const CORRIDOR_SLUGS = ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'] as const;
export const COUNTRY_TO = ['PL', 'SK', 'HU', 'RO', 'MD'] as const;
export const CORRIDOR_COUNTRY: Record<(typeof CORRIDOR_SLUGS)[number], (typeof COUNTRY_TO)[number]> = { 'ua-pl': 'PL', 'ua-sk': 'SK', 'ua-hu': 'HU', 'ua-ro': 'RO', 'ua-md': 'MD' };

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase latin, digits and single hyphens');

/**
 * Exact position of one border post (side_a = Ukrainian post, side_b = the neighbour's post), WGS84. Only from real
 * OpenStreetMap geometry (scripts/discover_osm_data.py --apply-ua, source "osm_odbl") or checked by hand ("verified").
 * Never shifted artificially: where a side is unknown the field is absent and the site shows one pin with both names.
 */
export const COORD_PRECISION = ['exact_osm', 'terminal_center', 'unverified'] as const;
export const borderSideSchema = z.object({
  name: z.string().min(2).max(120),
  local_name: z.string().min(2).max(120).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  osm_id: z.string().regex(/^(node|way|relation)\/\d{1,15}$/).optional(),
  coord_precision: z.enum(COORD_PRECISION),
  side_verified: z.boolean(),
  source: z.enum(['osm_odbl', 'verified']),
});
export type BorderSide = z.infer<typeof borderSideSchema>;

/** Quality bounds for a pair of posts: closer than this means one point twice, farther means a wrong match. */
export const SIDE_PAIR_MIN_M = 15;
export const SIDE_PAIR_MAX_M = 8000;

export const checkpointSchema = z
  .object({
    id: z.string().regex(/^ua-(pl|sk|hu|ro|md)-\d{2}$/),
    slug,
    corridor_slug: z.enum(CORRIDOR_SLUGS),
    name_ua: z.string().min(2),
    name_neighbor: z.string().min(2),
    name_neighbor_ua: z.string().min(2),
    name_en: z.string().min(2),
    title_ua: z.string().min(5),
    country_from: z.literal('UA'),
    country_to: z.enum(COUNTRY_TO),
    // Bounding box of Ukraine's western/south-western border area.
    lat: z.number().min(45).max(52.5),
    lon: z.number().min(22).max(30.5),
    vehicles: z.object({
      car: z.boolean(),
      truck_under_7_5t: z.boolean(),
      truck_over_7_5t: z.boolean(),
      bus: z.boolean(),
      pedestrian: z.boolean(),
    }),
    working_hours: z.string().regex(/^(24\/7|\d{2}:\d{2}–\d{2}:\d{2})$/),
    description_ua: z.string().min(80),
    // Optional note from the registry (scripts/sync_checkpoints_from_xlsx.py).
    notes_ua: z.string().min(2).optional(),
    faq: z.array(z.object({ q: z.string().min(10), a: z.string().min(20) })).min(3).max(4),
    side_a: borderSideSchema.optional(),
    side_b: borderSideSchema.optional(),
    /** Straight-line distance between side_a and side_b, metres (quality control). */
    side_pair_distance_m: z.number().int().min(0).max(100000).optional(),
    source: z.object({
      registry: z.string(),
      status_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      vehicles_verified: z.boolean(),
      hours_verified: z.boolean(),
    }),
  })
  .refine((c) => CORRIDOR_COUNTRY[c.corridor_slug] === c.country_to, {
    message: 'country_to does not match corridor_slug',
  })
  .refine((c) => c.id.startsWith(c.corridor_slug), { message: 'id prefix does not match corridor_slug' });

// ---------- Duty Free zones from OpenStreetMap (public/data/osm_amenities.json) ----------
const lonLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const linearRing = z.array(lonLat).min(4).max(5000);
export const polygonGeometrySchema = z.union([
  z.object({ type: z.literal('Polygon'), coordinates: z.array(linearRing).min(1).max(50) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(linearRing).min(1).max(50)).min(1).max(50) }),
]);
export const osmAmenitySchema = z.object({
  id: z.string().regex(/^[a-z0-9_/-]{3,60}$/),
  checkpoint_slug: slug,
  kind: z.literal('duty_free').optional(),
  name: z.string().min(1).max(120).optional(),
  operator: z.string().min(1).max(120).optional(),
  hours: z.string().min(1).max(120).optional(),
  side: z.enum(['ua', 'neighbor', 'neutral_zone', 'unknown']),
  /** How the side was decided (osm_area, tag addr:country, name letters (pl), nearest post (120 m), …). */
  side_evidence: z.string().min(1).max(60).optional(),
  /** Metres to the nearest anchor (the checkpoint or one of its posts) when it was found. */
  distance_m: z.number().int().min(0).max(10000).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  geometry: polygonGeometrySchema.optional(),
  osm_id: z.string().regex(/^(node|way|relation)\/\d{1,15}$/),
  source: z.literal('osm_odbl'),
  verified: z.boolean(),
});
export const osmAmenitiesSchema = z.object({
  generated_at: z.iso.datetime().nullable(),
  source: z.literal('osm_odbl'),
  attribution: z.string().min(10),
  note: z.string().optional(),
  items: z.array(osmAmenitySchema).max(2000),
});
export type OsmAmenity = z.infer<typeof osmAmenitySchema>;

// ---------- 24-hour history for the charts (public/data/queue_history.json) ----------
export const publicHistorySchema = z.object({
  generated_at: z.iso.datetime(),
  window_hours: z.number().int().positive().max(168),
  fields: z.tuple([z.literal('t'), z.literal('cnt'), z.literal('wait')]),
  series: z.record(
    z.string().regex(/^[a-z0-9-]{3,80}\/(car|truck|bus)\/(exit|entry)$/),
    z.array(z.tuple([z.number().int().positive(), z.number().int().min(0).max(50000).nullable(), z.number().int().min(0).max(43200).nullable()])),
  ),
});

export const corridorSchema = z.object({
  id: z.enum(CORRIDOR_SLUGS),
  slug: z.enum(CORRIDOR_SLUGS),
  country_from: z.literal('UA'),
  country_to: z.enum(COUNTRY_TO),
  name_ua: z.string(),
  country_to_ua: z.string(),
  title_ua: z.string(),
  description_ua: z.string(),
  checkpoints_count: z.number().int().positive(),
  checkpoint_slugs: z.array(slug),
  center: z.tuple([z.number(), z.number()]),
  bounds: z.tuple([z.tuple([z.number(), z.number()]), z.tuple([z.number(), z.number()])]),
  official_sources: z.array(z.object({ name: z.string(), url: z.url() })),
});

/** Source health, as scripts/fetch_queues.py → source_status() writes it. */
export const SOURCE_STATUS = ['ok', 'degraded', 'error', 'disabled'] as const;

/**
 * One sources[] entry. `ok`, `items`, `error` are the original fields; the ETL metrics (`status`, `items_count`,
 * `duration_ms`, `last_success_at`) are optional so that files written before they existed still validate.
 */
export const liveSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  ok: z.boolean(),
  items: z.number().int().min(0),
  error: z.string().max(200).optional(),
  status: z.enum(SOURCE_STATUS).optional(),
  items_count: z.number().int().min(0).optional(),
  duration_ms: z.number().int().min(0).optional(),
  /** Last run in which the source gave usable data; null when it never did (or is disabled). */
  last_success_at: z.iso.datetime().nullable().optional(),
});

export const liveEtlSchema = z.object({
  duration_ms: z.number().int().min(0),
  fresh_items: z.number().int().min(0),
  min_fresh_items: z.number().int().min(0).optional(),
  /** "alert": at least one problem (an active source in error/degraded, or too few fresh items). */
  status: z.enum(['ok', 'alert']),
  problems: z.array(z.string().max(300)),
  alert_signature: z.string().nullable().optional(),
  last_alert_at: z.iso.datetime().nullable().optional(),
});

/** Narrow sub-queues of one item (scripts/fetch_queues.py → LANE_CATEGORIES / classify_lane). */
export const LANE_CATEGORIES = [
  'empty_truck',
  'loaded_truck',
  'light_cargo',
  'tanker',
  'priority_cargo',
  'bus_regular',
  'bus_irregular',
  'passenger',
  'other',
] as const;
export type LaneCategory = (typeof LANE_CATEGORIES)[number];

const laneText = z.string().min(2).max(120).regex(/^[^<>\u0000-\u001f]*$/, 'plain one-line text');

/**
 * One lane. `label`, `vehicles_cnt`, `wait_min` are the original fields (older files have only these); the rest is
 * optional: `name` (= label), `lane_category`, `vehicles` (= vehicles_cnt), `wait_kind`, `source_lane_id`, `raw_meta`.
 */
export const liveLaneSchema = z.object({
  label: laneText,
  name: laneText.optional(),
  lane_category: z.enum(LANE_CATEGORIES).optional(),
  vehicles_cnt: z.number().int().min(0).max(50000).nullable(),
  vehicles: z.number().int().min(0).max(50000).nullable().optional(),
  wait_min: z.number().int().min(0).max(43200).nullable(),
  wait_kind: z.enum(['confirmed_zero', 'under_one_hour', 'measured', 'unknown', 'no_data']).optional(),
  source_lane_id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  raw_meta: z.record(z.string().regex(/^[a-z_]{2,24}$/), z.union([laneText, z.boolean(), z.number().int().min(0)])).optional(),
});

export const liveStatusSchema = z.object({
  demo: z.boolean(),
  note: z.string().optional(),
  generated_at: z.iso.datetime(),
  stale_after_min: z.number().int().positive(),
  /** Per-source result of the last scripts/fetch_queues.py run (real data only). */
  sources: z.array(liveSourceSchema).optional(),
  /** Summary of the last collection run (scripts/fetch_queues.py). Absent in demo data and older files. */
  etl: liveEtlSchema.optional(),
  items: z.array(
    z.object({
      /** Same pattern as the browser (live.ts → sanitizeLiveData) and the collector's registry check. */
      checkpoint_id: z.string().regex(/^[a-z]{2}-[a-z]{2}-\d{2}$/),
      slug,
      vehicle_type: z.enum(['car', 'truck', 'bus']),
      /** exit = UA → EU, entry = EU → UA. Optional: older files derive it from source_name (status.ts → directionOf). */
      direction: z.enum(['exit', 'entry']).optional(),
      official_vehicles_cnt: z.number().int().min(0).max(50000).nullable(),
      official_wait_min: z.number().int().min(0).max(43200).nullable(),
      source_name: z.string().min(2).max(120),
      /** Meaning of the value (status.ts → WaitKind). Optional in older files. */
      wait_kind: z.enum(['confirmed_zero', 'under_one_hour', 'measured', 'unknown', 'no_data']).optional(),
      /** Freshness threshold of the item's source: 210 min for granica.gov.pl, 120 for the others. */
      stale_after_min: z.number().int().positive().max(1440).optional(),
      /** "no_data": the source has been silent for over 6 h; values are null, updated_at is the last real measurement. */
      status: z.literal('no_data').optional(),
      updated_at: z.iso.datetime(),
      trend: z.enum(['up', 'stable', 'down']),
      trend_delta_3h: z.number().int().optional(),
      trend_delta_unit: z.enum(['vehicles', 'min']).optional(),
      lanes: z.array(liveLaneSchema).max(60).optional(),
    }),
  ),
});

// ---------- Partners & ads (src/data/partners.json) ----------
export const AD_CATEGORY = ['Паркінг', 'СТО', 'Брокер', 'Страхування', 'Готель'] as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');
const cpaLink = z.object({
  label: z.string().min(3).max(60),
  href: z.url().refine((u) => u.startsWith('https://'), 'partner links must use https'),
  is_affiliate: z.boolean(),
  /** CPA network parameter that also receives the checkpoint slug, e.g. "sub_id", "subid", "aff_sub". */
  subid_param: z.string().regex(/^[A-Za-z0-9_]{2,30}$/).optional(),
});
/** Optional partner button: an empty href keeps it hidden until the owner pastes a referral URL. */
const optionalCpaLink = cpaLink.extend({
  href: z.union([z.literal(''), z.url().refine((u) => u.startsWith('https://'), 'partner links must use https')]),
});
const utmValue = z.string().regex(/^[a-z0-9_-]{2,40}$/);

export const checkpointAdSchema = z
  .object({
    /** Stable unique id, e.g. "krakivets-parking-2027". */
    id: slug,
    /** Bind the card to one checkpoint… */
    checkpoint_slug: slug.optional(),
    /** …or to every checkpoint of a corridor. Exactly one of the two. */
    corridor_slug: z.enum(CORRIDOR_SLUGS).optional(),
    title: z.string().min(2).max(70),
    category: z.enum(AD_CATEGORY),
    description: z.string().min(10).max(220),
    /** Phone (+380 67 123 45 67) or Telegram (@username or https://t.me/username). */
    phone_or_tg: z
      .string()
      .regex(/^(\+?[0-9 ()-]{9,20}|@[A-Za-z0-9_]{5,32}|https:\/\/t\.me\/[A-Za-z0-9_]{5,32})$/, 'phone_or_tg must be a phone number, @username or https://t.me/username'),
    /** Google Maps / Waze link to the business location. */
    map_url: z.url(),
    is_founder_partner: z.boolean(),
    /** First day the card is shown (Kyiv date). Optional: shown right away. */
    active_from: date.optional(),
    /** Last day the card is shown (Kyiv date, inclusive). */
    active_until: date,
    /** Draft / paused: kept in the file but never shown. */
    hidden: z.boolean().optional(),
  })
  .refine((a) => Boolean(a.checkpoint_slug) !== Boolean(a.corridor_slug), {
    message: 'set exactly one of checkpoint_slug or corridor_slug',
  })
  .refine((a) => !a.active_from || a.active_from <= a.active_until, { message: 'active_from is after active_until' });

export const partnersSchema = z.object({
  global_cpa: z.object({
    disclosure: z.string().min(10),
    /** UTM added to every CPA button: utm_source / utm_medium from here, utm_campaign = checkpoint slug. */
    tracking: z.object({ utm_source: utmValue, utm_medium: utmValue }),
    green_card: cpaLink,
    vignette: z.object({ PL: cpaLink, SK: cpaLink, HU: cpaLink, RO: cpaLink, MD: cpaLink }),
    /** Travel medical insurance (hidden while href is empty). */
    travel_insurance: optionalCpaLink.optional(),
  }),
  checkpoint_ads: z.array(checkpointAdSchema),
});

// ---------- Google AdSense slots (src/data/ads.json) ----------
const adUnitId = z.string().regex(/^(\d{6,20})?$/, 'AdSense slot id: digits only, or empty');

export const adsConfigSchema = z
  .object({
    /** Master switch. While false no ad slot, loader script or empty frame is rendered anywhere. */
    enabled: z.boolean(),
    /** AdSense publisher id, «ca-pub-» + 16 digits (also goes into public/ads.txt as «pub-…»). */
    publisher_id: z.string().regex(/^(ca-pub-\d{16})?$/, 'publisher_id must look like ca-pub-0000000000000000'),
    /** Ad unit ids per placement; an empty id hides that placement. */
    slots: z.object({ checkpoint: adUnitId, guide: adUnitId, corridor: adUnitId.optional() }),
  })
  .refine((a) => !a.enabled || a.publisher_id !== '', { message: 'enabled: true needs publisher_id' });

export type Checkpoint = z.infer<typeof checkpointSchema>;
export type Corridor = z.infer<typeof corridorSchema>;
export type LiveStatus = z.infer<typeof liveStatusSchema>;
export type LiveSourceStatus = z.infer<typeof liveSourceSchema>;
export type CheckpointAd = z.infer<typeof checkpointAdSchema>;
export type PartnersConfig = z.infer<typeof partnersSchema>;
export type AdsConfig = z.infer<typeof adsConfigSchema>;

// ---------- Regions (src/data/regions.json, read in the browser by src/lib/regions.ts) ----------

const regionIso2 = z.string().regex(/^[A-Z]{2}$/);
const lngLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const dirLabel = z.object({ arrow: z.string().min(3).max(20), text: z.string().min(3).max(40), chip: z.string().min(3).max(40) });

const pairCode = z.string().regex(/^[A-Z]{2}-[A-Z]{2}$/);
const regionMeta = {
  /** Shown in a region switcher / «скоро» notes. */
  label_ua: z.string().min(2).max(80),
  /** Border pairs of the region, «UA-PL» … (data/global/crossings_catalog.json uses the same codes). */
  pairs: z.array(pairCode).min(1),
};

/** A region the site serves now: everything the pages need (labels, map, destinations). */
export const regionSchema = z.object({
  enabled: z.literal(true),
  status: z.literal('live'),
  ...regionMeta,
  country: regionIso2,
  name_ua: z.string().min(2),
  name_genitive_ua: z.string().min(2),
  lang: z.string().regex(/^[a-z]{2}$/),
  address_country: regionIso2,
  contained_in_ua: z.string().min(2),
  destinations: z.array(regionIso2).min(1),
  direction: z.object({ exit: dirLabel, entry: dirLabel }),
  map: z.object({ overview: z.tuple([lngLat, lngLat]), max_bounds: z.tuple([lngLat, lngLat]) }),
  /** Hook for a native ad block per corridor («from → to»). Off by default: nothing renders while false. */
  native_corridor_ads: z.boolean(),
});

/**
 * A region prepared but not live (enabled: false): only its scope. Only a draft preview of its catalog renders (the
 * «Звідки» switcher on the home page, no queues); nothing of it enters checkpoints.json / live_status.json / ТОП-3;
 * its crossings live in data/global/ until it is switched on (and then it needs the full regionSchema fields).
 */
export const plannedRegionSchema = z.object({
  enabled: z.literal(false),
  status: z.enum(['planned', 'beta']),
  ...regionMeta,
  countries: z.array(regionIso2).min(2),
  /** Short name for the «Звідки» select («ЄС — зовнішні кордони»). */
  short_ua: z.string().min(2).max(28).optional(),
  catalog: z.literal('data/global/crossings_catalog.json'),
  queue_source_ids: z.array(z.string().regex(/^[a-z0-9_]{2,40}$/)),
  launch_criteria_ua: z.string().min(10).max(400),
});

export const regionsSchema = z
  .object({
    active: z.string().regex(/^[a-z][a-z_]{1,15}$/),
    regions: z.record(z.string().regex(/^[a-z][a-z_]{1,15}$/), z.union([regionSchema, plannedRegionSchema])),
  })
  .refine((r) => r.active in r.regions, 'active region must exist')
  .refine((r) => r.regions[r.active]?.enabled === true, 'the active region must be enabled (live)');
