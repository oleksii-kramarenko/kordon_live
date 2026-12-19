// Block 2 of the 17.12.2026 sprint: the 3-level map, the Duty Free switch, the no-WebGL fallback, lanes and history.
// The OpenFreeMap style is replaced by a minimal local style (no network), so MapLibre really builds every layer
// (pills, side pins, Duty Free outlines / icons from a SYNTHETIC fixture) and any invalid layer or CSP problem shows
// up as a console error.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const AMENITIES = readFileSync(new URL('../fixtures/osm_amenities_sample.json', import.meta.url), 'utf8');
const STUB_STYLE = JSON.stringify({ version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f5' } }] });

async function watch(page: Page, { stubMap = false, amenities = false } = {}) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Content Security Policy|Refused to (execute|load|apply)/i.test(text)) return void problems.push(`CSP: ${text}`);
    // Offline noise: blocked hosts; glyph PBFs are not part of the stub style.
    if (/Failed to load resource|ERR_|AJAXError|Failed to fetch|glyph|fontstack|Unable to load glyph/i.test(text)) return;
    problems.push(`console: ${text}`);
  });
  await page.route(/raw\.githubusercontent\.com|_vercel\/insights/, (r) => r.abort());
  await page.route(/tiles\.openfreemap\.org/, (r) =>
    stubMap && r.request().url().includes('/styles/') ? r.fulfill({ contentType: 'application/json', body: STUB_STYLE }) : r.abort(),
  );
  if (amenities) await page.route('**/data/osm_amenities.json', (r) => r.fulfill({ contentType: 'application/json', body: AMENITIES }));
  return problems;
}

/** The committed live_status.json with every timestamp moved to «now», so its values are fresh (not grey). */
async function freshLive(page: Page) {
  const live = JSON.parse(readFileSync(new URL('../../public/data/live_status.json', import.meta.url), 'utf8'));
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  live.generated_at = now;
  for (const it of live.items) it.updated_at = now;
  await page.route('**/data/live_status.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(live) }));
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

test('Duty Free switch: in the panel (desktop) / bottom sheet (mobile), toggles, counts OSM zones', async ({ page }) => {
  const problems = await watch(page, { stubMap: true, amenities: true });
  await page.goto('/', { waitUntil: 'networkidle' });
  // First interaction with the map loads MapLibre (and the Duty Free count); done before the sheet covers the map.
  await page.locator('#map').click({ position: { x: 20, y: 300 }, force: true }).catch(() => {});
  if (isMobile(page)) await page.locator('#filters-open').click();
  const toggle = page.locator('#df-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeChecked();
  const box = (await page.locator('label:has(#df-toggle)').boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('#df-note')).toHaveText(/Зон з OpenStreetMap: 3|Зони з OpenStreetMap/);
  await page.locator('label:has(#df-toggle)').click();
  await expect(toggle).not.toBeChecked();
  await page.locator('label:has(#df-toggle)').click();
  await expect(toggle).toBeChecked();
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(sw).toBeLessThanOrEqual(iw);
  expect(problems).toEqual([]);
});

test('map builds all layers (pills, sides, Duty Free) with a local style, without JS / CSP errors', async ({ page }) => {
  const problems = await watch(page, { stubMap: true, amenities: true });
  await page.goto('/?kpp=kosyno-barabas', { waitUntil: 'networkidle' });
  await expect(page.locator('#map canvas.maplibregl-canvas')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#map-loading')).toHaveCount(0, { timeout: 15000 });
  // Drawer with the Duty Free block of this checkpoint (synthetic fixture: one point + one polygon).
  await expect(page.locator('#drawer [data-duty-free]')).toContainText('Зони Duty Free поруч');
  await expect(page.locator('#drawer [data-duty-free] li')).toHaveCount(2);
  // Every zone has its own route link (opens a new tab, no referrer).
  const route = page.locator('#drawer [data-duty-free] li a[data-event="click_route"]');
  await expect(route).toHaveCount(2);
  await expect(route.first()).toHaveAttribute('rel', 'noopener noreferrer');
  await page.waitForTimeout(1500);
  expect(problems).toEqual([]);
});

test('checkpoint page map preview builds its layers with a local style', async ({ page }) => {
  const problems = await watch(page, { stubMap: true, amenities: true });
  await page.goto('/ua-hu/kosyno-barabas', { waitUntil: 'networkidle' });
  // Loads on scroll into view (IntersectionObserver).
  await page.locator('[data-map-preview]').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-map-preview]')).toHaveAttribute('data-state', 'ready', { timeout: 15000 });
  await expect(page.locator('#kpp-duty-free')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(problems).toEqual([]);
});

test('no WebGL: the page explains it and keeps working with the list', async ({ page }) => {
  const problems = await watch(page, { stubMap: true });
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    // @ts-expect-error test override
    HTMLCanvasElement.prototype.getContext = function (type: string, ...rest: unknown[]) {
      return /webgl/i.test(type) ? null : orig.call(this, type as '2d', ...(rest as []));
    };
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.locator('#map').dispatchEvent('pointerdown');
  await expect(page.locator('#map-loading')).toContainText('не підтримує WebGL', { timeout: 10000 });
  await expect(page.locator('tr[data-row]').first()).toBeAttached();
  expect(problems).toEqual([]);
});

test('checkpoint page: lanes by category and the 24-hour history (or its placeholder)', async ({ page }) => {
  const problems = await watch(page);
  await freshLive(page);
  await page.goto('/ua-pl/yahodyn-dorohusk', { waitUntil: 'networkidle' });
  await expect(page.locator('#live-queue [data-lanes]').first()).toContainText('Черги по категоріях / смугах');
  // Every lane of the source is listed (the committed file may predate lane_category: then they show as «other»).
  await expect(page.locator('#live-queue [data-lanes]').first()).toContainText('порожніх');
  const history = page.locator('#live-history');
  await expect(history).not.toContainText('Завантаження історії');
  const charts = await history.locator('svg[role="img"]').count();
  const empty = await history.locator('[data-history-empty]').count();
  expect(charts + empty).toBeGreaterThan(0);
  if (charts) await expect(history.locator('svg[role="img"] path').first()).toHaveAttribute('stroke', '#0369A1');
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(sw).toBeLessThanOrEqual(iw);
  expect(problems).toEqual([]);
});

test('cross-corridor alternatives on a Zakarpattia checkpoint are labelled', async ({ page }) => {
  await watch(page);
  await page.goto('/ua-sk/uzhhorod-vysne-nemecke', { waitUntil: 'networkidle' });
  const across = page.locator('[data-across]');
  await expect(across).toContainText('інша країна');
  await expect(across).toContainText('перевірте документи');
});

test('card of a two-sided crossing: Google Maps + Waze per side, tappable, paused lanes keep their figures', async ({ page }) => {
  const problems = await watch(page);
  await freshLive(page);
  await page.goto('/?kpp=yahodyn-dorohusk', { waitUntil: 'networkidle' });
  const drawer = page.locator('#drawer');
  await expect(drawer).toHaveAttribute('data-state', 'open');
  const routes = drawer.locator('[data-side-routes]');
  for (const code of ['UA', 'PL']) {
    const side = routes.locator(`[data-side="${code}"]`);
    await expect(side.locator('a[href*="google.com/maps/dir"]')).toContainText(`Маршрут на бік ${code}`);
    const waze = side.locator('a[href*="waze.com/ul"]');
    await expect(waze).toHaveAttribute('rel', 'noopener noreferrer');
    await waze.scrollIntoViewIfNeeded();
    const box = (await waze.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  // A paused lane is never shown as «Призупинено» instead of the number the source publishes.
  const lanes = drawer.locator('[data-lanes]').first();
  if (await lanes.locator('[data-lane]').count()) await expect(lanes).toContainText(/\d+ авто/);
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(sw).toBeLessThanOrEqual(iw);
  expect(problems).toEqual([]);
});
