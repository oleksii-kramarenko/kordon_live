// «Партнер-засновник КПП» exclusivity: at most one founder per ad category per checkpoint at any time.
// Pure (no JSON imports), so both scripts/validate-data.ts (Node) and unit tests use it.
import type { CheckpointAd } from './schemas.ts';

type Ad = Pick<CheckpointAd, 'id' | 'category' | 'is_founder_partner' | 'hidden' | 'active_from' | 'active_until' | 'checkpoint_slug' | 'corridor_slug'>;

export interface FounderConflict {
  a: string;
  b: string;
  category: CheckpointAd['category'];
  slugs: string[];
}

/**
 * Pairs of founder cards (not hidden, not expired on `today`) of the same category whose date ranges overlap and
 * whose checkpoints intersect. `slugsOf` expands a corridor-wide card to the checkpoints of that corridor.
 */
export function founderConflicts<A extends Ad>(ads: A[], slugsOf: (a: A) => string[], today: string): FounderConflict[] {
  const founders = ads.filter((a) => a.is_founder_partner && !a.hidden && a.active_until >= today);
  const out: FounderConflict[] = [];
  founders.forEach((a, i) =>
    founders.slice(i + 1).forEach((b) => {
      if (a.category !== b.category) return;
      const overlap = (a.active_from ?? '0000') <= b.active_until && (b.active_from ?? '0000') <= a.active_until;
      const other = new Set(slugsOf(b));
      const shared = slugsOf(a).filter((s) => other.has(s));
      if (overlap && shared.length) out.push({ a: a.id, b: b.id, category: a.category, slugs: shared });
    }),
  );
  return out;
}
