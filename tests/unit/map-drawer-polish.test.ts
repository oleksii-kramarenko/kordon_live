// Polish of 19.12.2026: queue text on the side connector, Duty Free stepping off a post's badge, paused / single
// lanes in the card, Waze per side, Ukrainian decimal comma in compact waits.
import { describe, expect, it } from 'vitest';
import { formatWaitCompact } from '../../src/lib/status.ts';
import { sideRoutesHtml } from '../../src/scripts/drawer.ts';
import { DF_NUDGE_RADIUS_M, dfNudge, dutyFreeGeoJSON, sidesGeoJSON } from '../../src/scripts/map-layers.ts';
import { lanesHtml, laneWait } from '../../src/scripts/queue-render.ts';
import type { AmenityLite } from '../../src/lib/amenities.ts';
import { item } from './fixtures.ts';

const sides = {
  a: { name: 'Ягодин', local: 'Прикордонний перехід Ягодин', lat: 51.18843, lon: 23.81098 },
  b: { name: 'Dorohusk', lat: 51.18092, lon: 23.80246 },
  m: 1009,
};
const kpp = { slug: 'yahodyn-dorohusk', country: 'PL' as const, sides };
// ≈ 90 m north-east of the UA post: the same spot as the real Duty Free Shop on the screenshots.
const df: AmenityLite = { id: 'df1', slug: 'yahodyn-dorohusk', side: 'ua', lat: 51.18905, lon: 23.81185, osm_id: 'node/1', distance_m: 90 };

describe('side pins: queue on the connector', () => {
  it('adds a midpoint pill with the queue text only when the page has one', () => {
    const plain = sidesGeoJSON([kpp]).features;
    expect(plain.map((f) => f.properties.which)).toEqual(['a', 'b', 'line']);
    const withSub = sidesGeoJSON([kpp], () => 'red', () => '3,2 дн').features;
    const mid = withSub.find((f) => f.properties.which === 'mid')!;
    expect(mid.properties).toMatchObject({ slug: 'yahodyn-dorohusk', status: 'red', sub: '3,2 дн' });
    const [lon, lat] = mid.geometry.coordinates as [number, number];
    expect(lat).toBeCloseTo((sides.a.lat + sides.b.lat) / 2, 6);
    expect(lon).toBeCloseTo((sides.a.lon + sides.b.lon) / 2, 6);
    expect(sidesGeoJSON([kpp], () => 'gray', () => '').features).toHaveLength(3);
  });
});

describe('Duty Free next to a post', () => {
  it('steps away from the nearest post, in the direction of the zone', () => {
    expect(dfNudge(df, sides)).toBe('ne');
    expect(dfNudge({ lat: sides.b.lat - 0.0008, lon: sides.b.lon }, sides)).toBe('s');
    expect(dfNudge({ lat: sides.a.lat, lon: sides.a.lon }, sides)).toBe('ne');
  });

  it('stays exactly on the zone when no post is near or the posts are unknown', () => {
    const far = { lat: sides.a.lat + (DF_NUDGE_RADIUS_M + 50) / 110_574, lon: sides.a.lon };
    expect(dfNudge(far, sides)).toBe('');
    expect(dfNudge(df, undefined)).toBe('');
    expect(dutyFreeGeoJSON([df]).features[0].properties.nudge).toBe('');
    expect(dutyFreeGeoJSON([df], () => sides).features[0].properties.nudge).toBe('ne');
  });
});

describe('lanes in the card', () => {
  const lanes = [
    { name: 'Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)', category: 'loaded_truck' as const, vehicles: 684, wait_min: 4560, paused: true },
    { name: 'Ягодин – Дорогуськ (для порожніх вантажівок ≥ 7,5 тонн)', category: 'empty_truck' as const, vehicles: 1528, wait_min: 13500, paused: true },
  ];

  it('a paused lane keeps its published figures; one note when every lane is paused', () => {
    const html = lanesHtml(item({ slug: 'yahodyn-dorohusk', vehicle_type: 'truck', lanes }), 'truck');
    expect(html).toContain('3,2 дн');
    expect(html).toContain('684 авто');
    expect(html).toContain('data-lanes-paused');
    expect(html).not.toContain('data-lane-paused>');
    expect(laneWait({ ...lanes[0], wait_min: null })).toBe('Призупинено');
  });

  it('marks only the paused lane when the others run', () => {
    const html = lanesHtml(item({ slug: 'x', vehicle_type: 'truck', lanes: [lanes[0], { ...lanes[1], paused: false }] }), 'truck');
    expect(html.match(/data-lane-paused/g)).toHaveLength(1);
    expect(html).not.toContain('data-lanes-paused');
  });

  it('a single lane that repeats the headline collapses into one line with its exact name', () => {
    const one = [{ name: 'Dorohusk · понад 7,5T DMC', category: 'loaded_truck' as const, vehicles: null, wait_min: 1080 }];
    const html = lanesHtml(item({ slug: 'x', vehicle_type: 'truck', official_wait_min: 1080, official_vehicles_cnt: null, lanes: one }), 'truck');
    expect(html).toContain('data-lanes="single"');
    expect(html).toContain('Смуга джерела: Dorohusk · понад 7,5T DMC');
    // Different figures → the full block stays.
    const other = lanesHtml(item({ slug: 'x', vehicle_type: 'truck', official_wait_min: 600, lanes: one }), 'truck');
    expect(other).toContain('Черги по категоріях / смугах');
  });
});

describe('route buttons for both sides', () => {
  it('each side has Google Maps and its own Waze link, all opened safely', () => {
    const html = sideRoutesHtml(kpp, 'x');
    expect(html).toContain('destination=51.18843,23.81098');
    expect(html).toContain('waze.com/ul?ll=51.18843,23.81098&navigate=yes');
    expect(html).toContain('waze.com/ul?ll=51.18092,23.80246&navigate=yes');
    expect(html).toContain('aria-label="Waze: бік PL"');
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(4);
  });
});

describe('compact wait', () => {
  it('uses the Ukrainian decimal comma', () => {
    expect(formatWaitCompact(1008)).toBe('16,8 год');
    expect(formatWaitCompact(7980)).toBe('5,5 дн');
    expect(formatWaitCompact(360)).toBe('6 год');
  });
});
