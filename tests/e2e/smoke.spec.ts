// Smoke tests of the production build on desktop (1440×900) and mobile (390×844), see playwright.config.ts.
// Network: map tiles, GitHub Raw and Vercel insights are blocked, so pages run on their offline fallbacks
// (local /data/live_status.json, «Не вдалося завантажити карту»); every check is about the page itself.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// @axe-core/playwright is typed against its own playwright-core copy; the runtime object is the same Page.
type AxePage = ConstructorParameters<typeof AxeBuilder>[0]['page'];

const PAGES = ['/', '/ua-pl', '/ua-pl/shehyni-medyka', '/guides', '/business', '/advertise', '/privacy'];
const BLOCKED = /tiles\.openfreemap\.org|raw\.githubusercontent\.com|_vercel\/insights/;

/** Console errors and uncaught exceptions, minus the failures of the hosts blocked on purpose. */
async function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // A CSP violation is always a failure.
    if (/Content Security Policy|Refused to (execute|load|apply)/i.test(text)) return void problems.push(`CSP: ${text}`);
    // Expected offline noise: blocked hosts, MapLibre reporting the blocked style.
    if (/Failed to load resource|ERR_|AJAXError|Failed to fetch/i.test(text)) return;
    problems.push(`console: ${text}`);
  });
  await page.route(BLOCKED, (r) => r.abort());
  return problems;
}

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

test.describe('every page', () => {
  for (const path of PAGES) {
    test(`${path}: no horizontal overflow, one h1, main, no JS errors`, async ({ page }) => {
      const problems = await watch(page);
      await page.goto(path, { waitUntil: 'networkidle' });
      const [scrollWidth, innerWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      expect(scrollWidth, 'horizontal overflow').toBeLessThanOrEqual(innerWidth);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.locator('main')).toHaveCount(1);
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', /^https:\/\/[^/]+\//);

      // Every visible interactive element has an accessible name.
      const unnamed = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('a[href], button, input:not([type=hidden]), select, textarea')]
          .filter((el) => el.offsetParent !== null || el.getClientRects().length > 0)
          .filter((el) => {
            const id = el.id;
            const label = id ? document.querySelector(`label[for="${id}"]`) : null;
            const name = (el.getAttribute('aria-label') ?? '') + (el.getAttribute('aria-labelledby') ? 'x' : '') + (el.textContent ?? '').trim() + (label?.textContent ?? '') + (el.closest('label')?.textContent ?? '') + (el.getAttribute('title') ?? '') + ((el as HTMLInputElement).placeholder ?? '');
            return !name.trim() && !(el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type) && el.closest('label'));
          })
          .map((el) => el.outerHTML.slice(0, 120)),
      );
      expect(unnamed).toEqual([]);
      expect(problems).toEqual([]);
    });
  }

  test('axe: no critical violations and no serious colour-contrast issues on key pages', async ({ page }) => {
    await watch(page);
    for (const path of ['/', '/ua-pl', '/ua-pl/shehyni-medyka', '/business', '/advertise']) {
      await page.goto(path, { waitUntil: 'networkidle' });
      // The map canvas is a third-party widget; colour contrast of the tiles is out of our hands.
      const r = await new AxeBuilder({ page: page as unknown as AxePage }).exclude('#map').analyze();
      // Other serious findings are reported in the test output but do not fail; colour contrast must be clean.
      const serious = r.violations.filter((v) => v.impact === 'serious').map((v) => `${v.id}: ${v.nodes.length}`);
      if (serious.length) test.info().annotations.push({ type: 'axe-serious', description: `${path}: ${serious.join(', ')}` });
      const contrast = r.violations
        .filter((v) => v.id === 'color-contrast' && (v.impact === 'serious' || v.impact === 'critical'))
        .flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')} — ${n.failureSummary?.split('\n').pop()?.trim()}`));
      expect(contrast, `${path}: color-contrast`).toEqual([]);
      const critical = r.violations.filter((v) => v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.length}`);
      expect(critical, path).toEqual([]);
    }
  });
});

test.describe('header', () => {
  test('no overlapping items, «+ Бізнес» fully on screen', async ({ page }) => {
    await watch(page);
    await page.goto('/');
    const header = page.locator('header');
    const biz = header.locator('a[href="/business"]');
    await expect(biz).toBeVisible();
    const box = (await biz.boundingBox())!;
    const width = page.viewportSize()!.width;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    // Visible direct items of the header row must not overlap each other.
    const boxes = await header.locator(':scope > div > *').evaluateAll((els) =>
      els.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => [r.left, r.right]),
    );
    for (let i = 1; i < boxes.length; i++) expect(boxes[i][0]).toBeGreaterThanOrEqual(boxes[i - 1][1] - 0.5);
    if (isMobile(page)) {
      await expect(header.locator('nav[aria-label="Розділи сайту"]')).toBeHidden();
      await page.locator('#site-menu-toggle').click();
      await expect(page.locator('#site-menu-panel a[href="/ua-md"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('#site-menu-panel')).toBeHidden();
      await expect(page.locator('#site-menu-toggle')).toBeFocused();
    } else {
      await expect(header.locator('nav[aria-label="Розділи сайту"] a[href="/ua-md"]')).toBeVisible();
    }
  });
});

test.describe('home map and filters', () => {
  test('mobile: filters collapsed, bottom sheet, counts and legend follow the filters, Escape closes', async ({ page }) => {
    test.skip(!isMobile(page), 'mobile layout only');
    await watch(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    const sheet = page.locator('#filters');
    await expect(sheet).toBeHidden();
    // The map takes at least 75 % of the first screen.
    const map = (await page.locator('#map').boundingBox())!;
    expect(map.height).toBeGreaterThanOrEqual(844 * 0.75);
    const bar = (await page.locator('#mobile-bar').boundingBox())!;
    expect(bar.height).toBeLessThanOrEqual(52);

    await page.locator('#filters-open').click();
    await expect(sheet).toBeVisible();
    await expect(sheet).toHaveAttribute('role', 'dialog');
    await expect(sheet).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('#filters-open')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#filters-close')).toBeFocused();
    await expect(page.locator('#live-updated')).toContainText('Оновлено');

    await sheet.locator('label:has(input[name=transport][value=car])').click();
    await sheet.locator('label:has(input[name=direction][value=exit])').click();
    await expect(page.locator('#filters-summary')).toHaveText('Усі · Легкові · UA → EU');
    await expect(sheet.locator('[data-legend-title]')).toHaveText('Черга: легкові · UA → EU');
    // Counts of the legend add up to the checkpoints shown.
    const shown = Number(await page.locator('#shown-count').textContent());
    const counts = await page.locator('#status-legend b').allTextContents();
    expect(counts.map(Number).reduce((a, b) => a + b, 0)).toBe(shown);

    await sheet.locator('label:has(input[name=direction][value=entry])').click();
    await expect(page.locator('#filters-summary')).toHaveText('Усі · Легкові · EU → UA');

    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(page.locator('#filters-open')).toBeFocused();

    // A border chip closes the sheet.
    await page.locator('#filters-open').click();
    await sheet.locator('label:has(input[name=country][value=RO])').click();
    await expect(sheet).toBeHidden();
    await expect(page.locator('#filters-summary')).toContainText('RO');

    // TOP-3 dropdown.
    await page.locator('#top3-open').click();
    await expect(page.locator('#top3-mobile')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#top3-mobile')).toBeHidden();
  });

  test('desktop: floating filter panel and legend, direction switch updates the legend', async ({ page }) => {
    test.skip(isMobile(page), 'desktop layout only');
    await watch(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.locator('#filters')).toBeVisible();
    await expect(page.locator('#mobile-bar')).toBeHidden();
    await page.locator('#filters label:has(input[name=transport][value=truck])').click();
    await page.locator('#filters label:has(input[name=direction][value=exit])').click();
    await expect(page.locator('[data-legend-title]').first()).toHaveText('Черга: вантажні · UA → EU');
  });

  test('checkpoint card opens from the list and the search, Escape returns focus', async ({ page }) => {
    await watch(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    const btn = page.locator('[data-open-kpp="shehyni-medyka"]');
    await btn.scrollIntoViewIfNeeded();
    await btn.focus();
    await page.keyboard.press('Enter');
    const drawer = page.locator('#drawer');
    await expect(drawer).toHaveAttribute('data-state', 'open');
    await expect(page.locator('#drawer-title')).toContainText('Шегині');
    await expect(page).toHaveURL(/\?kpp=shehyni-medyka/);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveAttribute('data-state', 'closed');
    await expect(btn).toBeFocused();

    // Search (inside the bottom sheet on mobile).
    if (isMobile(page)) await page.locator('#filters-open').click();
    await page.locator('#kpp-search').fill('Ягодин');
    await page.keyboard.press('Enter');
    await expect(drawer).toHaveAttribute('data-state', 'open');
    await expect(page.locator('#drawer-title')).toContainText('Ягодин');
    // Main route + (with OSM data) routes to each side's post and to Duty Free zones: every one opens safely.
    const routes = drawer.locator('a[href*="google.com/maps"]');
    expect(await routes.count()).toBeGreaterThanOrEqual(1);
    for (const a of await routes.all()) await expect(a).toHaveAttribute('rel', /noopener noreferrer/);
  });
});

test.describe('search clear button', () => {
  test('«×» in the search clears the field, refocuses it and resets the map / list / counters', async ({ page }) => {
    const problems = await watch(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    if (isMobile(page)) await page.locator('#filters-open').click();
    const input = page.locator('#kpp-search');
    const clear = page.locator('#kpp-search-clear');
    const total = await page.locator('tr[data-row]').count();
    await expect(clear).toBeHidden();
    await input.fill('Шегин');
    await expect(clear).toBeVisible();
    const box = (await clear.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    // The query narrows the counter and the list without a reload.
    await expect(page.locator('#shown-count')).toHaveText('1');
    await expect(page.locator('tr[data-row]:not([hidden])')).toHaveCount(1);
    if (isMobile(page)) await expect(page.locator('#filters-summary')).toContainText('«Шегин»');
    await clear.click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(clear).toBeHidden();
    await expect(page.locator('#kpp-search-list')).toBeHidden();
    await expect(page.locator('#shown-count')).toHaveText(String(total));
    await expect(page.locator('tr[data-row]:not([hidden])')).toHaveCount(total);
    expect(await page.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(1);
    expect(problems).toEqual([]);
  });
});

test.describe('corridor and checkpoint pages', () => {
  test('corridor hub: transport / direction switches re-render the statuses', async ({ page }) => {
    await watch(page);
    await page.goto('/ua-pl', { waitUntil: 'networkidle' });
    await expect(page.locator('h1')).toContainText('Польща');
    const first = page.locator('#kpp-list li [data-cell="status"]').first();
    await expect(first).not.toHaveText('—');
    await page.locator('#corridor-filters label:has(input[name=transport][value=truck])').click();
    await page.locator('#corridor-filters label:has(input[name=direction][value=entry])').click();
    await expect(page.locator('#kpp-list li [data-cell="status"]').first()).toContainText(/EU → UA|не обслуговує|Немає|немає/);
    const types = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(types.join(' ')).toContain('"BreadcrumbList"');
  });

  test('checkpoint page: H1, canonical, JSON-LD, FAQ, map links', async ({ page }) => {
    await watch(page);
    await page.goto('/ua-pl/shehyni-medyka', { waitUntil: 'networkidle' });
    await expect(page.locator('h1')).toHaveText(/^КПП Шегині/);
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', /\/ua-pl\/shehyni-medyka$/);
    const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t)['@type']);
    expect(ld).toEqual(expect.arrayContaining(['BreadcrumbList', 'Place', 'FAQPage']));
    await expect(page.getByText(/Часті питання|FAQ/i).first()).toBeVisible();
    for (const a of await page.locator('a[href*="google.com/maps"], a[href*="waze.com"]').all()) {
      await expect(a).toHaveAttribute('rel', /noopener noreferrer/);
    }
    await expect(page.locator('#live-queue')).not.toContainText('Завантаження…');
  });
});

test('/advertise: honeypot, required fields, no fake success without a form key', async ({ page }) => {
  await watch(page);
  let posted = false;
  await page.route('https://api.web3forms.com/**', (r) => ((posted = true), r.abort()));
  await page.goto('/advertise', { waitUntil: 'networkidle' });
  await expect(page.locator('#ad-form input[name=botcheck]')).toHaveCount(1);
  await expect(page.locator('#ad-form input[name=botcheck]')).toBeHidden();
  const required = await page.locator('#ad-form [required]').count();
  expect(required).toBeGreaterThanOrEqual(3);
  // Empty submit: the browser's validation stops it.
  await page.locator('#ad-form button[type=submit]').click();
  expect(await page.locator('#company').evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(false);
  await expect(page.locator('#form-status')).not.toContainText('Дякуємо');

  const enabled = await page.locator('#ad-form').getAttribute('data-enabled');
  if (enabled === 'false') {
    await expect(page.locator('#form-disabled-note')).toBeVisible();
    // Fill every required field and submit: an honest message, no network request, no «Дякуємо».
    await page.locator('#company').fill('Тестовий паркінг');
    await page.locator('#kpp').selectOption({ index: 1 });
    await page.locator('#ad-form label:has(input[name=category])').first().click();
    await page.locator('#contact').fill('+380 67 123 45 67');
    expect(await page.locator('#ad-form').evaluate((f: HTMLFormElement) => f.checkValidity())).toBe(true);
    await page.locator('#ad-form button[type=submit]').click();
    await expect(page.locator('#form-status')).toContainText('не надіслано');
    expect(posted).toBe(false);
  }
});
