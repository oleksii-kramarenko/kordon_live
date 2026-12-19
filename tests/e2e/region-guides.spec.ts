// Block 5 of the 17.12.2026 sprint: «Звідки → Куди» switcher, no geo request on the static site, the two new guides.
import { expect, test, type Page } from '@playwright/test';

async function watch(page: Page) {
  const problems: string[] = [];
  const requests: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Content Security Policy|Refused to/i.test(text)) return void problems.push(`CSP: ${text}`);
    if (/Failed to load resource|ERR_|AJAXError|Failed to fetch/i.test(text) && !/api\/geo/.test(text)) return;
    problems.push(`console: ${text}`);
  });
  page.on('request', (r) => requests.push(r.url()));
  await page.route(/raw\.githubusercontent\.com|tiles\.openfreemap\.org|_vercel\/insights/, (r) => r.abort());
  return { problems, requests };
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

test('«Звідки → Куди»: UA preselected, remembered, no /api/geo request, no layout overflow', async ({ page }) => {
  const { problems, requests } = await watch(page);
  await page.goto('/');
  if (isMobile(page)) await page.locator('#filters-open').click();
  const select = page.locator('#from-country');
  await expect(select).toBeVisible();
  await expect(select).toHaveValue('UA');
  const box = (await select.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('[data-route-switcher]')).toContainText('Куди');
  // The border chips still work as the «Куди» part.
  await page.locator('label:has(input[name="country"][value="PL"])').click();
  await expect(page.locator('input[name="country"][value="PL"]')).toBeChecked();
  await expect(page.locator('#corridor-native-ad')).toBeHidden();
  // Mobile: tapping a border closes the bottom sheet (by design); reopen it.
  if (isMobile(page) && !(await select.isVisible())) await page.locator('#filters-open').click();
  await select.selectOption('UA');
  expect(await page.evaluate(() => localStorage.getItem('kl:from'))).toBe('UA');
  await expect.poll(() => select.getAttribute('data-geo-source')).not.toBeNull();
  expect(requests.filter((u) => u.includes('/api/geo'))).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
});

test('«Звідки»: a draft region shows its catalog as a preview, no queues, UA chips and TOP-3 untouched', async ({ page }) => {
  const { problems } = await watch(page);
  await page.goto('/', { waitUntil: 'networkidle' });
  if (isMobile(page)) await page.locator('#filters-open').click();
  const select = page.locator('#from-country');
  const panel = page.locator('#region-preview');
  const chips = page.locator('[data-ua-destinations]');
  await expect(panel).toBeHidden();
  const labels = await select.locator('option').allTextContents();
  expect(labels.some((l) => /чернетка/.test(l))).toBe(true);

  await select.selectOption('region:na');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-preview-badge]')).toHaveText('Чернетка · попередній перегляд');
  await expect(chips).toBeHidden();
  await expect(panel.locator('[data-preview-list] li').first()).toContainText('Немає живих даних');
  // Missing feeds never read as minutes.
  expect(await panel.innerText()).not.toMatch(/\d\s*хв/);
  // A pair narrows the list; each chip is a 44 px target.
  const all = await panel.locator('[data-preview-list] li').count();
  const pair = panel.locator('label:has(input[name="preview-pair"][value="US-CA"])');
  expect((await pair.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await pair.click();
  await expect(panel.locator('input[name="preview-pair"][value="US-CA"]')).toBeChecked();
  const usca = await panel.locator('[data-preview-list] li').count();
  expect(usca).toBeGreaterThan(0);
  expect(usca).toBeLessThan(all);
  // The Ukrainian list below is not touched by the preview.
  await expect(page.locator('tr[data-row]:not([hidden])')).toHaveCount(43);
  expect(await page.evaluate(() => localStorage.getItem('kl:from') ?? '')).not.toMatch(/region/);

  await panel.locator('[data-preview-back]').click();
  await expect(select).toHaveValue('UA');
  await expect(panel).toBeHidden();
  await expect(chips).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
});

for (const slug of ['zelena-kartka-dlya-vyizdu-za-kordon', 'e-vinyetky-platni-dorohy-eu']) {
  test(`guide /guides/${slug}: H1, Article JSON-LD, official partner links, in sitemap`, async ({ page, request }) => {
    const { problems } = await watch(page);
    await page.goto(`/guides/${slug}`);
    await expect(page.locator('h1')).toHaveCount(1);
    const types = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(types.join(' ')).toContain('"Article"');
    const external = page.locator('main a[href^="https://"]');
    expect(await external.count()).toBeGreaterThan(0);
    for (const rel of await external.evaluateAll((as) => as.map((a) => a.getAttribute('rel') ?? ''))) expect(rel).toContain('noopener');
    // No invented prices: no currency amounts in the text.
    const text = await page.locator('main').innerText();
    expect(text).not.toMatch(/\d+\s?(грн|€|EUR|zł|PLN|Ft|HUF|lei|RON|MDL)\b/);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect(sitemap).toContain(`/guides/${slug}<`);
    expect(problems).toEqual([]);
  });
}
