// Shared data schemas. Used by scripts/validate-data.ts (prebuild check)
// and src/content.config.ts (Astro content collections), so both validate the same rules.
import { z } from 'astro/zod';

export const CORRIDOR_SLUGS = ['ua-pl', 'ua-sk', 'ua-hu', 'ua-ro', 'ua-md'] as const;
export const COUNTRY_TO = ['PL', 'SK', 'HU', 'RO', 'MD'] as const;
export const CORRIDOR_COUNTRY: Record<(typeof CORRIDOR_SLUGS)[number], (typeof COUNTRY_TO)[number]> = { 'ua-pl': 'PL', 'ua-sk': 'SK', 'ua-hu': 'HU', 'ua-ro': 'RO', 'ua-md': 'MD' };

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase latin, digits and single hyphens');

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

export const liveStatusSchema = z.object({
  demo: z.boolean(),
  note: z.string().optional(),
  generated_at: z.iso.datetime(),
  stale_after_min: z.number().int().positive(),
  /** Per-source result of the last scripts/fetch_queues.py run (real data only). */
  sources: z
    .array(z.object({ id: z.string(), name: z.string(), ok: z.boolean(), items: z.number().int().min(0), error: z.string().optional() }))
    .optional(),
  items: z.array(
    z.object({
      checkpoint_id: z.string(),
      slug,
      vehicle_type: z.enum(['car', 'truck', 'bus']),
      official_vehicles_cnt: z.number().int().min(0).max(50000).nullable(),
      official_wait_min: z.number().int().min(0).nullable(),
      source_name: z.string().min(2),
      updated_at: z.iso.datetime(),
      trend: z.enum(['up', 'stable', 'down']),
      trend_delta_3h: z.number().int().optional(),
      trend_delta_unit: z.enum(['vehicles', 'min']).optional(),
      lanes: z
        .array(z.object({ label: z.string(), vehicles_cnt: z.number().int().min(0).nullable(), wait_min: z.number().int().min(0).nullable() }))
        .optional(),
    }),
  ),
});

export type Checkpoint = z.infer<typeof checkpointSchema>;
export type Corridor = z.infer<typeof corridorSchema>;
export type LiveStatus = z.infer<typeof liveStatusSchema>;
