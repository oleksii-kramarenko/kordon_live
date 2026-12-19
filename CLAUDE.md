# Kordon Live — правила проєкту (Етап 0–1)

Kordon Live — карта та довідник 43 діючих автомобільних пунктів пропуску (КПП) України на кордонах з Польщею, Словаччиною, Угорщиною, Румунією та Молдовою, з окремими SEO-сторінками для кожного КПП і коридору. Джерело вимог: `Kordon_Live_Blueprint_2.0.docx` (Етап 0 і Етап 1). Мова інтерфейсу — українська.

## Стек (не змінювати без окремого рішення)

- **Astro** у режимі `output: 'static'` (SSG). Кожна сторінка — готовий HTML на етапі збірки.
- **TypeScript** (`astro/tsconfigs/strict`). Перевірка: `npm run check`.
- **Tailwind CSS v4** через `@tailwindcss/vite`. Дизайн-токени задані в `src/styles/global.css` (`@theme`), окремого `tailwind.config` немає.
- **MapLibre GL JS** + безкоштовні векторні тайли **OpenFreeMap** (`https://tiles.openfreemap.org/styles/liberty` або `positron`). Без API-ключів.
- Шрифт **Inter** самохоститься через `@fontsource-variable/inter` (без Google Fonts).

## Деплой

- **Vercel**, автодеплой з GitHub. Статична збірка у `dist/`, налаштування в `vercel.json`:
  `framework: astro`, `buildCommand: npm run build`, `outputDirectory: dist`, `cleanUrls: true`, `trailingSlash: false`.
- `/data/live_status.json` віддається з `Cache-Control: public, max-age=60, s-maxage=300`.
- Заголовки безпеки й CSP задані у `vercel.json` для всіх маршрутів; `*.vercel.app` отримує `X-Robots-Tag: noindex`. CSP без `'unsafe-inline'` для скриптів: не вбудовувати скрипти й inline-обробники (`onclick=` тощо), `vite.build.assetsInlineLimit: 0` в `astro.config.mjs` не змінювати. Новий сторонній домен — спершу в CSP.
- В `astro.config.mjs` `trailingSlash: 'never'` і `build.format: 'file'`, щоб URL збігалися з `cleanUrls`/`trailingSlash` у Vercel. Не змінювати одне без іншого.

## Заборонено на Етапі 1

- Бази даних (PostgreSQL/Supabase/KV тощо), Docker, серверні/edge-функції, SSR-адаптери, API-роути Astro.
- Платні API та сервіси з ключами (Google Maps, Mapbox, TomTom, HERE).
- Авторизація, кабінети, оплати. Форма заявки рекламодавця — лише зовнішній безкоштовний конструктор (Tally.so / Web3Forms).

## Дані

| Файл | Що містить |
| --- | --- |
| `src/data/checkpoints.json` | 43 КПП: `id`, `slug`, `corridor_slug`, `name_ua`, `name_neighbor`, `country_to`, `lat`, `lon`, `vehicles`, `working_hours`, `description_ua`, `faq` та службові поля |
| `src/data/corridors.json` | 5 коридорів: `ua-pl`, `ua-sk`, `ua-hu`, `ua-ro`, `ua-md` |
| `src/data/partners.json` | Партнерські CPA-кнопки (`global_cpa`: Зелена картка, віньєтки) і картки рекламодавців (`checkpoint_ads`) з прив'язкою до КПП/коридору. Формат — README → «Партнери й реклама» |
| `src/data/ads.json` | Слоти Google AdSense (`enabled: false` — нічого не рендериться). Разом із `public/ads.txt`, див. README → «Google AdSense» |
| `public/data/live_status.json` | Статуси черг, що підвантажуються в браузері (`src/lib/liveStatus.ts`: GitHub Raw → fallback на локальний файл). Реальні дані (`"demo": false`) кожні 30 хв пише `scripts/fetch_queues.py` у GitHub Actions; `sources[]` (status / items_count / duration_ms / last_success_at) і `etl` — ETL-метрики, за проблем — Telegram-алерт (`scripts/telegram_alert.py`, README → «Моніторинг і сповіщення») |
| `data/queue_history.json` | Історія замірів за 24 год для тренду за 3 год |
| `data/global/drafts/*.json`, `data/global/crossings_catalog.json` | Чернетки міжнародних переходів (без координат і черг) і зведений каталог v2 (`python3 scripts/build_global_catalog.py`, `--check` у CI). Не змішувати з 43 UA-КПП і ТОП-3 |
| `src/data/regions.json` | Регіони: `ua` (живий) і `eu_external`, `na` з `enabled: false` — лише попередній перегляд каталогу в «Звідки» (`/data/global-preview.json`, «Чернетка», без черг і без змішування з ТОП-3); критерії вмикання — `docs/GLOBAL_DATA_SOURCES_AUDIT.md` § 8, `python3 scripts/build_global_catalog.py --report` |

- Схеми даних — `src/lib/schemas.ts` (Zod). Їх використовують і content collections (`src/content.config.ts`), і `scripts/validate-data.ts`.
- `npm run build` спершу запускає `npm run validate`: рівно 43 КПП (PL 9, SK 2, HU 6, RO 5, MD 21), без дублів `id`/`slug`/координат, коридори та live-статуси узгоджені з КПП. Збірка падає, якщо перевірка не пройшла.
- `checkpoints.json` — поточний реєстр (стан на 10.06.2026); вихідний xlsx у репозиторії не зберігається і не комітиться (`*.xlsx` у `.gitignore`). Файл генерується скриптом `python3 scripts/build_checkpoints.py` зі словника `ENRICHMENT` у скрипті: без аргументів назви, координати й дата реєстру беруться з поточного JSON, з аргументом — з переданого xlsx. Правки опису, транспорту, графіку чи приміток (`truck_note` → `notes_ua`) вносити у скрипт і перегенерувати, а не редагувати JSON вручну.
- `python3 scripts/sync_checkpoints_from_xlsx.py <xlsx> [--check]` (шлях обовʼязковий) оновлює наявний `checkpoints.json` з нового реєстру на місці: координати, назви, дату реєстру, а також графік / транспорт / примітку (`notes_ua`), якщо в аркуші є такі колонки. `id`, `slug`, описи й FAQ не змінює. `--check` лише показує розбіжності.
- `corridors.json` і демо `live_status.json`: `python3 scripts/build_demo_data.py --now <UTC>`.
- Демо-дані «ковзні»: якщо `demo: true`, браузер (`src/lib/live.ts` → `rebaseDemo`) зсуває всі `updated_at` на час, що минув від `generated_at`, тож демо не сіріє з часом (навмисно застарілі демо-КПП лишаються сірими). Реальні дані (`demo: false`) не зсуваються.
- Зовнішні тексти (live_status.json, partners.json) вставляються в HTML лише через `esc()` (`src/lib/html.ts`) або `textContent`; `live_status.json` у браузері проходить `sanitizeLiveData`. Зовнішні посилання — `rel="noopener noreferrer"`, партнерські — `PARTNER_REL` (`nofollow sponsored noopener noreferrer`).
- `slug` — стабільна частина URL. Після публікації не змінювати (або додавати редирект у `vercel.json`).
- Поля `source.vehicles_verified` / `source.hours_verified` = `false`, доки категорії транспорту та графік не звірені з ДПСУ / Мінвідновлення.

## URL-структура

- `/` — головна: карта MapLibre + фільтри (країна, тип транспорту) + таблиця всіх КПП.
- `/{corridor_slug}` — хаб коридору, напр. `/ua-pl`.
- `/{corridor_slug}/{slug}` — сторінка КПП, напр. `/ua-pl/krakivets-korczowa`.
- `/business` — посадкова для рекламодавців (кнопка «+ Бізнес»), `/advertise` — тариф «Партнер-засновник КПП».
- `/privacy`, `/terms` — тексти політики та умов. `/sitemap.xml` — статичний ендпоінт `src/pages/sitemap.xml.ts` (пререндериться у файл під час збірки), `/robots.txt` (`src/pages/robots.txt.ts`, теж пререндериться) посилається на нього. Домен і бренд — лише в `src/lib/site.ts` (`PUBLIC_SITE_URL` перекриває).
- Сторінки генеруються з `getStaticPaths()` за content collections. На кожній: унікальні Title (≤60 символів), Description (140–155), H1, хлібні крихти, JSON-LD (`BreadcrumbList`, `Place`, `FAQPage`), блок сусідніх КПП. FAQ КПП і коридорів доповнюється з даних (`src/lib/faq.ts`); видимий FAQ і `FAQPage` — один масив. Duty Free з OSM (`verified: false`) не згадувати в title/description і не подавати як підтверджений факт.

## Візуальний стиль: Daylight High-Contrast UI

| Токен (Tailwind) | HEX | Призначення |
| --- | --- | --- |
| `bg-page` | `#F8FAFC` | фон сторінок |
| `bg-surface` | `#FFFFFF` | поверхні карток |
| `border-line` | `#E2E8F0` | рамки, роздільники |
| `text-ink` | `#0F172A` | основний текст |
| `text-ink-muted` | `#475569` | другорядний текст |
| `bg-brand` / `text-brand` | `#0F2942` | брендовий темно-синій (шапка, заголовки) |
| `text-accent` / `bg-accent` | `#0369A1` (sky-700) | функціональний акцент (посилання, кнопки дій, фокус) |

Статуси черг (колір маркера/іконки + бейдж):

| Статус | Маркер | Бейдж |
| --- | --- | --- |
| Зелений — мала черга | `#16A34A` (`status-green`) | `bg-emerald-100 text-emerald-800` |
| Жовтий — помірна | `#D97706` (`status-yellow`) | `bg-amber-100 text-amber-800` |
| Червоний — велика | `#DC2626` (`status-red`) | `bg-red-100 text-red-800` |
| Сірий — немає свіжих даних | `#64748B` (`status-gray`) | `bg-slate-100 text-slate-600` |

- Пороги за `official_wait_min`: < 60 хв — зелений, 60–180 хв — жовтий, > 180 хв — червоний.
- Сірий, якщо `updated_at` старіший за поріг свіжості джерела (`items[].stale_after_min`: 210 хв для granica.gov.pl, 120 хв для решти), значення відсутнє або неоднозначне (`wait_kind: unknown`; README → «Семантика очікування»). «0 год» з granica.gov.pl показувати як «< 1 год», ніколи як «0 хв». Текст: «Дані не оновлювалися з [час]. Перевірте офіційне джерело». Ніколи не показувати застарілий чи непідтверджений «зелений».
- Напрямки UA → EU (`exit`) і EU → UA (`entry`) не змішувати: колір, легенда, ТОП-3 і альтернативи рахуються для обраної комбінації «тип транспорту + напрямок» (`src/lib/queue.ts`).
- Колір ніколи не єдиний носій інформації: поруч завжди текст статусу та число.
- Шрифт Inter; усі числа (кількість авто, хвилини, час) — з `tabular-nums` (утиліта `num`).
- Мінімальний розмір будь-якого клікабельного елемента — **44×44 px** (утиліта `tap`).
- Mobile-first: понад 80% користувачів — зі смартфона в дорозі.

## Картка КПП — 4 чітко розділені блоки

Кожен блок — окрема картка (`bg-surface border border-line rounded-xl`) з власним заголовком. Дані різних блоків не змішувати в одну цифру.

1. **Паспорт переходу** — назви обох сторін (`name_ua` (UA) — `name_neighbor` (країна)), координати й кнопки «Відкрити в Google Maps / Waze», дозволений транспорт (легкові, автобуси, вантажівки до/понад 7,5 т, пішоходи), режим роботи, опис `description_ua`.
2. **Офіційна черга** — `official_vehicles_cnt` і `official_wait_min` окремо для кожного типу транспорту; обовʼязково **назва джерела** (`source_name`) і **час оновлення** («Оновлено 14 хв тому»).
3. **Тренд зміни черги** — ▲ зростає / ▬ стабільна / ▼ зменшується за 2–3 год (`trend`, `trend_delta_3h`). Це розрахунковий індикатор, не прогноз часу.
4. **Корисні сервіси та реклама поруч** — посилання на єЧергу, гарячі лінії, чати водіїв, сервіси поруч і кнопка «Розмістити свій бізнес / рекламу тут». Партнерські/рекламні посилання позначати явно.

## Продуктивність

- MapLibre (≈ 200 КБ+) не вантажити на сторінках КПП і коридорів, доки карта не потрапила у видиму зону (IntersectionObserver) або користувач не натиснув «Показати на карті». На головній — динамічний `import()` після першого рендеру: при першій взаємодії з картою або в `requestIdleCallback` (fallback 1200 мс), CSS карти — через `?url`, не блокуючим `<link>` (`scheduleMapLoad` у `src/scripts/home-map.ts`).
- Відкриті сторінки самі оновлюють `live_status.json` кожні 5 хв і підписи «… хв тому» щохвилини (`subscribeLiveStatus` / `startAgoTicker` у `src/lib/liveStatus.ts`); старіший за `generated_at` файл ніколи не замінює новіший.
- Цілі: LCP < 2,0 с, CLS < 0,05, HTML+CSS сторінки КПП ≤ 60–80 КБ.
- `live_status.json` завантажується в браузері `fetch()` після рендеру; статичний HTML має коректно виглядати й без нього.

## Команди

```bash
npm install
npm run dev        # локальний сервер
npm run validate   # перевірка даних
npm run check      # перевірка типів Astro/TS
npm test           # юніт-тести TS (Vitest, tests/unit)
python3 -m unittest scripts/test_fetch_queues.py   # тести колектора черг
npm run build      # validate + astro build → dist/
npm run test:e2e   # Playwright E2E (desktop + mobile) на dist/
```
