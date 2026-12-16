// Validates src/data/*.json and public/data/live_status.json. Runs before every build.
import { readFileSync } from 'node:fs';
import { z } from 'astro/zod';
import { checkpointSchema, corridorSchema, liveStatusSchema } from '../src/lib/schemas.ts';

const EXPECTED_CHECKPOINTS = 43;
const EXPECTED_BY_CORRIDOR = { 'ua-pl': 9, 'ua-sk': 2, 'ua-hu': 6, 'ua-ro': 5, 'ua-md': 21 };

const read = (p: string): unknown => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const errors: string[] = [];
const fail = (msg: string) => errors.push(msg);

function parse<T extends z.ZodType>(schema: T, data: unknown, label: string): z.infer<T> | null {
  const r = schema.safeParse(data);
  if (!r.success) fail(`${label}: ${z.prettifyError(r.error)}`);
  return r.success ? r.data : null;
}

const checkpoints = parse(z.array(checkpointSchema), read('src/data/checkpoints.json'), 'checkpoints.json') ?? [];
const corridors = parse(z.array(corridorSchema).length(5), read('src/data/corridors.json'), 'corridors.json') ?? [];
const live = parse(liveStatusSchema, read('public/data/live_status.json'), 'live_status.json');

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
  const pairs = dupes(live.items.map((i) => `${i.slug}/${i.vehicle_type}`));
  if (pairs.length) fail(`live_status.json: duplicate entries: ${pairs.join(', ')}`);
}

if (errors.length) {
  console.error(`✗ Data validation failed:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(`✓ Data OK: ${checkpoints.length} checkpoints (unique slugs), ${corridors.length} corridors, ${live?.items.length ?? 0} live status items`);
