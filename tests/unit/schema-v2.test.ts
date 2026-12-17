// Block 4: universal v2 schema. The same contract and cases are checked by scripts/test_global_adapters.py.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import checkpoints from '../../src/data/checkpoints.json';
import liveStatus from '../../public/data/live_status.json';
import registry from '../../data/global/sources_registry.json';
import {
  UA_SOURCES,
  checkpointToCrossing,
  crossingSchema,
  globalDocumentSchema,
  isFresh,
  liveItemToObservations,
  observationSchema,
  type UaLiveItem,
} from '../../src/lib/schema-v2.ts';
import { checkpointSchema, osmAmenitiesSchema, type Checkpoint } from '../../src/lib/schemas.ts';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const contract = read('../fixtures/global_v2_contract.json');
const cases = read('../fixtures/global_v2_cases.json');
const amenities = osmAmenitiesSchema.parse(read('../fixtures/osm_amenities_sample.json')).items;
const cps = (checkpoints as unknown[]).map((c) => checkpointSchema.parse(c)) as Checkpoint[];
const NOW = '2026-12-17T11:30:00Z';

describe('Python ↔ Zod contract', () => {
  it('the global adapters output (tests/fixtures/global_v2_contract.json) passes Zod', () => {
    const r = globalDocumentSchema.safeParse(contract);
    expect(r.success, JSON.stringify(r.error?.issues.slice(0, 3))).toBe(true);
    expect(contract.crossings.length).toBeGreaterThan(10);
    const cats = new Set(contract.observations.map((o: { lane_category: string }) => o.lane_category));
    for (const c of ['fast_commercial', 'trusted_traveller', 'ready_lane', 'pedestrian', 'passenger', 'loaded_truck']) expect(cats).toContain(c);
  });

  it('accept/reject cases agree with the Python validator', () => {
    for (const c of cases.accept) expect(observationSchema.safeParse(c.observation).success, c.name).toBe(true);
    for (const c of cases.reject) expect(observationSchema.safeParse(c.observation).success, c.name).toBe(false);
  });

  it('document rules: unknown crossing and duplicates are rejected', () => {
    const base = { schema_version: 2, generated_at: NOW, crossings: [], observations: [cases.accept[0].observation] };
    expect(globalDocumentSchema.safeParse(base).success).toBe(false);
    expect(globalDocumentSchema.safeParse({ ...base, crossings: [cases.base_crossing] }).success).toBe(true);
    expect(globalDocumentSchema.safeParse({ ...base, crossings: [cases.base_crossing, cases.base_crossing] }).success).toBe(false);
  });

  it('no coordinates are invented: anchors are null or from the source feed', () => {
    for (const c of contract.crossings) expect(c.anchor === null || c.anchor.precision === 'source_feed').toBe(true);
  });
});

describe('43 Ukrainian checkpoints → v2', () => {
  const crossings = cps.map((c) => checkpointToCrossing(c, amenities));

  it('every checkpoint maps to a valid crossing', () => {
    expect(crossings).toHaveLength(43);
    for (const c of crossings) expect(crossingSchema.safeParse(c).success, c.id).toBe(true);
    expect(new Set(crossings.map((c) => c.country_b))).toEqual(new Set(['PL', 'SK', 'HU', 'RO', 'MD']));
  });

  it('Duty Free goes to side a/b; sides keep their precision and country', () => {
    const k = crossings.find((c) => c.id === cps.find((c) => c.slug === 'kosyno-barabas')!.id)!;
    expect(k.amenities.duty_free).toHaveLength(2);
    expect(k.amenities.duty_free.every((d) => ['a', 'b', 'neutral_zone', 'unknown'].includes(d.side))).toBe(true);
    const withSides = checkpointToCrossing(
      {
        ...cps[0],
        side_a: { name: 'Пост А', lat: 50, lon: 24, coord_precision: 'exact_osm', side_verified: false, source: 'osm_odbl' },
        side_b: { name: 'Post B', lat: 50.001, lon: 23.99, coord_precision: 'terminal_center', side_verified: false, source: 'osm_odbl' },
        side_pair_distance_m: 900,
      },
      [],
    );
    expect(withSides.side_a?.country).toBe('UA');
    expect(withSides.side_b?.country).toBe(cps[0].country_to);
    expect(crossingSchema.safeParse(withSides).success).toBe(true);
  });

  it('live_status.json items and lanes map to valid observations, directions kept apart', () => {
    const byId = new Map(cps.map((c, i) => [c.slug, crossings[i]]));
    // The committed file is rewritten by the Action every run: its own generated_at is the reference time
    // (a fixed NOW turned every newer observation into «observed_at is in the future»).
    const at = String(liveStatus.generated_at);
    const obs = (liveStatus.items as UaLiveItem[]).flatMap((it) => liveItemToObservations(it, byId.get(it.slug)!, at));
    expect(obs.length).toBeGreaterThanOrEqual(liveStatus.items.length);
    const doc = { schema_version: 2, generated_at: at, crossings, observations: obs };
    const r = globalDocumentSchema.safeParse(doc);
    expect(r.success, JSON.stringify(r.error?.issues.slice(0, 3))).toBe(true);
    for (const o of obs) expect(o.from_country === 'UA' || o.to_country === 'UA').toBe(true);
  });

  it('lane categories, hour precision and «under one hour» are carried over honestly', () => {
    const cross = crossings[0];
    const item: UaLiveItem = {
      slug: cps[0].slug,
      vehicle_type: 'truck',
      direction: 'exit',
      official_vehicles_cnt: 120,
      official_wait_min: null,
      source_name: 'єЧерга',
      updated_at: '2026-12-17T11:00:00Z',
      lanes: [
        { label: 'Порожні', lane_category: 'empty_truck', vehicles_cnt: 12, wait_min: null },
        { label: 'Основна', lane_category: 'loaded_truck', vehicles_cnt: 108, wait_min: 300, wait_kind: 'measured' },
      ],
    };
    const [empty, loaded] = liveItemToObservations(item, cross, NOW);
    expect([empty.lane_category, empty.metric_type, empty.queue_vehicles]).toEqual(['empty_truck', 'queue_vehicles', 12]);
    expect([loaded.metric_type, loaded.wait_min, loaded.source_id]).toEqual(['wait_minutes', 300, 'ua_echerha']);
    const pl: UaLiveItem = { ...item, lanes: undefined, direction: 'entry', source_name: 'Straż Graniczna RP', official_vehicles_cnt: null, official_wait_min: 120, wait_kind: 'measured' };
    const [h] = liveItemToObservations(pl, cross, NOW);
    expect([h.metric_type, h.wait_min, h.from_country, h.to_country]).toEqual(['wait_hours', 120, cross.country_b, 'UA']);
    const [u] = liveItemToObservations({ ...pl, official_wait_min: 0, wait_kind: 'under_one_hour' }, cross, NOW);
    expect([u.metric_type, u.wait_min]).toEqual(['wait_upper_bound', 60]);
    const [n] = liveItemToObservations({ ...pl, official_wait_min: null, status: 'no_data' }, cross, NOW);
    expect([n.metric_type, n.wait_min, n.status_raw]).toEqual(['status_only', null, 'no_data']);
  });

  it('freshness uses the source time, or ingestion time when the source gives none', () => {
    const o = observationSchema.parse(cases.accept[0].observation);
    expect(isFresh(o, Date.parse('2026-12-17T12:59:00Z'))).toBe(true);
    expect(isFresh(o, Date.parse('2026-12-17T13:01:00Z'))).toBe(false);
    expect(isFresh({ ...o, observed_at: null }, Date.parse('2026-12-17T13:29:00Z'))).toBe(true);
  });
});

describe('sources registry', () => {
  it('UA source ids and licences match data/global/sources_registry.json', () => {
    const reg = new Map(registry.sources.map((s) => [s.id, s]));
    for (const s of UA_SOURCES) {
      expect(reg.get(s.id), s.id).toBeDefined();
      expect(reg.get(s.id)!.license_status).toBe(s.license);
    }
    for (const s of registry.sources) expect(Array.isArray(s.sublane_categories) && typeof s.supports_sublanes === 'boolean').toBe(true);
  });
});
