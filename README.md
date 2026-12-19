# Kordon Live

Карта та довідник 43 діючих автомобільних пунктів пропуску (КПП) України на кордонах з Польщею, Словаччиною, Угорщиною, Румунією та Молдовою: онлайн-статус черг, окремі SEO-сторінки для кожного КПП і коридору.

```bash
npm install
cp .env.example .env   # необовʼязково: публічні змінні збірки (див. «Змінні середовища»)
npm run dev        # локальний сервер
npm run validate   # перевірка даних (43 КПП, коридори, live-статуси, партнери)
npm run check      # перевірка типів Astro/TS (ціль: 0 errors / 0 warnings / 0 hints)
npm test           # юніт-тести TS (Vitest, tests/unit)
npm run build      # validate + astro build → dist/
npm run test:e2e   # Playwright E2E на зібраному dist/ (див. «Тести»)
python3 -m unittest scripts/test_fetch_queues.py                    # тести колектора черг
python3 scripts/fetch_queues.py --offline scripts/fixtures --dry-run  # колектор на фікстурах, без мережі й запису
```

Правила дизайну, структура даних і обмеження Етапу 1 — у [CLAUDE.md](./CLAUDE.md).

## Архітектура

Статичний сайт без бекенду: увесь HTML збирається один раз, а свіжі черги браузер підвантажує окремим JSON-файлом, який кожні 30 хв оновлює GitHub Actions.

```
 ┌─────────────────────────── збірка (Vercel, лише при зміні коду) ───────────────────────────┐
 │ ENRICHMENT у scripts/build_checkpoints.py ─► src/data/checkpoints.json (поточний реєстр)   │
 │ npm run validate (Zod-схеми src/lib/schemas.ts) ─► astro build (SSG) ─► dist/ ─► Vercel CDN │
 └────────────────────────────────────────────────────────────────────────────────────────────┘
 ┌──────────────────────── дані черг (GitHub Actions, кожні 30 хв) ───────────────────────────┐
 │ scripts/fetch_queues.py: єЧерга · granica.gov.pl · Румунія · Угорщина (ДПСУ вимкнено)     │
 │   ─► public/data/live_status.json + data/queue_history.json ─► коміт у main [skip ci]       │
 └────────────────────────────────────────────────────────────────────────────────────────────┘
 ┌──────────────────────────────────────── браузер ───────────────────────────────────────────┐
 │ готовий HTML (працює без JS) ─► fetch(live_status.json з GitHub Raw, fallback — з деплою)  │
 │ ─► статуси, бейджі, тренд; MapLibre вантажиться лише коли карта у видимій зоні             │
 └────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Шар | Технологія |
| --- | --- |
| Фреймворк | Astro, `output: 'static'`, `build.format: 'file'`, `trailingSlash: 'never'` (узгоджено з `cleanUrls` / `trailingSlash: false` у `vercel.json`) |
| Мова, типи | TypeScript (`astro/tsconfigs/strict`), Zod-схеми даних у `src/lib/schemas.ts` |
| Стилі | Tailwind CSS v4 (`@tailwindcss/vite`), токени Daylight High-Contrast UI у `src/styles/global.css`; шрифт Inter самохоститься (`@fontsource-variable/inter`) |
| Карта | MapLibre GL JS + безкоштовні векторні тайли OpenFreeMap, без API-ключів; динамічний `import()`. На головній бібліотека (≈ 300 КБ gzip JS + CSS + воркер) вантажиться лише після першого рендеру: при першій взаємодії з контейнером карти (`pointerdown` / `focusin` / `click` / `touchstart` / `wheel`) або коли браузер вільний (`requestIdleCallback`, fallback `setTimeout` 1200 мс); CSS карти підключається тоді ж, а не блокуючим `<link>`. Без WebGL карта не вантажиться, працюють фільтри, ТОП-3, список і картка КПП |
| Збір черг | Python 3.11+ (стандартна бібліотека + `tzdata`), GitHub Actions `.github/workflows/update-queues.yml` |
| Хостинг | Vercel (статика з `dist/`), автодеплой з GitHub |
| Аналітика | Vercel Web Analytics (`@vercel/analytics`), без cookies |

### Сторінки

| URL | Файл | Що на сторінці |
| --- | --- | --- |
| `/` | `src/pages/index.astro` + `src/scripts/home-map.ts` | карта з фільтрами (кордон, транспорт, напрямок), ТОП-3, Drawer КПП із 4 блоками, таблиця всіх 43 КПП (на мобільному — картки) |
| `/{corridor}` (5) | `src/pages/[corridor]/index.astro` | хаб коридору: `/ua-pl`, `/ua-sk`, `/ua-hu`, `/ua-ro`, `/ua-md` |
| `/{corridor}/{slug}` (43) | `src/pages/[corridor]/[slug].astro` + `src/scripts/kpp-page.ts` | сторінка КПП: паспорт, офіційна черга, тренд, сервіси, FAQ, сусідні КПП |
| `/business` | `src/pages/business.astro` + `src/scripts/lead-form.ts` | посадкова для рекламодавців (кнопка «+ Бізнес» у шапці): аудиторія, 3 формати (банер у коридорі, закріплений блок біля КПП, партнерство в гайдах), заявка (Web3Forms); `?format=corridor_banner \| checkpoint_pin \| guide_partner` обирає формат |
| `/advertise` | `src/pages/advertise.astro` | тариф «Партнер-засновник КПП», прев'ю картки, заявка рекламодавця (Web3Forms); `?checkpoint=<slug>` підставляє КПП |
| `/privacy`, `/terms` | `src/pages/*.astro` | політика конфіденційності, умови |
| `/sitemap.xml` | `src/pages/sitemap.xml.ts` | пререндериться у файл; на нього посилається `/robots.txt` (`src/pages/robots.txt.ts`) |

### Основні модулі

| Файл | Призначення |
| --- | --- |
| `src/lib/site.ts` | **єдине джерело** origin сайту (`PUBLIC_SITE_URL`, інакше поточний продакшн-домен), бренду «Kordon Live», опису й OG-зображення. Його читають `astro.config.mjs`, `BaseLayout`, `ld.ts`, `sitemap.xml.ts`, `robots.txt.ts`, шапка й футер |
| `src/layouts/BaseLayout.astro` | `<head>`: Title, Description, canonical, OpenGraph і Twitter Cards, JSON-LD; Vercel Web Analytics |
| `src/lib/seo.ts`, `src/lib/ld.ts` | Title ≤ 60 і Description 140–155 символів; JSON-LD `WebSite` (головна), `BreadcrumbList`, `Place`, `FAQPage`, `ItemList`, `Article` |
| `src/lib/freshness.ts` | пояснення сірих маркерів: «Останнє оновлення … — дані застаріли понад N хв» і країни без відкритого джерела для обраних «тип + напрямок» |
| `src/lib/founders.ts` | ексклюзивність «Партнера-засновника» (одна категорія на КПП), спільна для `validate-data` і тестів |
| `src/lib/liveStatus.ts`, `src/lib/live.ts` | завантаження `live_status.json` (GitHub Raw → fallback на локальну копію), індекс за КПП, «ковзні» демо-дані |
| `src/lib/status.ts` | пороги статусів (< 60 / 60–180 / > 180 хв), класифікація `wait_kind`, поріг свіжості за джерелом (granica 210 хв, решта 120), напрямки, формат часу за Києвом |
| `src/lib/queue.ts` | чисті правила вибору: колір КПП за «тип + напрямок», ТОП-3, швидші альтернативи (покриті тестами `tests/unit`) |
| `src/scripts/drawer.ts` | HTML Drawer на головній: 4 окремі картки КПП |
| `src/scripts/queue-render.ts` | спільні шматки HTML черг: бейдж статусу, тренд, префікси напрямку, текст «Дані не оновлювалися з …», `servedTypes` (для drawer, сторінок КПП і коридорів, головної) |
| `src/scripts/site-menu.ts` | мобільне меню шапки (`<details>`, працює без JS; JS додає Escape, закриття поза меню й повернення фокусу) |
| `src/scripts/share.ts` | кнопка «Поділитися»: `navigator.share` на мобільних, інакше копіювання прямого посилання на сторінку КПП («Посилання скопійовано ✓») |
| `src/scripts/copy-coords.ts` | кнопка «Копіювати GPS» |
| `src/scripts/map-preview.ts` | міні-карта на сторінках КПП і коридорів, вантажиться через IntersectionObserver |
| `scripts/fetch_queues.py` | колектори черг, злиття (перший у `COLLECTORS` виграє, напрямки не змішуються), історія 24 год і тренд 3 год, рядок `SUMMARY:` |
| `scripts/build_checkpoints.py` | перегенеровує `src/data/checkpoints.json` зі словника `ENRICHMENT` (транспорт, графік, опис, примітки, FAQ); назви й координати бере з поточного JSON або з xlsx, переданого аргументом |
| `scripts/validate-data.ts` | перевірка даних перед кожною збіркою |
| `scripts/build_og_image.mjs` | рендерить `public/og-default.png` |

Дорожня карта і стан відносно аудиту 16.12.2026 — [docs/ROADMAP.md](./docs/ROADMAP.md).

### Партнери й реклама (`src/data/partners.json`)

Усі монетизаційні посилання та картки рекламодавців живуть в одному файлі. Схема — `partnersSchema` у `src/lib/schemas.ts`, перевірка — `npm run validate` (запускається перед кожною збіркою). Код відображення — `src/lib/partners.ts`, спільний для сторінки КПП і Drawer на головній.

- `global_cpa` — блок «Перед поїздкою в <країну>» на всіх КПП (`beforeTripHtml` у `src/lib/partners.ts`: сторінка КПП і Drawer): `green_card` (Зелена картка), `vignette` за країною напрямку (`PL`, `SK`, `HU`, `RO`, `MD`) і необовʼязковий `travel_insurance` (туристична страховка) — поки його `href` порожній (`""`), кнопка не показується; вставте реферальне `https://`-посилання одним рядком, і вона зʼявиться на всіх 43 КПП. Поля: `label`, `href` (лише `https://`), `is_affiliate`, необовʼязковий `subid_param`. Щоб підключити партнерську програму, замініть `href` на реферальне посилання, поставте `is_affiliate: true` і, якщо CPA-мережа приймає саб-айді, вкажіть його назву в `subid_param` (напр. `"sub_id"`). `disclosure` — текст примітки «Партнерський сервіс».
  - `tracking` — `utm_source` / `utm_medium`. До кожної CPA-кнопки автоматично додаються `utm_source`, `utm_medium`, `utm_campaign=<slug КПП>` (на гайдах — `guide-…`), `utm_content=<green_card | vignette_XX>` і, якщо задано, `<subid_param>=<slug КПП>` (`cpaHref` у `src/lib/partners.ts`). Наявні параметри партнерського URL зберігаються.
  - Усі партнерські й рекламні посилання мають `rel="nofollow sponsored noopener noreferrer"`. Клік надсилає подію Vercel Analytics (`click_affiliate` / `click_partner` з полями `kpp` і `partner`) через `src/scripts/track-clicks.ts`; так само відстежуються всі елементи з `data-event`. Власні події Vercel Analytics доступні на тарифі Pro.
- `checkpoint_ads` — картки бізнесів у блоці «Сервіси поруч із КПП». Якщо для КПП немає активної картки, показується слот «Вільне місце для бізнесу біля цього КПП» з переходом на `/advertise?checkpoint=<slug>` (КПП підставляється у форму).

| Поле | Обовʼязкове | Опис |
| --- | --- | --- |
| `id` | так | унікальний латинський ідентифікатор, напр. `krakivets-parking-2027` |
| `checkpoint_slug` або `corridor_slug` | одне з двох | конкретний КПП (`krakivets-korczowa`) або весь коридор (`ua-pl`) |
| `title` | так | назва бізнесу (до 70 символів) |
| `category` | так | `Паркінг`, `СТО`, `Брокер`, `Страхування` або `Готель` |
| `description` | так | 10–220 символів |
| `phone_or_tg` | так | `+380 67 123 45 67`, `@username` або `https://t.me/username` |
| `map_url` | так | посилання на точку в Google Maps / Waze (кнопка «Маршрут») |
| `is_founder_partner` | так | тариф «Партнер-засновник КПП»: бейдж і місце нагорі; валідатор не пропустить двох активних засновників однієї категорії на одному КПП |
| `active_from` | ні | перший день показу (YYYY-MM-DD, за Києвом) |
| `active_until` | так | останній день показу включно; після нього картка зникає сама (браузер перевіряє дату, навіть якщо сайт давно не перезбирався) |
| `hidden` | ні | `true` — чернетка або пауза: запис лишається у файлі, але не показується |

Приклад запису (тестовий, вигаданий; `hidden: true`, тож на сайті не зʼявиться). Щоб додати справжнього партнера, скопіюйте його в масив `checkpoint_ads`, заповніть реальні дані й приберіть `hidden`:

```json
{
  "id": "demo-krakivets-parking",
  "checkpoint_slug": "krakivets-korczowa",
  "title": "TIR-паркінг «Приклад»",
  "category": "Паркінг",
  "description": "Охоронювана стоянка для легкових і вантажних авто, душ, кафе. 2 км до КПП.",
  "phone_or_tg": "+380 00 000 00 00",
  "map_url": "https://www.google.com/maps/search/?api=1&query=49.9546,23.1162",
  "is_founder_partner": true,
  "active_from": "2027-01-01",
  "active_until": "2027-03-31",
  "hidden": true
}
```

Після правки: `npm run validate`, коміт у `main` — Vercel перезбере сайт.

### Google AdSense (`src/data/ads.json`, `public/ads.txt`)

Зарезервовані слоти: сторінка КПП (після чотирьох блоків, перед FAQ), хаб коридору (`slots.corridor`, під картою, перед FAQ) і гайди (після тексту). Висота блоку фіксована до й після завантаження (280 px на мобільному, 120 px від 768 px; `.ad-box` у `global.css`), тож CLS = 0. На головній слотів немає, щоб нічого не перекривало карту. Поки `"enabled": false`, слоти не рендеряться зовсім: ні рамки, ні напису «Реклама», ні скрипта.

Після схвалення AdSense:

1. `public/ads.txt` — розкоментуйте рядок `google.com, pub-…, DIRECT, f08c47fec0942fa0` зі своїм Publisher ID.
2. `src/data/ads.json` — `"publisher_id": "ca-pub-…"`, ID рекламних блоків у `slots.checkpoint` / `slots.guide` / `slots.corridor`, `"enabled": true`. `npm run validate` не пропустить увімкнену рекламу без відповідного рядка в `ads.txt`.
3. Для відвідувачів з ЄС/ЄЕЗ/Великої Британії увімкніть вікно згоди (AdSense → Privacy & messaging, сертифікована CMP Google). Домени Google для реклами й аналітики вже дозволені в CSP (`vercel.json`).

Скрипт `adsbygoogle.js` підвантажується лише на сторінках зі слотом і лише коли слот наближається до видимої зони (`src/scripts/adsense.ts`); незаповнений слот не згортається (це зсунуло б сторінку), а показує в тій самій рамці картку «Тут може бути ваша реклама» → `/business`.

### SEO-шаблони, FAQ і перелінковка

- Title / Description / H1 будуються з даних: КПП — обидві назви (`title_ua`), категорії транспорту, графік; Duty Free потрапляє в title / description лише коли в `public/data/osm_amenities.json` є запис із `verified: true` (`hasVerifiedDutyFree`). Коридори — «Черги на кордоні з … онлайн: N КПП сьогодні». Ліміти (≤ 60 / 140–155) тримають `pickTitle` / `pickDescription`.
- FAQ (`src/lib/faq.ts`): до 3 питань КПП із `checkpoints.json` додаються згенеровані — як дізнатися чергу, чи діє єЧерга (з `src/lib/echerha.ts`), Duty Free (лише з OSM, з приміткою «уточнюйте на місці») і документи + платні дороги країни. На хабах коридорів — окремий FAQ (цілодобові КПП, єЧерга, вантажівки понад 7,5 т, Duty Free, документи). Видимий список і `FAQPage` JSON-LD — один і той самий масив.
- Перелінковка: «Сусідні КПП та швидші альтернативи» (звичайні `<a href>`), «Корисне перед поїздкою» з гайдами на сторінці КПП і коридору, «Перед поїздкою в <країну>» з посиланнями на гайди Зеленої картки та віньєток.
- `WebSite` без `SearchAction`: Google вимкнув sitelinks search box (листопад 2024), а пошук КПП працює в браузері без URL.

### PWA і «Поділитися»

- `public/manifest.webmanifest` (`theme_color` `#0369A1`, `display: standalone`, іконки 192/512, maskable 512, ярлики коридорів), `apple-touch-icon`, `<meta name="theme-color">`. Service worker навмисно немає: живі дані не кешуються.
- `src/scripts/install-hint.ts` — ненавʼязлива підказка «Kordon Live на головному екрані»: лише на телефоні, з другого візиту, не на карті головної, не в установленому застосунку; «×» ховає на 30 днів. Android/Chrome — кнопка «Встановити» (`beforeinstallprompt`), iPhone — «Поділитися → На екран Додому». `?install-hint=1` показує примусово (QA, E2E).
- «Поділитися» (`src/scripts/share.ts`) відкриває картку з готовим текстом: обидві назви КПП, статус і час очікування за типами транспорту й напрямками (лише свіжі значення), час оновлення (Київ) і джерело, пряме посилання. Кнопки Telegram / Viber / WhatsApp, «Копіювати текст», «Інші додатки…» (Web Share API).

### Соціальні превʼю (Telegram, Viber, Facebook, X)

Кожна сторінка передає в `BaseLayout` власні Title і Description, тож посилання на будь-який із 43 КПП чи 5 коридорів дає в месенджері унікальний заголовок і опис. Набір тегів: `og:title`, `og:description`, `og:url` (канонічна адреса), `og:type`, `og:site_name`, `og:locale`, `og:image` (+ розміри й alt), `twitter:card="summary_large_image"`, `twitter:title`, `twitter:description`, `twitter:image`.

Спільне зображення — `public/og-default.png` (1200×630, фон `#0F2942`, логотип Kordon Live і підзаголовок «Моніторинг черг на кордоні України»). Перегенерувати після зміни дизайну:

```bash
node scripts/build_og_image.mjs   # потрібен Playwright з Chromium
```

Абсолютні адреси в `og:url` і `og:image` будуються від `site` в `astro.config.mjs` (`https://kordon.live`). Telegram кешує превʼю: після зміни тегів оновіть його через бота @WebpageBot.

### Дані КПП

- `src/data/checkpoints.json` — 43 КПП (PL 9, SK 2, HU 6, RO 5, MD 21). Не редагується вручну: правки транспорту, графіку чи опису вносяться в `ENRICHMENT` у `scripts/build_checkpoints.py`, потім `python3 scripts/build_checkpoints.py` (без аргументів: назви, координати й дата реєстру беруться з поточного JSON).
- `src/data/corridors.json` — 5 коридорів.
- Вихідний xlsx-реєстр у репозиторії не зберігається (видалено на Етапі 2, стан на 10.06.2026 уже в `checkpoints.json`). Новий реєстр: `python3 scripts/sync_checkpoints_from_xlsx.py шлях/до/файлу.xlsx [--check]` — оновлення координат і назв без зміни `slug`, описів і FAQ. Сам xlsx не комітити (`*.xlsx` у `.gitignore`).

## Збір даних про черги

```
GitHub Actions (кожні 30 хв)                      Браузер відвідувача
  scripts/fetch_queues.py                           src/lib/liveStatus.ts → fetchLiveStatus()
   ├─ єЧерга            ┐                            1) raw.githubusercontent.com/…/main/public/data/live_status.json?v=<5-хв інтервал>
   ├─ ДПСУ              │                            2) якщо помилка або > 4 с — /data/live_status.json з останнього деплою
   ├─ granica.gov.pl    ├─ злиття за пріоритетом
   ├─ politiadefrontiera.ro │  + історія 24 год + тренд 3 год
   └─ police.hu         ┘
        │
        └─ git commit «chore: update border queue statuses [skip ci]» → main
             (Vercel не перезбирає сайт: ignoreCommand у vercel.json)
```

- Статичний сайт збирається лише при зміні коду. Свіжі черги браузер бере напряму з GitHub Raw, тож оновлення даних не витрачає білд-хвилини Vercel.
- Параметр `?v=Math.floor(Date.now() / 300000)` змінюється раз на 5 хвилин і оминає кеш CDN GitHub (`max-age=300`).
- Час оновлення показується в часовому поясі Києва: «Оновлено 16.12.2026 о 21:37 (Київ), 14 хв тому». Дані, старші за поріг свіжості свого джерела (`items[].stale_after_min`: **210 хв для granica.gov.pl**, яка оновлюється ~кожні 3 год, і 120 хв для решти), стають сірими: «Дані не оновлювалися з …».
- **Важливо:** GitHub Raw віддає файли анонімним відвідувачам лише з **публічного** репозиторію. Для приватного репозиторію запит повертає 404, і сайт показує копію з останнього деплою Vercel (а вона не оновлюється, бо коміти з `[skip ci]` не деплояться). Інший публічний URL можна задати змінною `PUBLIC_LIVE_STATUS_URL`.

### Джерела (адаптери в `scripts/fetch_queues.py`)

Кожне джерело — окремий колектор. Помилка одного (мережа, HTTP-код, змінена розмітка, відсутній ключ) записується в лог і в поле `sources` файлу `live_status.json`, решта працюють далі. Для однієї трійки «КПП + тип транспорту + напрямок» береться перше джерело за пріоритетом. Напрямки ніколи не змішуються: кожен пункт `items[]` має поле `direction` — `exit` (UA → EU, виїзд з України) або `entry` (EU → UA, вʼїзд в Україну).

#### Семантика очікування (`items[].wait_kind`)

| `wait_kind` | Коли | Як показується |
| --- | --- | --- |
| `confirmed_zero` | джерело явно повідомляє 0 хв (RO/HU — «0 min» / «0 perc»; якщо джерело рахує авто, то й 0 авто) | «0 хв», зелений |
| `under_one_hour` | округлення цілими годинами: «0:00» на granica.gov.pl | «< 1 год», зелений |
| `measured` | числовий час > 0 хв | значення, колір за порогами |
| `unknown` | неоднозначно: є авто в черзі, але 0 хв; або 0 авто / 0 хв, які джерело не підтверджує як порожній КПП (єЧерга) | нейтрально (сірий «Неоднозначні дані»), ніколи як «0 хв» |
| `no_data` | значення немає (джерело мовчить понад 6 год) | сірий |
| `stale` / `error` | обчислюються в браузері: пункт старший за свій поріг свіжості; `error` — якщо його джерело в `sources[]` має `status: error` | сірий «Немає свіжих даних» / «Помилка джерела» |

Правила однакові в `scripts/fetch_queues.py` (`classify_wait`) і `src/lib/status.ts` (`inferWaitKind` / `classifyWait`), тож файли без `wait_kind` класифікуються так само. У ТОП-3 «Найменша черга зараз», «Швидші альтернативи поруч» і сортування коридору потрапляють лише `confirmed_zero`, `under_one_hour` (рахується як 59 хв) і `measured`. Колір маркера, кластера, легенда і ТОП-3 рахуються суворо для обраної комбінації «тип транспорту + напрямок» (`src/lib/queue.ts`); якщо для неї даних немає, маркер нейтральний.

| Пріоритет | Джерело | Що дає | Стан (перевірено 16.12.2026) |
| --- | --- | --- | --- |
| 1 | **єЧерга** — `back.echerha.gov.ua/api/v5/workload/{1,2,3}` (1 вантажівки, 2 автобуси, 3 легкові) | авто в черзі, час очікування, окремі черги («≤ 7,5 т», «порожні», «паливовози», «УКТЗЕД 1–24») | Ендпоінт існує, але без заголовка `X-User-Agent` вебклієнта відповідає HTTP 400. Значення заголовка не документоване, тому в коді його немає: задайте секрет `ECHERHA_X_USER_AGENT`. Без нього колектор пропускається. Час очікування береться з `timing.header.text` («12 год 34 хв»), кількість авто — з `vehicle_in_active_queues_counts` |
| 2 | **ДПСУ** — `dpsu.gov.ua` | — | Відкритого API черг немає, сайт віддає перевірку Cloudflare (HTTP 403). Колектор чесно звітує «недоступно» |
| 3 | **Straż Graniczna RP** — `granica.gov.pl` (Україна, WYJAZD Z RP) | очікуваний час (години) для 9 польських КПП: вантажівки, автобуси, легкові; без кількості авто | Працює: статична HTML-таблиця, оновлюється 8 разів на добу. Напрямок — **виїзд з Польщі** (в Україну, `entry`), це вказано в назві джерела. Запит іде з браузерними заголовками `Accept`, `Accept-Language`, `Upgrade-Insecure-Requests` (User-Agent лишається чесним `KordonLiveBot`) і до 3 спроб з паузою 2–3 с при `RemoteDisconnected` / обриві зʼєднання / тайм-ауті / HTTP 429 і 5xx |
| 4 | **Poliția de Frontieră Română** — `politiadefrontiera.ro/ro/traficonline/?vt={1,2}&dt={1,2}` | час очікування (хв) для 5 КПП з Румунією: легкові (`vt=1`) і вантажівки (`vt=2`); без кількості авто й автобусів | Працює: серверна HTML-сторінка (Apache, без Cloudflare і капчі), дані в `var markers = [...]`, параметри працюють без cookies. Обидва напрямки — окремі пункти: **виїзд з Румунії** (`dt=2`, в Україну, `entry`) і **вʼїзд до Румунії** (`dt=1`, з України, `exit`). «Sighetu Marmației» і «… II» — два мости одного КПП Солотвино. Часу заміру сторінка не публікує, тому `updated_at` = час збору |
| 5 | **Rendőrség — Határinfó** — `police.hu/hu/hirek-es-informaciok/hatarinfo?field_hat_rszakasz_value=ukrán határszakasz` | час очікування для 6 КПП з Угорщиною; одне значення на весь КПП або окремо легкові / автобуси / вантажівки (`szgk` / `busz` / `tgk`) | Працює: серверна HTML-сторінка Drupal (без Cloudflare і капчі). Обидва напрямки — окремі пункти: **виїзд з Угорщини** («felől (ki)», `entry`) і **вʼїзд до Угорщини** («felé (be)», `exit`). «Nincs 15 percet meghaladó várakozás» (немає очікування понад 15 хв) записується як 15 хв. Значення на весь КПП застосовується до всіх типів транспорту, які КПП обслуговує. `updated_at` = час збору |
| — | **Прикордонна поліція Молдови** — `border.gov.md` | — | Адаптера немає: сайт публікує новини, добову статистику перетинів і статичну карту Google My Maps, але не час очікування по КПП і не має відкритого ендпоінту. КПП з Молдовою отримують дані з єЧерги (вантажівки, частина автобусів, легкові в Рені) або лишаються сірими |

**Повтори, тайм-аути й відмови доступу** (`Context.http_get`, після інцидентів 18–19.12.2026). Повтори лише на тимчасові збої (обрив зʼєднання, тайм-аут, HTTP 429/5xx) з експоненційною паузою і джитером: 2–3 с, далі 4–6 с, не більше 8 с. `politiadefrontiera.ro`: 10 с на зʼєднання / читання (`RO_TIMEOUT_S`) і 2 спроби (`RO_ATTEMPTS`); замість ≈ 80 с, коли сервер «висить», прогін витрачає до ≈ 23 с. Якщо хост не відповів після всіх спроб або відмовив у доступі (HTTP 401/403), решта запитів до нього в цьому прогоні пропускається (`failed_hosts`), а не повторює ту саму помилку. HTTP 403 від `back.echerha.gov.ua` не повторюється й не обходиться (жодних інших заголовків, проксі чи User-Agent): у лог Actions іде діагностика (`Server`, ознаки CDN/WAF, `Retry-After`), у `sources[].error` — підказка перевірити секрет `ECHERHA_X_USER_AGENT`, а останні валідні значення лишаються у файлі й сіріють за звичайним порогом свіжості.

КПП або тип транспорту без даних від жодного джерела показується сірим. Помилка мережі, HTTP ≥ 400, порожня чи аномальна відповідь (невідомий КПП, від'ємні або нереальні числа, час у майбутньому) ніколи не затирає попереднє значення: останній відомий статус зберігається зі **справжнім** часом оновлення до 6 год (сайт показує «Дані не оновлювалися з …», а не застарілий «зелений»), після 6 год пункт пишеться як `"status": "no_data"` (значення `null`, час останнього заміру), а після 24 год зникає. Останнє значення береться з історії, а якщо її немає — з попереднього `live_status.json`.

Перед записом увесь документ звіряється зі схемою (`validate_live`, дзеркало `liveStatusSchema`); якщо щось не так, файл не перезаписується (лишається попередній). Запис атомарний. У `sources[].error` потрапляє лише коротке повідомлення (`HTTP 503 from …`, `internal error (ValueError)`), без тіла відповіді й traceback — подробиці є тільки в лозі GitHub Actions. Браузер додатково перевіряє кожен пункт (`sanitizeLiveData` у `src/lib/live.ts`) і відкидає невалідні.

Відповідність назв джерел 43 КПП (`src/data/checkpoints.json`): єЧерга — за українськими назвами обох сторін («Ягодин – Дорогуськ…»), granica.gov.pl, politiadefrontiera.ro і police.hu — за назвою сусідньої сторони (лише серед КПП відповідної країни; переходи RO–MD, RO–HU тощо пропускаються). Назви, яких немає серед 43 КПП (наприклад, пором Орлівка – Ісакча), пишуться в лог як «not one of the 43 checkpoints».

### Історія і тренд

`data/queue_history.json` зберігає заміри за останні 24 години (`"slug/тип/напрямок": [{t, cnt, wait, src}]`; старі ключі `"slug/тип"` під час запуску переносяться автоматично, напрямок береться з назви джерела). Тренд: поточний замір порівнюється із заміром того самого джерела, найближчим до моменту «3 год тому» (вікно 1,5–3,5 год). Метрика — кількість авто (єЧерга) або хвилини очікування (granica.gov.pl), поле `trend_delta_unit`. «Стабільна», якщо зміна менша за 10 % (не менше 5 авто / 15 хв).

**Публічна історія для графіка.** Після запису `data/queue_history.json` колектор також пише стиснуту копію `public/data/queue_history.json` (`{generated_at, window_hours: 24, fields: ["t","cnt","wait"], series: {"slug/тип/напрямок": [[unix_s, авто, хв], …]}}`, ≤ 400 КБ, проріджується за потреби; вручну — `--export-history`). Браузер (`src/scripts/history-chart.ts`) бере її з GitHub Raw, інакше з локального файлу, і малює чистий SVG (`role="img"`, `aria-label`, колір `#0369A1`): графік за 24 год на сторінці КПП і спарклайни в Drawer. Менше двох точок — напис «Історія накопичується». Графік — історія, не прогноз.

**Черги по категоріях / смугах.** Кожна смуга в `items[].lanes` має `lane_category`: `loaded_truck`, `empty_truck`, `light_cargo`, `tanker`, `priority_cargo`, `bus_regular`, `bus_irregular`, `passenger`, `other` (класифікатор `classify_lane` у `fetch_queues.py`; «сирі» назви лишаються в `label`). Категорія береться лише з того, що реально публікує джерело: єЧерга — окремі смуги (порожні, цистерни, пріоритетні, автобуси); granica.gov.pl — лише вантажні ≤ 7,5 т / > 7,5 т; RO — легкові й вантажні; HU — легкові / автобуси / вантажні або одне значення на весь перехід. Чого джерело не розділяє, того не вигадуємо.

### Ручний запуск

```bash
pip install -r scripts/requirements.txt            # лише tzdata; решта — стандартна бібліотека Python 3.11+
python3 scripts/fetch_queues.py --dry-run          # зібрати й показати результат, нічого не записуючи
python3 scripts/fetch_queues.py                    # записати public/data/live_status.json і data/queue_history.json
python3 scripts/fetch_queues.py --only ro,hu       # лише вибрані колектори: echerha, dpsu, granica, ro, hu
ECHERHA_X_USER_AGENT='…' python3 scripts/fetch_queues.py --only echerha
python3 scripts/fetch_queues.py --offline scripts/fixtures --dry-run   # зі збережених відповідей
python3 -m unittest scripts/test_fetch_queues.py   # офлайн-тести парсерів, мапінгу, тренду, ETL-метрик і алертів
```

Демо-дані для перевірки інтерфейсу без мережі, як і раніше: `python3 scripts/build_demo_data.py --now <UTC>` (`"demo": true`; лише для розробки, у проді їх перезапише колектор). Лише `corridors.json` без чіпання live-даних: `python3 scripts/build_demo_data.py --corridors-only`.

#### Діагностика парсера

- Останній рядок кожного запуску — один машиночитний підсумок для логу GitHub Actions (stdout; з `--dry-run` — у stderr, щоб stdout лишався чистим JSON):
  `SUMMARY: result=written ok=3 degraded=0 error=0 disabled=1 items=93 fresh=92 duration_ms=13121 [problems=echerha:error,…]`.
  `result`: `written` / `dry-run` / `invalid` (файл не пройшов `validate_live`, нічого не записано, попередній лишився).
- Збій одного джерела не чіпає інші: кожен колектор запускається окремо, решта зберігає дані й свіжий `last_success_at`; у джерела з помилкою `last_success_at` лишається з попереднього успішного запуску.
- Неоднозначні значення (`0` при авто в черзі, `-`, `—`, `brak danych`, порожні й сірі клітинки, понад `MAX_WAIT_MIN` = 30 діб) не стають «0 хв»: або `wait_kind: unknown`, або значення відкидається. Покрито тестами.
- `scripts/fixtures/echerha_v5_sample.json` — знеособлена відповідь єЧерги v5 (вантажні / автобуси / легкові); в офлайн-режимі використовується, якщо немає окремих `echerha_workload_{1,2,3}.json`.
- **Контракт форматів.** `tests/fixtures/live_status_contract.json` — рівно те, що пише колектор для фікстур (перевіряє `ContractTest` у Python); той самий файл Vitest (`tests/unit/contract.test.ts`) проганяє через Zod (`liveStatusSchema`) і браузерний `sanitizeLiveData` без жодної втрати записів. `tests/fixtures/live_status_cases.json` — спільні кейси «прийняти / відхилити» для всіх трьох валідаторів. Після свідомої зміни формату: `UPDATE_CONTRACT=1 python3 -m unittest scripts/test_fetch_queues.py` і оновити TS-валідатори.

### GitHub Actions

`.github/workflows/update-queues.yml` запускається кожні 30 хв (`cron: '*/30 * * * *'`, GitHub може затримувати запуск на кілька хвилин) і вручну (Actions → Update border queues → Run workflow). Якщо `live_status.json` або `queue_history.json` змінилися, він комітить їх у `main` з повідомленням `chore: update border queue statuses [skip ci]`.

Секрети (Settings → Secrets and variables → Actions):

| Секрет | Призначення |
| --- | --- |
| `ECHERHA_X_USER_AGENT` | Необовʼязковий. Значення заголовка `X-User-Agent`, яке надсилає сайт echerha.gov.ua: відкрийте echerha.gov.ua/workload/truck/1, DevTools → Network → запит `workload/1` → Request Headers. Без нього дані єЧерги не збираються |
| `TELEGRAM_BOT_TOKEN` | Необовʼязковий. Токен бота від @BotFather для сповіщень про збої (див. «Моніторинг і сповіщення»). Без нього (або без `TELEGRAM_CHAT_ID`) сповіщення просто не надсилаються |
| `TELEGRAM_CHAT_ID` | Необовʼязковий. ID чату / каналу, куди бот пише (особистий чат: напишіть боту, потім `https://api.telegram.org/bot<токен>/getUpdates` → `chat.id`; канал — `@назва_каналу`, бот має бути адміністратором) |

Для приватного репозиторію кожен запуск витрачає хвилини GitHub Actions (≈ 1 440 хв/міс при запуску кожні 30 хв; безкоштовний ліміт — 2 000 хв/міс). Для публічного — безкоштовно.

### Моніторинг і сповіщення (ETL-метрики)

Кожен запуск `scripts/fetch_queues.py` пише в `live_status.json` стан кожного джерела і підсумок запуску:

```jsonc
"sources": [{
  "id": "echerha", "name": "єЧерга",
  "ok": true, "items": 31,                  // старі поля, лишаються для сумісності
  "status": "ok",                           // ok | degraded | error | disabled
  "items_count": 31,                        // скільки валідних записів дало джерело
  "duration_ms": 2850,                      // час роботи адаптера
  "last_success_at": "2026-12-16T21:10:13Z" // останній запуск, у якому джерело дало дані (null — ще ніколи)
  // "error": "…"                           // коротке пояснення для будь-якого статусу, крім ok
}],
"etl": { "duration_ms": 13120, "fresh_items": 62, "min_fresh_items": 15, "status": "ok", "problems": [],
         "alert_signature": null, "last_alert_at": null }
```

| Статус | Коли |
| --- | --- |
| `ok` | джерело дало дані, нічого підозрілого |
| `degraded` | без винятку, але: 0 придатних записів (порожня або аномальна відповідь); частковий збій (частина запитів адаптера впала); кількість записів упала більш ніж удвічі порівняно з попереднім запуском (якщо раніше було ≥ 4); понад половину записів відкинуто як аномальні |
| `error` | адаптер упав: мережа, HTTP ≥ 400, змінена розмітка, помилка в коді |
| `disabled` | джерело свідомо вимкнене: немає відкритого ендпоінту (ДПСУ) або не задано потрібний секрет (`ECHERHA_X_USER_AGENT`). Не є проблемою й не викликає сповіщень |

`etl.status` = `alert`, а `etl.problems` містить зрозумілий текст, якщо хоча б одне активне джерело має `error` / `degraded` або свіжих (молодших за `stale_after_min`) записів менше ніж 15. Фронтенд старі файли без цих полів читає як і раніше (`sanitizeLiveData` виводить `status` з `ok`), `npm run validate` перевіряє узгодженість нових полів зі старими.

**Telegram.** Якщо задані секрети `TELEGRAM_BOT_TOKEN` і `TELEGRAM_CHAT_ID`, сповіщення надсилаються через Bot API (`sendMessage`, лише стандартна бібліотека Python) у трьох випадках:

1. скрипт або інший крок workflow упав (крок `Telegram alert on failure`, `if: failure()` → `scripts/telegram_alert.py --failure`, з посиланням на лог запуску);
2. хоча б одне активне джерело повернуло `error` або `degraded`;
3. свіжих записів менше ніж 15.

При штатній роботі нічого не надсилається. Щоб не спамити кожні 30 хв під час тривалого збою, той самий набір проблем (`etl.alert_signature`, напр. `echerha:error`) повторюється не частіше ніж раз на 6 год (`ALERT_REPEAT_HOURS`); новий чи змінений набір проблем — одразу. Якщо Telegram не прийняв повідомлення, наступний запуск спробує знову. Без секретів крок пропускається без помилки. Токен нікуди не логується й не пишеться у файли: у лозі лише «Telegram alert sent / failed: HTTP 401».

Перевірити вручну: `TELEGRAM_BOT_TOKEN=… TELEGRAM_CHAT_ID=… python3 scripts/telegram_alert.py "тест"`. `--dry-run`, `--offline` і `--no-alert` нічого не надсилають, лише друкують текст алерту в лог.

### Підстраховка розкладу (зовнішній cron → `workflow_dispatch`)

`cron: '*/30 * * * *'` у GitHub Actions — це «best effort»: у години пік запуск відкладається на 5–30 хв, іноді пропускається; новий або змінений розклад може почати спрацьовувати не одразу; у публічному репозиторії розклад вимикається після 60 днів без активності. Через 120 хв без оновлення сайт показує всі КПП сірими, тож пропущені запуски видно одразу. Підстраховка — безкоштовний зовнішній тригер, який викликає той самий workflow через API:

1. GitHub → Settings → Developer settings → **Fine-grained personal access token**: доступ лише до репозиторію `kordon_live`, Permissions → Repository → **Actions: Read and write** (більше нічого). Задайте термін дії й нагадування про продовження.
2. [cron-job.org](https://cron-job.org) (безкоштовно) → Create cronjob:
   - URL: `https://api.github.com/repos/oleksii-kramarenko/kordon_live/actions/workflows/update-queues.yml/dispatches`
   - Schedule: напр. щогодини о `:15` і `:45` (між запусками GitHub) або лише раз на годину як резерв;
   - Advanced → Request method **POST**, Headers: `Accept: application/vnd.github+json`, `Authorization: Bearer <токен>`, `X-GitHub-Api-Version: 2022-11-28`, `Content-Type: application/json`; Request body: `{"ref":"main"}`.
   - Успішна відповідь — **HTTP 204** без тіла. Увімкніть у cron-job.org сповіщення про невдалі виклики.
3. Перевірка з терміналу:
   ```bash
   curl -X POST -H "Accept: application/vnd.github+json" -H "Authorization: Bearer $GH_TOKEN" \
     https://api.github.com/repos/oleksii-kramarenko/kordon_live/actions/workflows/update-queues.yml/dispatches \
     -d '{"ref":"main"}'
   ```

Подвійні запуски безпечні: `concurrency: update-queues` не дає двом запускам працювати одночасно (зайвий чекає в черзі), а коміт робиться лише за змін у даних. Для приватного репозиторію кожен додатковий запуск витрачає хвилини Actions (див. вище), тому резерв раз на годину — розумний компроміс.

## Точні пости обох сторін і Duty Free (OpenStreetMap)

У `checkpoints.json` у КПП можуть бути необовʼязкові `side_a` (UA) і `side_b` (сусідня країна): `{name, local_name?, lat, lon, osm_id?, coord_precision: exact_osm | terminal_center | unverified, side_verified, source: osm_odbl | verified}` і `side_pair_distance_m`. `npm run validate` відкидає пари ближче 15 м чи далі 8 км одна від одної, а також сторону далі 10 км від КПП. Координати другого боку **не вигадуються й не зміщуються штучно**: поки реальної точки з OSM немає, на карті один фактичний пін із двосторонньою назвою.

`public/data/osm_amenities.json` — зони Duty Free (точки, `Polygon` / `MultiPolygon`) з OSM, `source: "osm_odbl"`, `verified: false`. Порожній список означає «даних ще немає»; блок «Зони Duty Free поруч» тоді не показується.

### Як заповнити (одна дія)

Пісочниця розробки не має доступу до Overpass, тож дані збирає GitHub Actions: **Actions → Discover OSM border posts → Run workflow** (`.github/workflows/discover-osm.yml`, лише ручний запуск, без cron).

- `mode: ua` — пости й Duty Free для 43 КПП: `python3 scripts/discover_osm_data.py --fetch-ua --apply-ua`, далі `npm run validate`, коміт `src/data/checkpoints.json`, `public/data/osm_amenities.json`, `data/drafts/osm_match_review.json`.
- `mode: global` — чернетка міжнародних переходів у `data/global/osm_crossings_draft.json` (не змішується з продакшн-даними й українським ТОП-3).
- `only` — кома-список slug для повторної перевірки; `refresh` — ігнорувати кеш відповідей.

Скрипт запитує Overpass по одному КПП на запит, по черзі через чотири публічні дзеркала (`maps.mail.ru`, `overpass.private.coffee`, `overpass.kumi.systems`, `overpass-api.de`; `OVERPASS_URL` перекриває); на кожен КПП — одна просторова вибірка `nwr(around:…)`, а всі фільтри тегів (і регулярний вираз «duty free») — лише по ній, бо регекс по глобальному індексу назв клав усі сервери, з тайм-аутом 75 с на запит і бюджетом часу на весь запуск (`OSM_TIME_BUDGET_S`, у workflow 35 хв): після нього решта пачок пропускається, а знайдене зберігається й комітиться. При 429/502/504 чи HTML замість JSON — експоненційний backoff; кожна пачка кешується (`data/drafts/osm_cache/`, не комітиться; кеш Actions зберігається навіть після збою). Країну сторони визначає (від найсильнішого): область OSM (`is_in`), теги країни, літери й слова назви (українські і/ї/є/ґ, польські ł/ż, словацькі ľ/ť, угорські ő/ű, румунські ș/ț; «przejście graniczne», «határátkelő», «vama», «пункт пропуску»), назва населеного пункту однієї зі сторін (з урахуванням транслітерації, «Krakovets» ≈ «Краківець»); суперечливі ознаки → «невідомо». Залізничні й пішохідні пости відкидаються; з кількох груп постів однієї сторони береться найближча до КПП, лише якщо наступна щонайменше вдвічі далі. Пару сторін ставить лише однозначну (обидві країни відомі, 15 м – 6 км, середина пари ≤ 3 км від КПП); Duty Free прив'язується до найближчого КПП або його поста в радіусі 2,5 км, а сторона без прямих ознак береться від поста ближче 400 м з підписом `side_evidence: "nearest post (…)"`; усе сумнівне йде в `data/drafts/osm_match_review.json` на ручний розгляд. `--apply-ua` робить резервну копію й ніколи не перезаписує сторони з `source: "verified"`. Перевірена вручну пара: змініть `source` на `verified` і `side_verified` на `true`.

Коміт робиться з `[skip ci]`, тож Vercel його не перезбирає: Duty Free зʼявляється одразу (браузер читає GitHub Raw), а точні пости (`side_a`/`side_b`, статичні сторінки) — з наступним звичайним деплоєм.

Офлайн і тести: `python3 scripts/discover_osm_data.py --offline scripts/fixtures/osm/overpass_ua_sample.json` (фікстури синтетичні, позначені `_comment`), `python3 -m unittest scripts/test_osm_discovery.py`.

**Запасний варіант без Overpass.** Завантажте витяг країни з Geofabrik (`https://download.geofabrik.de/europe/ukraine-latest.osm.pbf` і сусідні), відфільтруйте `osmium tags-filter ukraine-latest.osm.pbf nwr/barrier=border_control nwr/shop=duty_free -o border.osm.pbf`, конвертуйте `osmium export border.osm.pbf -f geojson`, а потім вручну перенесіть точки в Overpass-подібний JSON для `--offline`. Дані OSM — © учасники OpenStreetMap, ODbL 1.0; атрибуція показується в картці й на карті.

### Карта в три рівні

`src/scripts/map-layers.ts` (головна й превʼю на сторінках КПП/коридорів): до zoom 8,5 — кластери й кольорові маркери з білим контуром і тінню; 8,5–11 — «пігулки» зі статус-крапкою, двосторонньою назвою й коротким очікуванням (`· DF`, якщо поруч є Duty Free); від 11:

- **обидві сторони відомі** (`side_a`/`side_b`) — до zoom 13,5 пігулка `UA: … ↔ HU: …` (пости зазвичай 200–1500 м один від одного й інакше злипаються), від 13,5 — два піни-бейджі з кодом країни (`UA` темно-синій, `HU` / `PL` … акцентний #0369A1), кільце навколо — колір статусу черги переходу (на превʼю без live-даних — нейтральний темно-синій, не сірий), підпис `UA · Косино` / `HU · Barabás` з дальнього від другого поста боку піна (підписи не перетинаються й не лягають на бейджі), лінія між постами (білий підклад + пунктир), попап із координатами й маршрутом на бік;
- **одна реальна точка** — двоколірний бейдж `UA | HU` точно в цій точці, над ним пігулка `UA: Косино ↔ HU: Barabás` + черга; клік відкриває картку. Координати другого боку не вигадуються й не зсуваються.

Підписи мають `text-optional` і змінну позицію, тож за браку місця зникає підпис, а не пін. Перемикач «Duty Free на карті»: значок DF від zoom 9,5 (не витісняє пігулки КПП), полігони від 11,5, назва зони від 12,5; попап — назва, бік (з позначкою «за найближчим постом», якщо бік визначено так), відстань до КПП, години, маршрут і примітка «Дані OpenStreetMap — уточнюйте на місці». У картці КПП (Drawer і `/[corridor]/[slug]`) зони відсортовані за відстанню, кожна з кнопкою «Маршрут ↗».

## Глобальні дані (схема v2) і регіони

- **Схема v2** — `src/lib/schema-v2.ts` (Zod), опис — `docs/UNIVERSAL_BORDER_SCHEMA.md`, аудит джерел — `docs/GLOBAL_DATA_SOURCES_AUDIT.md`. Не замінює `schemas.ts`; міжнародні переходи живуть лише в `data/global/` і не потрапляють у `checkpoints.json`, `live_status.json` чи ТОП-3.
- **Реєстр джерел** — `data/global/sources_registry.json` (підкатегорії, ліцензія, стан адаптера).
- **Адаптери** (`scripts/adapters_global/`, лише ручний запуск, без розкладу): `cbp_bwt.py` (США, CBP XML/JSON), `cbsa_bwt.py` (Канада, CSV), `ro_extended.py` (Румунія → MD/BG/RS/HU). Приклад: `python3 scripts/adapters_global/cbp_bwt.py --offline scripts/fixtures/global/cbp_bwt_sample.xml`.
- **Контракт Python ↔ Vitest**: `python3 scripts/validate_global_v2.py --contract` (після свідомої зміни — `--write-contract`), тести — `python3 -m unittest scripts/test_global_adapters.py` і `tests/unit/schema-v2.test.ts`.
- **Каталог міжнародних переходів** — чернетки `data/global/drafts/<PAIR>.json` (RO-MD, RO-BG, HU-RS, HR-BA, HR-RS, BG-TR, US-MX, US-CA): назви обох сторін, тип (`road` / `bridge` / `tunnel` / `ferry`, `type_verified: false`), які джерела черг можуть їх покрити (`queue_source_ids`, `source_match` — назва в стрічці CBP / CBSA / RO). **Координат у чернетках немає.** `python3 scripts/build_global_catalog.py` валідує чернетки й пише `data/global/crossings_catalog.json` (v2-переходи + блок `catalog` + статистика за регіонами, країнами, парами, типами, перевіркою й відкритими джерелами черг, `observations: []`). Координати додаються лише з реальних джерел: пари постів OSM (`data/global/osm_crossings_draft.json`, workflow «Discover OSM border posts» → `mode: global`; береться лише єдина пара, де назви обох постів збігаються з чернеткою, або один пост названо як у чернетці, а другий безіменний чи з назвою того ж переходу; сербська й болгарська кирилиця транслітеруються) або `--adapter-doc` з живого запуску адаптера (не з синтетичних фікстур — скрипт їх відкидає). `--check` (у CI) падає, якщо каталог застарів. Тести — `scripts/test_global_catalog.py`, `tests/unit/global-catalog.test.ts`.
- **Регіон сайту** — `src/data/regions.json` (`active: "ua"`): підписи напрямків, країна для JSON-LD, межі карти, перелік країн «Куди». Регіони `eu_external` і `na` підготовлені з `enabled: false` (`status: planned`, `pairs`, `countries`, `queue_source_ids`, `launch_criteria_ua`, `short_ua`): «Звідки» пропонує їх окремою групою «Чернетки — без живих черг» (`region:<id>`): замість кнопок кордонів України показується попередній перегляд пар і переходів з каталогу (`src/scripts/region-preview.ts`, дані — пререндерений `/data/global-preview.json` з `src/lib/global-preview.ts`) з позначками «Чернетка · попередній перегляд» і «Немає живих даних», без часу очікування й кольорів статусу; карта, список і ТОП-3 лишаються українськими, вибір чернетки не запам'ятовується. Критерії вмикання — `docs/GLOBAL_DATA_SOURCES_AUDIT.md` § 8 (`python3 scripts/build_global_catalog.py --report`). Активним може бути лише `enabled: true` (`regionsSchema`; `activeRegion()` ніколи не повертає запланований). Щоб увімкнути регіон: перевірені координати й джерела черг → повні поля `Region` + `enabled: true`. `regionForCountry()` / `detectRegion()` (`src/lib/geoCountry.ts`) кажуть, чи країна відвідувача в живому чи запланованому регіоні — лише для підказки «скоро», без перенаправлень. `npm run validate` перевіряє, що пари запланованих регіонів є в каталозі.
- **«Звідки → Куди»** на головній: `src/scripts/route-switcher.ts` + `src/lib/geoCountry.ts` (вибір користувача з localStorage → `PUBLIC_GEO_API`, лише якщо задано під час збірки; на статичному сайті запиту немає → мова й часовий пояс браузера). Без автоперенаправлень, HTML однаковий для всіх. Хук нативного блоку реклами коридору вимкнено (`native_corridor_ads: false`).

## Налаштування Vercel

1. **Імпорт проєкту.** Vercel → Add New → Project → репозиторій `kordon_live`. Налаштування збірки підхоплюються з `vercel.json`: `framework: astro`, `buildCommand: npm run build`, `outputDirectory: dist`, `cleanUrls: true`, `trailingSlash: false`. Версія Node — 22.x (Settings → Build and Deployment → Node.js Version).
2. **Змінні середовища.** Settings → Environment Variables, для Production і Preview. Змінні з префіксом `PUBLIC_` вбудовуються в HTML під час збірки, тому після зміни потрібен новий деплой (Deployments → … → Redeploy).

   | Змінна | Обовʼязкова | Призначення |
   | --- | --- | --- |
   | `PUBLIC_WEB3FORMS_KEY` | для форми заявок | Ключ [Web3Forms](https://web3forms.com) для форм на `/business` і `/advertise`. Отримайте ключ на web3forms.com (вкажіть пошту, на яку мають приходити заявки). Ключ публічний за задумом Web3Forms. Без ключа форма показує повідомлення, що приймання заявок налаштовується. |
   | `PUBLIC_LIVE_STATUS_URL` | ні | Інша адреса `live_status.json` замість GitHub Raw цього репозиторію (наприклад, для форку або приватного репозиторію з публічним дзеркалом даних). |

   Секрет `ECHERHA_X_USER_AGENT` задається **не у Vercel**, а в GitHub (Settings → Secrets and variables → Actions): його використовує лише `scripts/fetch_queues.py`.
3. **Web Analytics.** Project → Analytics → Enable. Компонент `<Analytics />` з `@vercel/analytics/astro` у `BaseLayout` додає невеликий відкладений скрипт `/_vercel/insights/script.js`, який не блокує рендер і не ставить cookies. Поза Vercel (локально, `astro preview`) він нічого не надсилає. Змінних середовища аналітика не потребує.
4. **Домен.** Settings → Domains → додайте домен. Origin сайту задається в одному місці: змінна `PUBLIC_SITE_URL` (Vercel → Environment Variables) або `DEFAULT_SITE_URL` у `src/lib/site.ts`. Від нього залежать canonical, `og:url`, `og:image`, JSON-LD, `sitemap.xml` і `robots.txt`. Покроково — «Вихід на власний домен» нижче.
5. **Пропуск збірок для оновлень черг.** `vercel.json` містить `ignoreCommand`: збірка скасовується, якщо останній коміт містить `[skip ci]` (автоматичні оновлення черг з GitHub Actions), і запускається для всіх інших комітів.
6. **Кеш.** `/data/live_status.json` віддається з `Cache-Control: public, max-age=60, s-maxage=300` (`vercel.json` → `headers`).
7. **Заголовки безпеки** (`vercel.json` → `headers`, для всіх маршрутів): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(self)` і `Content-Security-Policy`. CSP дозволяє лише власні скрипти (`'self'`, без `'unsafe-inline'`), OpenFreeMap (тайли, гліфи, спрайти), GitHub Raw, Web3Forms, Vercel Analytics і домени Google AdSense / Analytics; воркери MapLibre — `'self' blob:`. Тому в `astro.config.mjs` стоїть `vite.build.assetsInlineLimit: 0` (Astro не вбудовує скрипти в HTML), а inline-обробники (`onclick="…"`) у розмітці заборонені. Новий сторонній сервіс → спершу додайте його домен у CSP.
8. **Тихий режим до власного домену.** Для хостів `*.vercel.app` додається `X-Robots-Tag: noindex`, тож технічні адреси Vercel (прод і превʼю) не індексуються. Власний домен цей заголовок не отримує.

## Тести

| Що | Команда | Де |
| --- | --- | --- |
| Колектор черг (Python, stdlib) | `python3 -m unittest scripts/test_fetch_queues.py` | парсери всіх джерел, неоднозначні значення, частковий збій, ETL-метрики, алерти, `SUMMARY`, контракт формату |
| Колектор офлайн | `python3 scripts/fetch_queues.py --offline scripts/fixtures --dry-run` | усі активні адаптери на фікстурах, без мережі й без запису файлів |
| Юніт-тести TS | `npm test` | `tests/unit`: статуси, `sanitizeLiveData`, контракт Python ↔ Zod ↔ браузер, `liveStatus` (монотонність, ручне оновлення), SEO, JSON-LD, geo, site, партнери (UTM, `rel`, розклад, «засновник»), консистентність `ECHERHA_CHECKPOINTS` |
| E2E (Playwright) | `npm run build && npm run test:e2e` | `tests/e2e/smoke.spec.ts` на двох вʼюпортах: 1440×900 і 390×844. Без горизонтального скролу, один `h1`, `main`, canonical, підписані елементи, нуль JS-винятків і CSP-помилок, мобільна шапка й bottom sheet фільтрів, Drawer і повернення фокусу, сторінки коридору й КПП, форма `/advertise`, axe (без critical) |

Playwright запускає `astro preview` на `dist/` сам (`playwright.config.ts`). Тайли, GitHub Raw і аналітика в тестах блокуються навмисно: перевіряються офлайн-fallback-и, мережа не потрібна. Перший запуск на новій машині: `npx playwright install chromium`. Скриншоти й звіти (`test-results/`, `playwright-report/`) у `.gitignore`.

CI (`.github/workflows/ci.yml`): на кожен push у `main`, крім комітів `[skip ci]` і змін лише в `public/data/**` / `data/**`, та вручну. Джоба `test`: Python-тести, офлайн dry-run, `npm ci`, `npm test`, `validate`, `check`, `build`; джоба `e2e`: Playwright на зібраному `dist/`.

## Мобільна версія (< 768 px)

- **Шапка:** логотип, «Меню» (коридори PL / SK / HU / RO / MD і довідник) та «+ Бізнес». Ряд швидких посилань коридорів — лише з 768 px. Без перекриттів і горизонтального скролу від 320 px.
- **Головна:** над картою лише рядок 48 px — «Фільтри» з бейджем активного стану («Усі · Легкові · UA → EU») і «ТОП-3». «Фільтри» відкриває bottom sheet (пошук, кордони, транспорт, напрямок, лічильники, легенда, «Оновити дані», «Застосувати»): модальний діалог, фокус усередині, Escape / фон / ✕ закривають, фокус повертається на кнопку. Тап по кордону або «Застосувати» закриває панель і плавно наводить карту. Текст пошуку КПП звужує карту, список, лічильники й ТОП-3 (без перезавантаження); кнопка «×» у полі (44×44 px, десктоп і bottom sheet) очищає його, повертає фокус у поле й скидає фільтр пошуку; бейдж «Фільтри» показує ««запит»». Карта займає ≥ 75 % першого екрана; відступи `fitBounds` на мобільному 72 / 72 / 20 / 20 px, тож західний кордон від Польщі до Молдови по центру.
- **Сірі КПП пояснюються:** якщо всі видимі КПП сірі через старий файл — «Останнє оновлення: ДД.ММ.РРРР о ГГ:ХХ (Київ) — дані застаріли понад N хв»; якщо для обраних «тип + напрямок» на якихось кордонах немає відкритого офіційного джерела (напр., легкові UA → EU на PL / SK) — чесна підказка й кнопки «Показати EU → UA» / «Усі напрямки». «Оновити дані» робить ручний рефреш (новіший файл ніколи не замінюється старішим; 30 с cooldown).
- **Таблиця всіх КПП** на мобільному — картки (назва, країна · транспорт · графік, статус, «На карті»).

## Змінні середовища

Повний перелік — у [`.env.example`](./.env.example). Публічні (`PUBLIC_*`) вбудовуються під час збірки: `PUBLIC_SITE_URL`, `PUBLIC_WEB3FORMS_KEY`, `PUBLIC_LIVE_STATUS_URL`. Секрети лише для GitHub Actions: `ECHERHA_X_USER_AGENT`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (див. «GitHub Actions»). Справжні значення ніколи не комітяться (`.env` у `.gitignore`).

## Вихід на власний домен — чекліст

1. **Рішення про бренд і домен** (див. `docs/ROADMAP.md` → «Рішення власника»). Робоча назва «Kordon Live» і поточний домен у коді поки не змінюються.
2. **Хостинг для комерційного сайту:** Vercel Pro (Hobby — лише некомерційний) або Cloudflare Pages (статичний `dist/`, `npm run build`; заголовки з `vercel.json` перенести у `_headers`).
3. **Видалити дублікат проєкту у Vercel**, щоб репозиторій деплоївся лише в один проєкт.
4. **Домен:** Vercel → Settings → Domains; задати `PUBLIC_SITE_URL=https://<домен>` (Production) або змінити `DEFAULT_SITE_URL` у `src/lib/site.ts`; Redeploy. Перевірити `https://<домен>/robots.txt`, `/sitemap.xml`, canonical на сторінці КПП. `X-Robots-Tag: noindex` лишається тільки для `*.vercel.app`.
5. **Google Search Console:** підтвердити домен (DNS TXT), надіслати `https://<домен>/sitemap.xml`, перевірити індексацію головної, одного коридору й одного КПП.
6. **Web3Forms:** ключ на web3forms.com → `PUBLIC_WEB3FORMS_KEY` у Vercel → Redeploy; надіслати тестову заявку з `/business` і `/advertise`.
7. **Партнерки:** реальні CPA-посилання в `src/data/partners.json` (`is_affiliate: true`, `subid_param`), `npm run validate`.
8. **AdSense + CMP:** спершу сертифікована CMP (згода за IAB TCF для ЄС), лише потім `enabled: true` у `src/data/ads.json` і рядок у `public/ads.txt`; домени CMP — у CSP `vercel.json`.
9. **Перевірка після запуску:** Vercel Analytics увімкнено; на смартфоні — головна, коридор, КПП; Actions → «Update border queues» відпрацьовує щопівгодини (або зовнішній cron, «Підстраховка розкладу»).
