// Pure selection rules for the map, lists, TOP-3 and «Швидші альтернативи поруч» (no DOM here, unit-tested in
// tests/unit). A colour is always computed for one exact combination of vehicle type + direction; nothing is ever
// borrowed from another vehicle type or the opposite direction (Task 3 / P0.3).
import type { LiveRow } from './live.ts';
import {
  DIRECTIONS,
  STATUS,
  classifyWait,
  isUsableKind,
  sortWait,
  statusOfKind,
  type ClassifyOptions,
  type Direction,
  type DirectionFilter,
  type LiveItem,
  type StatusKey,
  type VehicleType,
  type WaitKind,
} from './status.ts';

export type TypeFilter = 'all' | VehicleType;

/** Items of one vehicle type that match the direction filter, UA → EU first. */
export function itemsFor(row: LiveRow | undefined, type: VehicleType, dir: DirectionFilter): LiveItem[] {
  const byDir = row?.[type];
  if (!byDir) return [];
  return (dir === 'all' ? DIRECTIONS : [dir]).map((d) => byDir[d]).filter((x): x is LiveItem => !!x);
}

/** The queue that colours a checkpoint for the chosen filters. */
export interface Basis {
  status: StatusKey;
  kind: WaitKind;
  type: VehicleType | null;
  direction: Direction | null;
  item?: LiveItem;
}

/** Order of grey kinds when nothing is usable: the most informative one is reported. */
const GRAY_ORDER: WaitKind[] = ['unknown', 'error', 'stale', 'no_data'];

/**
 * Basis for a checkpoint: among the vehicle types `types` (the filter, or every type the crossing serves for «Усі»)
 * and the directions the filter allows, the WORST usable status (a red truck queue is never hidden behind a green
 * car one; with «Усі напрямки» a red EU → UA queue is never hidden behind a green UA → EU one). Ties: longer wait.
 * When no combination has a usable value the basis is grey, with the most informative grey kind.
 */
export function basisFor(row: LiveRow | undefined, types: VehicleType[], dir: DirectionFilter, opts: ClassifyOptions = {}): Basis {
  let best: Basis | null = null;
  let gray: Basis = { status: 'gray', kind: 'no_data', type: types.length === 1 ? types[0] : null, direction: dir === 'all' ? null : dir };
  for (const t of types) {
    for (const item of itemsFor(row, t, dir)) {
      const kind = classifyWait(item, opts);
      if (!isUsableKind(kind)) {
        if (GRAY_ORDER.indexOf(kind) < GRAY_ORDER.indexOf(gray.kind)) gray = { status: 'gray', kind, type: t, direction: item.direction, item };
        continue;
      }
      const status = statusOfKind(item, kind);
      const cand: Basis = { status, kind, type: t, direction: item.direction, item };
      if (
        !best ||
        STATUS[status].sev > STATUS[best.status].sev ||
        (STATUS[status].sev === STATUS[best.status].sev && sortWait(item, kind) > sortWait(best.item, best.kind))
      ) {
        best = cand;
      }
    }
  }
  return best ?? gray;
}

/** Is this basis allowed in «Найменша черга зараз»? Only usable values (no unknown / stale / no_data / error). */
export const isRankable = (b: Basis): boolean => !!b.item && isUsableKind(b.kind);

/** TOP-n by the shortest wait (then fewer vehicles); unknown, stale, no_data and error are left out. */
export function rankLeast<T extends { basis: Basis }>(entries: T[], n = 3): T[] {
  return entries
    .filter((e) => isRankable(e.basis))
    .sort(
      (x, y) =>
        sortWait(x.basis.item, x.basis.kind) - sortWait(y.basis.item, y.basis.kind) ||
        (x.basis.item!.official_vehicles_cnt ?? 0) - (y.basis.item!.official_vehicles_cnt ?? 0),
    )
    .slice(0, n);
}

export interface AltCandidate<K> {
  kpp: K;
  km: number;
  row: LiveRow | undefined;
}

export interface AltResult<K> {
  kpp: K;
  km: number;
  item: LiveItem;
  kind: WaitKind;
}

/**
 * «Швидші альтернативи поруч»: up to `n` nearest candidates with a usable value for exactly `type` + `direction`
 * and a shorter wait than `currentSort` (sortWait of the selected checkpoint; Infinity when it has no usable value).
 */
export function fasterAlternatives<K>(
  candidates: AltCandidate<K>[],
  type: VehicleType,
  direction: Direction,
  currentSort: number,
  opts: ClassifyOptions = {},
  n = 2,
): AltResult<K>[] {
  return candidates
    .map((c) => {
      const item = c.row?.[type]?.[direction];
      return { kpp: c.kpp, km: c.km, item, kind: classifyWait(item, opts) };
    })
    .filter((x): x is AltResult<K> => !!x.item && isUsableKind(x.kind) && sortWait(x.item, x.kind) < currentSort)
    .sort((a, b) => a.km - b.km)
    .slice(0, n);
}
