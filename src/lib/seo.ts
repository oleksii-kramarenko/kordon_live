// SEO text helpers. Limits from CLAUDE.md: Title ≤ 60 characters, Description 140–155.
export const TITLE_MAX = 60;
export const DESC_MIN = 140;
export const DESC_MAX = 155;

/** First candidate that fits the title limit (the last one is trimmed if none does). */
export function pickTitle(candidates: string[]): string {
  const ok = candidates.find((t) => t.length <= TITLE_MAX);
  return ok ?? candidates[candidates.length - 1].slice(0, TITLE_MAX - 1).trimEnd() + '…';
}

/**
 * First candidate whose length is within 140–155. Otherwise the longest one that is too short
 * is topped up with `fillers`, or a too-long one is cut at a word boundary.
 */
export function pickDescription(candidates: string[], fillers: string[] = []): string {
  const ok = candidates.find((d) => d.length >= DESC_MIN && d.length <= DESC_MAX);
  if (ok) return ok;
  const short = candidates.filter((d) => d.length < DESC_MIN).sort((a, b) => b.length - a.length)[0];
  if (short) {
    let d = short;
    for (const f of fillers) {
      const next = `${d} ${f}`;
      if (next.length <= DESC_MAX) d = next;
      if (d.length >= DESC_MIN) return d;
    }
    return d;
  }
  const long = candidates.sort((a, b) => a.length - b.length)[0];
  const cut = long.slice(0, DESC_MAX - 1);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,.;:—-]+$/, '') + '…';
}

/** Escapes JSON for a <script type="application/ld+json"> element. */
export const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
