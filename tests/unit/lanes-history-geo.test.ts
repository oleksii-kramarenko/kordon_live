// Block 1 of the 17.12.2026 autonomous sprint: narrow sub-queues (lanes), the 24-hour SVG history and
// cross-corridor alternatives.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import checkpoints from '../../src/data/checkpoints.json';
import { sanitizeLane, sanitizeLiveData } from '../../src/lib/live.ts';
import { LANE_CATEGORIES, liveStatusSchema, type Checkpoint } from '../../src/lib/schemas.ts';
import { LANE_LABEL, LANE_ORDER } from '../../src/lib/status.ts';
import { lanesHtml, laneLabel, laneWait, sortLanes } from '../../src/scripts/queue-render.ts';
import { CHART_COLOR, PLACEHOLDER, historyChartSvg, sanitizeHistory, sparklineSvg } from '../../src/scripts/history-chart.ts';
import { CROSS_CORRIDOR_RADIUS_KM, alternativeCandidates, distanceKm, nearestAcrossCorridors } from '../../src/lib/geo.ts';
import { NOW, item } from './fixtures.ts';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const cps = checkpoints as Checkpoint[];

describe('lanes (narrow sub-queues)', () => {
  it('TS categories are exactly the collector categories, each with a label', () => {
    expect([...LANE_ORDER].sort()).toEqual([...LANE_CATEGORIES].sort());
    for (const c of LANE_CATEGORIES) expect(LANE_LABEL[c].length).toBeGreaterThan(3);
  });

  it('every lane of the collector contract survives sanitizeLiveData with its category', () => {
    const contract = read('../fixtures/live_status_contract.json');
    const d = sanitizeLiveData(contract)!;
    const rawLanes = contract.items.flatMap((i: { lanes?: unknown[] }) => i.lanes ?? []);
    const lanes = d.items.flatMap((i) => i.lanes ?? []);
    expect(lanes.length).toBe(rawLanes.length);
    expect(new Set(lanes.map((l) => l.category))).toContain('empty_truck');
    expect(liveStatusSchema.safeParse(contract).success).toBe(true);
  });

  it('older lanes without a category load as «other», never dropped', () => {
    expect(sanitizeLane({ label: 'Medyka · bus', vehicles_cnt: null, wait_min: 60 })).toEqual({
      name: 'Medyka · bus',
      category: 'other',
      vehicles: null,
      wait_min: 60,
    });
  });

  it('strips HTML, rejects bad numbers, keeps notes and the paused flag', () => {
    const l = sanitizeLane({ name: '<img src=x onerror=1>Смуга', lane_category: 'tanker', vehicles: 3, wait_min: 10, raw_meta: { paused: true, notice: '<b>Закрито</b>' } })!;
    expect(l.name).not.toMatch(/[<>]/);
    expect(l.paused).toBe(true);
    expect(l.note).toBe('b Закрито /b');
    expect(sanitizeLane({ label: 'Смуга', vehicles_cnt: -1, wait_min: 1 })).toBeNull();
    expect(sanitizeLane({ label: 'Смуга', vehicles_cnt: 1, wait_min: 99999 })).toBeNull();
    expect(sanitizeLane({ label: 'Смуга', lane_category: 'spaceship', vehicles_cnt: 1, wait_min: 1 })!.category).toBe('other');
  });

  it('renders a compact block: main lane first, exact source name, no «0 хв» for an unconfirmed zero', () => {
    const it = item({
      slug: 'yahodyn-dorohusk',
      vehicle_type: 'truck',
      lanes: [
        { name: 'Ягодин – Дорогуськ (для порожніх вантажівок ≥ 7,5 тонн)', category: 'empty_truck', vehicles: 1588, wait_min: 14040 },
        { name: 'Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)', category: 'loaded_truck', vehicles: 1115, wait_min: 7560 },
        { name: 'Смуга X', category: 'other', vehicles: 3, wait_min: 0 },
      ],
    });
    const html = lanesHtml(it, 'truck');
    expect(html).toContain('Черги по категоріях / смугах');
    expect(html.indexOf('data-lane="loaded_truck"')).toBeLessThan(html.indexOf('data-lane="empty_truck"'));
    expect(html).toContain('Порожні вантажівки');
    expect(html).toContain('1588 авто');
    expect(html).not.toContain('>0 хв');
    expect(lanesHtml(item({ slug: 'x' }))).toBe('');
    expect(sortLanes(it.lanes!).map((l) => l.category)).toEqual(['loaded_truck', 'empty_truck', 'other']);
    expect(laneLabel({ category: 'other' }, 'bus')).toBe('Автобуси');
    expect(laneWait({ name: 'x', category: 'other', vehicles: null, wait_min: 0, wait_kind: 'under_one_hour' })).toBe('&lt; 1 год');
    expect(laneWait({ name: 'x', category: 'other', vehicles: 0, wait_min: 0, wait_kind: 'confirmed_zero' })).toBe('0 хв');
  });
});

describe('24-hour history chart (pure SVG)', () => {
  const t = (minAgo: number) => Math.floor((NOW - minAgo * 60_000) / 1000);
  const file = { series: { 'yahodyn-dorohusk/truck/exit': [[t(120), 1000, 7000], [t(60), 1100, 7300], [t(0), 1115, 7560]], 'bad key': [[t(0), 1, 1]] } };

  it('validates the file: bad keys, future or negative points are dropped', () => {
    const idx = sanitizeHistory({ series: { ...file.series, 'a-b/car/exit': [[t(-60), 1, 1], [t(5), -1, 1], [t(5), null, null]] } }, NOW)!;
    expect([...idx.keys()]).toEqual(['yahodyn-dorohusk/truck/exit']);
    expect(sanitizeHistory(null)).toBeNull();
    expect(sanitizeHistory({ series: [] })).toBeNull();
  });

  it('draws an accessible line in the accent colour, facts only', () => {
    const idx = sanitizeHistory(file, NOW)!;
    const svg = historyChartSvg(idx.get('yahodyn-dorohusk/truck/exit'), 'Вантажні · UA → EU', NOW);
    expect(svg).toContain('role="img"');
    expect(svg).toMatch(/aria-label="[^"]*не прогноз/);
    expect(svg).toContain(`stroke="${CHART_COLOR}"`);
    expect(CHART_COLOR).toBe('#0369A1');
    expect(svg).not.toMatch(/<script|on\w+=/);
    expect(sparklineSvg(idx.get('yahodyn-dorohusk/truck/exit'), 'x', NOW)).toContain('<path');
  });

  it('fewer than 2 points → «Історія накопичується», no invented line', () => {
    const one = sanitizeHistory({ series: { 'a-b/car/exit': [[t(0), null, 30]] } }, NOW)!;
    const svg = historyChartSvg(one.get('a-b/car/exit'), 'Легкові', NOW);
    expect(svg).toContain(PLACEHOLDER);
    expect(svg).not.toContain('<svg');
    expect(sparklineSvg(one.get('a-b/car/exit'), 'x', NOW)).toBe('');
  });

  it('the committed public/data/queue_history.json loads', () => {
    expect(sanitizeHistory(read('../../public/data/queue_history.json'))).not.toBeNull();
  });
});

describe('cross-corridor alternatives', () => {
  const bySlug = new Map(cps.map((c) => [c.slug, c]));

  it('finds crossings into another country within 80 km (Zakarpattia) and labels the corridor', () => {
    const uzh = bySlug.get('uzhhorod-vysne-nemecke')!;
    const across = nearestAcrossCorridors(uzh, cps, (x) => x.corridor_slug);
    expect(across.length).toBeGreaterThan(0);
    for (const a of across) {
      expect(a.kpp.corridor_slug).not.toBe(uzh.corridor_slug);
      expect(a.km).toBeLessThanOrEqual(CROSS_CORRIDOR_RADIUS_KM);
      expect(a.km).toBeCloseTo(distanceKm(uzh, a.kpp), 6);
    }
    expect(across.map((a) => a.kpp.corridor_slug)).toContain('ua-hu');
  });

  it('nothing across the border for a crossing far from other corridors (Yahodyn)', () => {
    expect(nearestAcrossCorridors(bySlug.get('yahodyn-dorohusk')!, cps, (x) => x.corridor_slug)).toEqual([]);
  });

  it('candidates: the whole own corridor plus other corridors only within the radius', () => {
    const chop = bySlug.get('chop-zahony')!;
    const list = alternativeCandidates(chop, cps, (x) => x.corridor_slug);
    expect(list.filter((x) => !x.cross).length).toBe(cps.filter((c) => c.corridor_slug === 'ua-hu').length - 1);
    expect(list.filter((x) => x.cross).every((x) => x.km <= CROSS_CORRIDOR_RADIUS_KM)).toBe(true);
  });
});
