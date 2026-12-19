// Sprint «SEO, монетизація, утримання»: FAQ ↔ FAQPage, internal links, «Перед поїздкою», /business funnel,
// share card, PWA manifest + install hint, ad slots off by default, no layout shift at 390×844.
import { expect, test, type Page } from '@playwright/test';

const BLOCKED = /tiles\.openfreemap\.org|raw\.githubusercontent\.com|_vercel\/insights/;
const block = (page: Page) => page.route(BLOCKED, (r) => r.abort());

async function faqMatchesLd(page: Page) {
  const visible = await page.locator('section[aria-labelledby="faq-h"] summary').allTextContents();
  const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t)).find((o) => o['@type'] === 'FAQPage');
  expect(ld, 'FAQPage JSON-LD').toBeTruthy();
  expect(ld.mainEntity.map((q: { name: string }) => q.name)).toEqual(visible.map((t) => t.replace('⌄', '').trim()));
  return visible.length;
}

test('checkpoint page: extended FAQ = FAQPage, neighbours, guides, «Перед поїздкою»', async ({ page }) => {
  await block(page);
  await page.goto('/ua-pl/shehyni-medyka', { waitUntil: 'networkidle' });
  await expect(page).toHaveTitle(/Шегині — Медика/);
  expect(await faqMatchesLd(page)).toBeGreaterThanOrEqual(6);
  const alt = page.locator('section[aria-labelledby="alt-h"]');
  await expect(alt.locator('h2')).toHaveText('Сусідні КПП та швидші альтернативи');
  expect(await alt.locator('a[href^="/ua-pl/"]').count()).toBeGreaterThanOrEqual(3);
  const guides = page.locator('section[aria-labelledby="guides-h"]');
  await expect(guides.locator('a[href="/guides/zelena-kartka-dlya-vyizdu-za-kordon"]')).toHaveCount(1);
  await expect(guides.locator('a[href="/guides/e-vinyetky-platni-dorohy-eu"]')).toHaveCount(1);
  const trip = page.locator('[data-before-trip="PL"]');
  await expect(trip).toContainText('Перед поїздкою в Польщу');
  for (const a of await trip.locator('a[data-event="click_affiliate"]').all()) {
    await expect(a).toHaveAttribute('rel', 'nofollow sponsored noopener noreferrer');
  }
  await expect(trip).toContainText('Партнерський сервіс');
  // Ads are off by default: no AdSense frame, no loader.
  await expect(page.locator('ins.adsbygoogle')).toHaveCount(0);
  await expect(page.locator('script[src*="googlesyndication"]')).toHaveCount(0);
});

test('corridor page: visible FAQ = FAQPage, guide links', async ({ page }) => {
  await block(page);
  await page.goto('/ua-sk', { waitUntil: 'networkidle' });
  await expect(page).toHaveTitle(/зі Словаччиною/);
  expect(await faqMatchesLd(page)).toBeGreaterThanOrEqual(4);
  await expect(page.locator('section[aria-labelledby="guides-h"] a[href^="/guides/"]')).toHaveCount(5);
});

test('/business: formats, header link, honest form without a key', async ({ page }) => {
  await block(page);
  let posted = false;
  await page.route('https://api.web3forms.com/**', (r) => ((posted = true), r.abort()));
  await page.goto('/ua-pl');
  await page.locator('header a[href="/business"]').click();
  await expect(page).toHaveURL(/\/business$/);
  await expect(page.locator('h1')).toContainText('Реклама для водіїв');
  for (const id of ['corridor_banner', 'checkpoint_pin', 'guide_partner']) await expect(page.locator(`#format-${id}`)).toBeVisible();
  await expect(page.locator('#format-checkpoint_pin a[href="/advertise"]')).toBeVisible();
  await expect(page.locator('#biz-form input[name=botcheck]')).toBeHidden();
  await page.goto('/business?format=guide_partner');
  await expect(page.locator('#biz-form input[value=guide_partner]')).toBeChecked();
  if ((await page.locator('#biz-form').getAttribute('data-enabled')) === 'false') {
    await page.locator('#biz-company').fill('Тест');
    await page.locator('#biz-type').selectOption({ index: 1 });
    await page.locator('#biz-contact').fill('+380 67 123 45 67');
    await page.locator('#biz-form button[type=submit]').click();
    await expect(page.locator('#biz-form-status')).toContainText('не надіслано');
    expect(posted).toBe(false);
  }
});

test('share card: ready text with both names and the direct link, messenger buttons', async ({ page }) => {
  await block(page);
  await page.goto('/ua-pl/shehyni-medyka', { waitUntil: 'networkidle' });
  await page.locator('#kpp-share').click();
  const card = page.locator('#share-card');
  await expect(card).toBeVisible();
  const text = (await card.locator('#share-card-text').textContent()) ?? '';
  expect(text).toContain('КПП Шегині — Медика (Україна — Польща)');
  expect(text).toMatch(/👉 https?:\/\/[^ ]+\/ua-pl\/shehyni-medyka/);
  const tg = card.locator('a[data-event="share_telegram"]');
  await expect(tg).toHaveAttribute('href', /^https:\/\/t\.me\/share\/url\?url=.*shehyni-medyka/);
  await expect(card.locator('a[data-event="share_whatsapp"]')).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/);
  await expect(card.locator('a[data-event="share_viber"]')).toHaveAttribute('href', /^viber:\/\/forward\?text=/);
  for (const a of await card.locator('a').all()) {
    const box = (await a.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
});

test('PWA: manifest, icons, theme-color; install hint only on request in tests and dismissible', async ({ page, request }) => {
  await block(page);
  const res = await request.get('/manifest.webmanifest');
  expect(res.ok()).toBe(true);
  const m = await res.json();
  expect(m.theme_color).toBe('#0369A1');
  expect(m.display).toBe('standalone');
  for (const icon of m.icons as { src: string }[]) expect((await request.get(icon.src)).ok(), icon.src).toBe(true);
  expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  await page.goto('/ua-pl/shehyni-medyka');
  await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#0369A1');
  await expect(page.locator('link[rel=manifest]')).toHaveAttribute('href', '/manifest.webmanifest');
  await expect(page.locator('link[rel=apple-touch-icon]')).toHaveCount(1);
  await expect(page.locator('#install-hint')).toHaveCount(0);
  await page.goto('/ua-pl/shehyni-medyka?install-hint=1');
  const hint = page.locator('#install-hint');
  await expect(hint).toBeVisible();
  await hint.locator('[data-install-close]').click();
  await expect(hint).toHaveCount(0);
});

test('no layout shift on key pages at 390×844 (CLS < 0.05)', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const path of ['/', '/ua-pl', '/ua-pl/shehyni-medyka', '/business']) {
    const page = await ctx.newPage();
    await block(page);
    await page.addInitScript(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
          if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto(path, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    test.info().annotations.push({ type: 'cls', description: `${path}: ${cls.toFixed(4)}` });
    expect(cls, path).toBeLessThan(0.05);
    await page.close();
  }
  await ctx.close();
});
