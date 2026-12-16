// Renders public/og-default.png (1200×630) — the default social preview (OpenGraph / Twitter) image.
// Usage: node scripts/build_og_image.mjs   (needs Playwright + Chromium, e.g. `npx playwright install chromium`)
import { createRequire } from 'node:module';
// CommonJS require so a globally installed Playwright (NODE_PATH=$(npm root -g)) also works.
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const font = (sub) =>
  readFileSync(new URL(`node_modules/@fontsource-variable/inter/files/inter-${sub}-wght-normal.woff2`, root)).toString('base64');

const html = `<!doctype html><html lang="uk"><head><meta charset="utf-8"><style>
@font-face{font-family:Inter;font-weight:100 900;src:url(data:font/woff2;base64,${font('latin')}) format('woff2');unicode-range:U+0000-00FF,U+2000-206F,U+2190-21FF}
@font-face{font-family:Inter;font-weight:100 900;src:url(data:font/woff2;base64,${font('cyrillic')}) format('woff2');unicode-range:U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116}
*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;font-family:Inter,sans-serif;color:#fff;overflow:hidden;
  background:radial-gradient(900px 520px at 88% 10%,rgba(2,132,199,.38),transparent 60%),#0F2942;position:relative}
.wrap{position:absolute;inset:0;padding:84px 88px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:22px}
.logo{width:96px;height:96px;border-radius:24px;background:rgba(255,255,255,.08);border:2px solid rgba(255,255,255,.16);display:grid;place-items:center}
.name{font-size:76px;font-weight:800;letter-spacing:-.03em}
.name span{color:#7DD3FC}
.sub{margin-top:52px;font-size:50px;font-weight:600;line-height:1.18;letter-spacing:-.015em;max-width:880px}
.meta{margin-top:auto;display:flex;align-items:center;gap:28px;font-size:28px;color:rgba(255,255,255,.78);font-weight:500}
.dots{display:flex;gap:12px}.dots i{width:22px;height:22px;border-radius:50%;display:block}
.url{margin-left:auto;font-weight:600;color:#fff}
.line{position:absolute;right:-40px;top:250px;width:520px;height:300px;opacity:.18}
</style></head><body>
<svg class="line" viewBox="0 0 520 300" fill="none"><path d="M10 40 C120 10 150 120 240 110 S360 200 420 170 S500 260 515 290" stroke="#fff" stroke-width="6" stroke-dasharray="18 14" stroke-linecap="round"/></svg>
<div class="wrap">
  <div class="brand">
    <div class="logo"><svg width="58" height="58" viewBox="0 0 24 24"><path fill="#7DD3FC" d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z"/></svg></div>
    <div class="name">Kordon <span>Live</span></div>
  </div>
  <div class="sub">Моніторинг черг на кордоні України</div>
  <div class="meta">
    <div class="dots"><i style="background:#16A34A"></i><i style="background:#D97706"></i><i style="background:#DC2626"></i></div>
    <div>43 КПП · Польща, Словаччина, Угорщина, Румунія, Молдова</div>
  </div>
</div></body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: fileURLToPath(new URL('public/og-default.png', root)), type: 'png' });
await browser.close();
console.log('Wrote public/og-default.png');
