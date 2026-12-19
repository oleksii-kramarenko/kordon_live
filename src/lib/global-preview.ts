// Preview of the regions prepared in data/global/ but not live (regions.json → enabled: false): which border pairs
// and crossings the draft catalog holds, which have coordinates of both sides from OpenStreetMap and which open queue
// source has an adapter. Deliberately WITHOUT any queue value: nothing here may read as «0 хв» or as a status colour,
// and nothing is mixed into the Ukrainian TOP-3, map or list. Built at build time (src/pages/data/global-preview.json.ts)
// and fetched by the «Звідки» switcher only when a preview region is chosen.
import type { PlannedRegion } from './regions.ts';

export const COUNTRY_UA: Record<string, string> = {
  UA: 'Україна', PL: 'Польща', SK: 'Словаччина', HU: 'Угорщина', RO: 'Румунія', MD: 'Молдова', BG: 'Болгарія',
  RS: 'Сербія', HR: 'Хорватія', BA: 'Боснія і Герцеговина', TR: 'Туреччина', US: 'США', MX: 'Мексика', CA: 'Канада',
};
export const TYPE_UA: Record<string, string> = { road: 'дорога', bridge: 'міст', tunnel: 'тунель', ferry: 'пором' };
export const ADAPTER_UA: Record<string, string> = {
  production: 'працює',
  offline_tested: 'адаптер перевірено на офлайн-фікстурах, за розкладом не запущено',
  planned: 'адаптера ще немає',
  not_integrated: 'не використовується',
};

export interface PreviewCrossing {
  id: string;
  name: string;
  pair: string;
  type: string;
  /** Both sides from OpenStreetMap (exact_osm), not checked on site. */
  sides: boolean;
  /** Queue sources that publish this crossing (none is scheduled yet). */
  sources: string[];
}
export interface PreviewPair {
  pair: string;
  label_ua: string;
  crossings: number;
  with_both_sides: number;
  with_open_queue_source: number;
}
export interface PreviewRegion {
  id: string;
  label_ua: string;
  status: PlannedRegion['status'];
  live: false;
  launch_criteria_ua: string;
  pairs: PreviewPair[];
  crossings: PreviewCrossing[];
  sources: { id: string; name: string; adapter_ua: string }[];
}
export interface GlobalPreview {
  schema: 'kl-global-preview-1';
  generated_at: string;
  note: string;
  regions: PreviewRegion[];
}

type CatalogCrossing = {
  id: string;
  name: string;
  region: string;
  side_a?: { coord_precision?: string } | null;
  side_b?: { coord_precision?: string } | null;
  catalog: { pair: string; type: string; queue_sources: { id: string }[]; live_queue: boolean };
};
type Catalog = { generated_at: string; crossings: CatalogCrossing[]; pairs: Record<string, Omit<PreviewPair, 'pair' | 'label_ua'> & { region: string }> };
type Registry = { sources: { id: string; name: string; adapter_status: string }[] };

export const pairLabel = (pair: string): string =>
  pair
    .split('-')
    .map((c) => COUNTRY_UA[c] ?? c)
    .join(' — ');

export function buildGlobalPreview(planned: [string, PlannedRegion][], catalog: Catalog, registry: Registry): GlobalPreview {
  const sourceName = new Map(registry.sources.map((s) => [s.id, s]));
  return {
    schema: 'kl-global-preview-1',
    generated_at: catalog.generated_at,
    note: 'Draft catalog, no queue values. Sides: © OpenStreetMap contributors, ODbL 1.0 (where present).',
    regions: planned.map(([id, r]) => {
      const crossings = catalog.crossings
        .filter((c) => c.region === id && r.pairs.includes(c.catalog.pair))
        .map((c) => ({
          id: c.id,
          name: c.name,
          pair: c.catalog.pair,
          type: c.catalog.type,
          sides: c.side_a?.coord_precision === 'exact_osm' && c.side_b?.coord_precision === 'exact_osm',
          sources: [...new Set(c.catalog.queue_sources.map((s) => s.id))],
        }))
        .sort((a, b) => a.pair.localeCompare(b.pair) || a.name.localeCompare(b.name));
      const ids = [...new Set([...r.queue_source_ids, ...crossings.flatMap((c) => c.sources)])];
      return {
        id,
        label_ua: r.label_ua,
        status: r.status,
        live: false as const,
        launch_criteria_ua: r.launch_criteria_ua,
        pairs: r.pairs.map((pair) => {
          const p = catalog.pairs[pair];
          return {
            pair,
            label_ua: pairLabel(pair),
            crossings: p?.crossings ?? 0,
            with_both_sides: p?.with_both_sides ?? 0,
            with_open_queue_source: p?.with_open_queue_source ?? 0,
          };
        }),
        crossings,
        sources: ids
          .filter((s) => sourceName.has(s))
          .map((s) => ({ id: s, name: sourceName.get(s)!.name, adapter_ua: ADAPTER_UA[sourceName.get(s)!.adapter_status] ?? sourceName.get(s)!.adapter_status })),
      };
    }),
  };
}
