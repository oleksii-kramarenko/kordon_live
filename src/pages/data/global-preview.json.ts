// Prerendered to dist/data/global-preview.json at build time (no server code at runtime): the draft regions for the
// «Звідки» switcher's preview. No queue values (src/lib/global-preview.ts).
import type { APIRoute } from 'astro';
import catalog from '../../../data/global/crossings_catalog.json' with { type: 'json' };
import registry from '../../../data/global/sources_registry.json' with { type: 'json' };
import { buildGlobalPreview } from '../../lib/global-preview.ts';
import { plannedRegions } from '../../lib/regions.ts';

export const prerender = true;

export const GET: APIRoute = () =>
  new Response(JSON.stringify(buildGlobalPreview(plannedRegions(), catalog as never, registry as never)), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
