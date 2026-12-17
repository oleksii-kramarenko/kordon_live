// ECHERHA_CHECKPOINTS (src/lib/echerha.ts) is a hand-kept list: it must not drift from the data.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ECHERHA_CHECKPOINTS, echerhaFor } from '../../src/lib/echerha.ts';
import { servedTypes } from '../../src/scripts/queue-render.ts';

const read = (p: string) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const checkpoints: { slug: string; vehicles: Parameters<typeof servedTypes>[0]['vehicles'] }[] = read('../../src/data/checkpoints.json');
const live: { items: { slug: string; vehicle_type: string; source_name: string }[] } = read('../../public/data/live_status.json');
const bySlug = new Map(checkpoints.map((c) => [c.slug, c]));

/**
 * єЧерга publishes truck / bus lanes where the registry (checkpoints.json, vehicles not yet verified with ДПСУ) lists
 * no such traffic. Kept as found on 17.12.2026 for the owner to check (docs/ROADMAP.md); a NEW conflict fails the test.
 */
const KNOWN_REGISTRY_CONFLICTS = new Set([
  'diakivtsi-racovat/truck',
  'maloiaroslavets-pershyi-ceadir-lunga/truck',
  'maloiaroslavets-pershyi-ceadir-lunga/bus',
  'tabaky-mirnoe/truck',
]);

describe('ECHERHA_CHECKPOINTS consistency', () => {
  it('every slug is one of the 43 checkpoints', () => {
    for (const slug of Object.keys(ECHERHA_CHECKPOINTS)) expect(bySlug.has(slug), slug).toBe(true);
  });

  it('covers every checkpoint / type that єЧерга publishes in live_status.json', () => {
    const missing = live.items
      .filter((i) => i.source_name.startsWith('єЧерга'))
      .filter((i) => !(ECHERHA_CHECKPOINTS[i.slug] ?? []).includes(i.vehicle_type as never))
      .map((i) => `${i.slug}/${i.vehicle_type}`);
    expect(missing).toEqual([]);
  });

  it('lists only vehicle types the registry allows, apart from the known conflicts', () => {
    const conflicts = Object.entries(ECHERHA_CHECKPOINTS).flatMap(([slug, types]) =>
      types.filter((t) => !servedTypes(bySlug.get(slug)!).includes(t)).map((t) => `${slug}/${t}`),
    );
    expect(conflicts.filter((c) => !KNOWN_REGISTRY_CONFLICTS.has(c))).toEqual([]);
  });

  it('describes the covered types in Ukrainian', () => {
    expect(echerhaFor('reni-giurgiulesti')).toBe('вантажівок і легкових авто');
    expect(echerhaFor('ustyluh-zosin')).toBe('вантажівок і автобусів');
    expect(echerhaFor('nowhere')).toBeNull();
  });
});
