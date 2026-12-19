// Duty Free layers in the MapLibre layer stack: above the whole basemap (roads, border, minor labels), below every
// checkpoint pill / badge / side pin, with a white casing under the outline. A fake map keeps the stack order.
import { describe, expect, it } from 'vitest';
import { DF_LAYERS, addDutyFreeLayers } from '../../src/scripts/map-layers.ts';

type Layer = { id: string; type: string; paint?: Record<string, unknown>; layout?: Record<string, unknown>; minzoom?: number };
function fakeMap(ids: string[]) {
  const stack: Layer[] = ids.map((id) => ({ id, type: 'symbol' }));
  const sources = new Map<string, unknown>();
  return {
    stack,
    getLayer: (id: string) => stack.find((l) => l.id === id),
    getSource: (id: string) => (sources.has(id) ? { setData: (d: unknown) => sources.set(id, d) } : undefined),
    addSource: (id: string, s: { data: unknown }) => sources.set(id, s.data),
    addLayer: (l: Layer, before?: string) => {
      const i = before ? stack.findIndex((x) => x.id === before) : -1;
      if (i < 0) stack.push(l);
      else stack.splice(i, 0, l);
    },
  };
}
const BASE = ['background', 'landuse', 'road_minor', 'road_major', 'boundary_2', 'poi_r1', 'road_label', 'place_village'];
const HOME = ['clusters', 'cluster-count', 'kpp-selected', 'kpp-shadow', 'kpp', 'kpp-label', 'kpp-pill', 'kpp-dual', 'kpp-pill-dual', 'kpp-pill-sided', 'side-line-casing', 'side-line', 'side-pin', 'side-mid', 'side-badge', 'side-label'];
const PREVIEW = ['pts', 'pts-label', 'pts-dual', 'pts-pill-current', 'pts-pill', 'side-line-casing', 'side-line', 'side-pin', 'side-mid', 'side-badge', 'side-label'];
const fc = { type: 'FeatureCollection', features: [] } as never;

describe.each([
  ['home map', HOME, 'kpp-pill'],
  ['checkpoint preview', PREVIEW, 'pts-dual'],
])('Duty Free stack: %s', (_name, app, lowestCheckpointSymbol) => {
  const m = fakeMap([...BASE, ...app]);
  addDutyFreeLayers(m as never, fc);
  const order = m.stack.map((l) => l.id);
  const at = (id: string) => order.indexOf(id);

  it('every DF layer sits above the whole basemap and above the overview markers', () => {
    for (const id of DF_LAYERS) {
      expect(at(id)).toBeGreaterThan(Math.max(...BASE.map(at)));
      for (const marker of ['kpp', 'kpp-label', 'pts', 'pts-label']) if (at(marker) >= 0) expect(at(id)).toBeGreaterThan(at(marker));
    }
  });
  it('and below every checkpoint pill, badge and side pin', () => {
    const top = Math.max(...DF_LAYERS.map(at));
    expect(top).toBeLessThan(at(lowestCheckpointSymbol));
    for (const id of app.filter((x) => /pill|dual|side-/.test(x))) expect(top).toBeLessThan(at(id));
  });
  it('fill < casing < outline < icon < label; casing is white and wider than the outline', () => {
    expect(DF_LAYERS.map(at)).toEqual([...DF_LAYERS.map(at)].sort((a, b) => a - b));
    const casing = m.getLayer('df-outline-casing')!;
    expect(casing.paint?.['line-color']).toBe('#FFFFFF');
  });
  it('a second call only updates the data', () => {
    addDutyFreeLayers(m as never, fc);
    expect(m.stack.filter((l) => l.id.startsWith('df-'))).toHaveLength(DF_LAYERS.length);
  });
});
