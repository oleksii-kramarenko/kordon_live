// Plain-language explanations for grey markers on the home map (Block 1 of the 17.12.2026 sprint): when the whole
// file is old, and when a vehicle type + direction simply has no open official source on some borders.
// Pure functions (no DOM), unit-tested in tests/unit/freshness.test.ts.
import { ageMin, formatKyivDateTime, type LiveData, type WaitKind } from './status.ts';

export interface StaleNote {
  /** «Останнє оновлення: 17.12.2026 о 09:56 (Київ) — дані застаріли понад 185 хв» */
  text: string;
  ageMin: number;
}

/**
 * The collection time of the file (generated_at) is older than its freshness threshold: every value is stale, so
 * the page says exactly when data last arrived instead of only «43 немає даних». null when the file is fresh.
 */
export function staleNote(live: LiveData, now: number = Date.now()): StaleNote | null {
  const age = ageMin(live.generated_at, now);
  if (!Number.isFinite(age) || age <= live.stale_after_min) return null;
  return { text: `Останнє оновлення: ${formatKyivDateTime(live.generated_at)} — дані застаріли понад ${age} хв`, ageMin: age };
}

/**
 * Countries where EVERY listed checkpoint has no value at all (no_data) for the chosen combination: the official
 * sources do not publish it (e.g. cars UA → EU on the Polish, Slovak and Moldovan borders). Stale or ambiguous values
 * are not «uncovered»: a source exists there. Order of first appearance.
 */
export function uncoveredCountries<C extends string>(entries: { country: C; kind: WaitKind }[]): C[] {
  const all = new Map<C, boolean>();
  for (const e of entries) all.set(e.country, (all.get(e.country) ?? true) && e.kind === 'no_data');
  return [...all].filter(([, none]) => none).map(([c]) => c);
}

/** «Польщею, Словаччиною та Молдовою» from instrumental-case names. */
export function joinUa(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} та ${names[names.length - 1]}`;
}
