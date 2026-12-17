// Block 2 of the 17.12.2026 sprint: exact posts of both sides (side_a / side_b) and Duty Free zones from OSM.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import checkpoints from '../../src/data/checkpoints.json';
import { amenitiesFor, distanceText, sanitizeAmenities, sideText } from '../../src/lib/amenities.ts';
import { toKppLite } from '../../src/lib/home-data.ts';
import { checkpointSchema, osmAmenitiesSchema, type Checkpoint } from '../../src/lib/schemas.ts';
import { dutyFreeHtml, sideRoutesHtml } from '../../src/scripts/drawer.ts';
import { BADGE_CODES, PILL_ABOVE, dutyFreeGeoJSON, sidesGeoJSON } from '../../src/scripts/map-layers.ts';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const sample = read('../fixtures/osm_amenities_sample.json');
// Without its real OSM sides (they arrive from the discovery workflow), so «no sides» cases stay testable.
const { side_a: _a, side_b: _b, side_pair_distance_m: _m, ...cp } = (checkpoints as Checkpoint[]).find((c) => c.slug === 'kosyno-barabas')!;
const sideA = { name: 'Косино', local_name: 'Пункт пропуску Косини', lat: 48.248872, lon: 22.449967, osm_id: 'node/1', coord_precision: 'exact_osm', side_verified: false, source: 'osm_odbl' } as const;
const sideB = { name: 'Barabás', lat: 48.246372, lon: 22.437967, osm_id: 'node/2', coord_precision: 'exact_osm', side_verified: false, source: 'osm_odbl' } as const;

describe('side_a / side_b (backward compatible)', () => {
  it('every current checkpoint still validates; sides are optional', () => {
    for (const c of checkpoints) expect(checkpointSchema.safeParse(c).success).toBe(true);
  });

  it('accepts real-looking sides and rejects bad precision / source', () => {
    expect(checkpointSchema.safeParse({ ...cp, side_a: sideA, side_b: sideB, side_pair_distance_m: 931 }).success).toBe(true);
    expect(checkpointSchema.safeParse({ ...cp, side_a: { ...sideA, coord_precision: 'guess' } }).success).toBe(false);
    expect(checkpointSchema.safeParse({ ...cp, side_a: { ...sideA, source: 'memory' } }).success).toBe(false);
  });

  it('without both sides: one pin with both names, no second route button', () => {
    const k = toKppLite(cp);
    expect(k.sides).toBeUndefined();
    expect(sideRoutesHtml(k, 'x')).toBe('');
  });

  it('with both sides: two route buttons to the exact posts', () => {
    const k = toKppLite({ ...cp, side_a: sideA, side_b: sideB, side_pair_distance_m: 931 } as Checkpoint);
    expect(k.sides?.a.local).toBe('Пункт пропуску Косини');
    const html = sideRoutesHtml(k, 'x');
    expect(html).toContain('Маршрут на бік UA');
    expect(html).toContain('Маршрут на бік HU');
    expect(html).toContain('destination=48.246372,22.437967');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

describe('Duty Free (osm_amenities.json)', () => {
  it('the committed file is valid and contains nothing invented (empty until the OSM workflow runs)', () => {
    const live = read('../../public/data/osm_amenities.json');
    expect(osmAmenitiesSchema.safeParse(live).success).toBe(true);
    for (const a of live.items) expect(a.source).toBe('osm_odbl');
  });

  it('points and polygons from the discovery script pass Zod and the browser sanitizer', () => {
    expect(osmAmenitiesSchema.safeParse(sample).success).toBe(true);
    const list = sanitizeAmenities(sample);
    expect(list).toHaveLength(3);
    expect(list.filter((a) => a.geometry).map((a) => a.geometry!.type)).toEqual(['Polygon', 'Polygon']);
    expect(amenitiesFor(list, 'kosyno-barabas')).toHaveLength(2);
  });

  it('drops HTML, bad ids, duplicates and non-OSM sources', () => {
    const item = sample.items[0];
    const list = sanitizeAmenities({
      items: [
        { ...item, name: '<script>x</script>Shop' },
        { ...item }, // duplicate osm_id
        { ...item, osm_id: 'node/abc' },
        { ...item, osm_id: 'node/77', source: 'memory' },
        { ...item, osm_id: 'node/78', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] } },
      ],
    });
    expect(list).toHaveLength(2);
    expect(list[0].name).not.toMatch(/[<>]/);
    expect(list[1].geometry).toBeUndefined();
  });

  it('the card block lists side and hours; empty data → no block', () => {
    const html = dutyFreeHtml(amenitiesFor(sanitizeAmenities(sample), 'kosyno-barabas'));
    expect(html).toContain('Зони Duty Free поруч');
    expect(html).toContain('бік сусідньої країни');
    expect(html).toContain('Mo-Su 08:00-20:00');
    expect(html).toContain('OpenStreetMap');
    expect(dutyFreeHtml([])).toBe('');
  });
});

describe('Map pins of both sides and Duty Free (sprint 17.12.2026, block 2)', () => {
  const k = toKppLite({ ...cp, side_a: sideA, side_b: sideB, side_pair_distance_m: 931 } as Checkpoint);

  it('two badge pins with the country codes, the crossing status and a connector', () => {
    const fc = sidesGeoJSON([k], () => 'yellow');
    const pins = fc.features.filter((f) => f.geometry.type === 'Point');
    expect(pins.map((f) => [f.properties.code, f.properties.icon, f.properties.status])).toEqual([
      ['UA', 'badge-a-UA', 'yellow'],
      ['HU', 'badge-b-HU', 'yellow'],
    ]);
    expect(pins[1].properties.label).toBe('Barabás');
    // Косино lies east of Barabás: its label goes to the right of its pin, Barabás's to the left — they never cross.
    expect(pins.map((f) => f.properties.label_anchor)).toEqual(['left', 'right']);
    const north = sidesGeoJSON([{ ...k, sides: { a: { ...k.sides!.a, lat: 48.26, lon: 22.44 }, b: { ...k.sides!.b, lat: 48.25, lon: 22.44 } } }]);
    expect(north.features.filter((f) => f.geometry.type === 'Point').map((f) => f.properties.label_anchor)).toEqual(['bottom', 'top']);
    const line = fc.features.find((f) => f.geometry.type === 'LineString')!;
    expect(line.geometry.coordinates).toEqual([[sideA.lon, sideA.lat], [sideB.lon, sideB.lat]]);
  });

  it('without live data the ring is neutral, never grey; no sides → no pins (one point, never shifted)', () => {
    expect(sidesGeoJSON([k]).features[0].properties.status).toBe('neutral');
    expect(sidesGeoJSON([toKppLite(cp)]).features).toHaveLength(0);
  });

  it('badges exist for UA and every UA neighbour; the one-point pill sits above its «UA | XX» badge', () => {
    for (const c of ['UA', 'PL', 'SK', 'HU', 'RO', 'MD']) expect(BADGE_CODES).toContain(c);
    expect(PILL_ABOVE['text-anchor']).toBe('bottom');
    expect(PILL_ABOVE['text-offset'][1]).toBeLessThan(0);
  });

  it('Duty Free features carry the side text, distance and coordinates for the popup route', () => {
    const list = sanitizeAmenities({
      items: [{ ...sample.items[1], distance_m: 340, side_evidence: 'nearest post (120 m)' }],
    });
    expect(list[0].distance_m).toBe(340);
    expect(list[0].side_by_post).toBe(true);
    const [pt] = dutyFreeGeoJSON(list).features;
    expect(pt.properties.dist).toBe('≈ 340 м від КПП');
    expect(String(pt.properties.side_text)).toContain('за найближчим постом');
    expect(pt.properties.lat).toBe(list[0].lat);
  });

  it('texts: side certainty and rounded distance', () => {
    expect(sideText({ side: 'ua' })).toBe('бік України');
    expect(sideText({ side: 'unknown', side_by_post: true })).toBe('бік не визначено');
    expect(distanceText(1234)).toBe('≈ 1,2 км від КПП');
    expect(distanceText(3)).toBe('≈ 10 м від КПП');
    expect(distanceText(undefined)).toBeUndefined();
  });

  it('the card lists the nearest zone first, each with a route link', () => {
    const base = sanitizeAmenities(sample).filter((a) => a.slug === 'kosyno-barabas');
    const html = dutyFreeHtml([{ ...base[0], distance_m: 900 }, { ...base[1], distance_m: 100 }]);
    expect(html.indexOf(base[1].name ?? 'Duty Free')).toBeLessThan(html.indexOf(base[0].name ?? 'Duty Free'));
    expect(html.match(/Маршрут ↗/g)).toHaveLength(2);
    expect(html).toContain('rel="noopener noreferrer"');
  });
});
