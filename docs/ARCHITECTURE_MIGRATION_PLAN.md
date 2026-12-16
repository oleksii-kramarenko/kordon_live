# План міграції: live_status.json на Object Storage + CDN, історія черг у PostgreSQL/PostGIS

_Стан на 17.12.2026. Це **план**, а не зміна архітектури: код сайту і колектора лишається як є. Бази даних і серверні функції на Етапі 1 заборонені (CLAUDE.md), тож кроки з БД належать до Етапу 3 і потребують окремого рішення власника._

## 1. Поточний стан

```
GitHub Actions (cron */30)                         Браузер
  scripts/fetch_queues.py                            src/lib/liveStatus.ts
   ├─ public/data/live_status.json ── git push ──►    1) raw.githubusercontent.com/…/main/public/data/live_status.json?v=<5 хв>
   └─ data/queue_history.json (24 год)                2) fallback: /data/live_status.json з останнього деплою Vercel
                                                      3) кожні 5 хв повторно, лише новіший generated_at
```

Проблеми (технічний аудит 16.12.2026, ризики № 2 і № 6):

- **GitHub Raw як продакшн-CDN**: без SLA, невідомі ліміти для анонімних запитів, репозиторій мусить бути публічним.
- **Історія в git**: 24 год у `queue_history.json` + неявна історія комітів; не для запитів, теплових карт чи B2B.
- Кожен запуск — коміт у `main` (шум в історії, конфлікти при паралельних пушах).

## 2. Цільова схема

```
GitHub Actions (або інший планувальник)
  scripts/fetch_queues.py
   ├─ live_status.json ──► Object Storage (бакет kordon-live-data, приватний запис)
   │                          └─ CDN на власному домені: https://data.<домен>/v1/live_status.json
   │                               Cache-Control: public, max-age=60, s-maxage=60, stale-while-revalidate=300
   └─ snapshots ─────────► PostgreSQL + PostGIS (queue_snapshots, checkpoints)   ← Етап 3
                              └─ нічний pg_dump → Object Storage (резервні копії)
Браузер: src/lib/liveStatus.ts — ТОЙ САМИЙ інтерфейс, змінюється лише URL (PUBLIC_LIVE_STATUS_URL)
```

Варіанти сховища (безкоштовний або дешевий рівень, без ключів у браузері): Cloudflare R2 + власний домен (без плати за вихідний трафік), AWS S3 + CloudFront, Backblaze B2 + Cloudflare. Blueprint уже передбачав R2 для резервних копій, тому R2 — природний кандидат. Остаточний вибір — за власником (вартість, договір, юрисдикція).

## 3. Незмінний контракт фронтенду

Міграція **не змінює** `src/lib/liveStatus.ts` по суті. Контракт, на який спираються сторінки:

| Елемент | Значення | Що гарантує нове сховище |
| --- | --- | --- |
| `LIVE_STATUS_RAW_URL` | береться з `PUBLIC_LIVE_STATUS_URL`, інакше GitHub Raw | нове значення змінної на Vercel — єдина зміна для фронтенду |
| Формат файлу | `liveStatusSchema` (`src/lib/schemas.ts`), включно з `direction`, `wait_kind`, `stale_after_min`, `sources[]`, `etl` | той самий JSON байт у байт; колектор пише його так само (`validate_live` → атомарний запис) |
| `?v=<cacheBucket>` | змінюється раз на 5 хв | CDN має враховувати query-рядок у ключі кешу або ігнорувати його з `max-age ≤ 60` |
| Тайм-аут 4 с → fallback `/data/live_status.json` | копія з деплою | лишається як аварійний шлях |
| `subscribeLiveStatus` / `isNewer` | монотонність за `generated_at` | у сховищі файл перезаписується атомарно; CDN може віддати старішу копію — фронтенд її відкине |
| CORS | GitHub Raw віддає `Access-Control-Allow-Origin: *` | бакет/CDN: `Access-Control-Allow-Origin: https://<домен>` (і preview-домени), метод `GET` |
| CSP | `connect-src` містить `raw.githubusercontent.com` | додати `https://data.<домен>` у `vercel.json` **до** перемикання URL |

## 4. Кроки міграції live_status.json (Етап 2, без БД)

1. **Підготовка.** Створити бакет і CDN на власному домені (після рішення щодо бренду/домену — аудит, ризик № 1). Ключі запису — лише в секретах GitHub Actions (`DATA_BUCKET_*`), ніколи у фронтенді.
2. **Подвійний запис.** У workflow після `fetch_queues.py` і валідації — завантаження `public/data/live_status.json` у бакет (`Content-Type: application/json`, `Cache-Control` як вище). Git-коміт поки лишається. Помилка завантаження → Telegram-алерт (наявний `telegram_alert.py`).
3. **CSP + CORS.** Додати домен даних у `connect-src` (`vercel.json`), налаштувати CORS бакета. Задеплоїти.
4. **Перемикання.** `PUBLIC_LIVE_STATUS_URL=https://data.<домен>/v1/live_status.json` у Vercel → новий деплой. Перевірити: живі дані на `/`, `/ua-pl`, сторінці КПП; Network показує новий домен; fallback працює при блокуванні домену.
5. **Спостереження 1–2 тижні.** Метрики: частка запитів, що пішли у fallback (можна додати подію аналітики), вік `generated_at` на клієнті.
6. **Прибирання.** Припинити коміти `live_status.json` у `main` (лише в бакет), залишивши копію в деплої для fallback (оновлюється з кожним звичайним деплоєм). Після цього репозиторій може стати приватним.

Відкат на будь-якому кроці: повернути `PUBLIC_LIVE_STATUS_URL` до порожнього значення (GitHub Raw) і перезадеплоїти.

## 5. Історія черг у PostgreSQL + PostGIS (Етап 3)

### Схема (чернетка)

```sql
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE checkpoints (
  id            text PRIMARY KEY,                 -- 'ua-pl-05'
  slug          text UNIQUE NOT NULL,
  corridor_slug text NOT NULL,
  country_to    char(2) NOT NULL,
  name_ua       text NOT NULL,
  geom          geography(Point, 4326) NOT NULL    -- з lat/lon checkpoints.json
);

CREATE TABLE queue_snapshots (
  checkpoint_id   text        NOT NULL REFERENCES checkpoints(id),
  vehicle_type    text        NOT NULL CHECK (vehicle_type IN ('car','truck','bus')),
  direction       text        NOT NULL CHECK (direction IN ('exit','entry')),
  source_id       text        NOT NULL,           -- echerha | granica | ro | hu
  measured_at     timestamptz NOT NULL,           -- updated_at джерела (для RO/HU — час збору)
  collected_at    timestamptz NOT NULL,           -- generated_at запуску
  vehicles_cnt    integer     CHECK (vehicles_cnt BETWEEN 0 AND 50000),
  wait_min        integer     CHECK (wait_min BETWEEN 0 AND 43200),
  wait_kind       text        NOT NULL,           -- confirmed_zero | under_one_hour | measured | unknown | no_data
  lanes           jsonb,
  PRIMARY KEY (checkpoint_id, vehicle_type, direction, source_id, measured_at)
);
CREATE INDEX ON queue_snapshots (measured_at DESC);
-- Партиціювання за місяцем (PARTITION BY RANGE (measured_at)), коли обсяг перевищить ~10 млн рядків.
```

Обсяг: ≈ 100 комбінацій × 48 запусків/добу ≈ 5 тис. рядків на добу (≈ 1,8 млн на рік) — вміщається в безкоштовні рівні керованого Postgres (Neon / Supabase), згаданих у Blueprint.

### Потік даних

1. `fetch_queues.py` після успішної валідації виконує `INSERT … ON CONFLICT DO NOTHING` для нових спостережень (ключ збігається з дедуплікацією в `update_history`: новий запис лише якщо `measured_at` новіший). Підключення — `DATABASE_URL` із секретів Actions; збій БД **не** блокує запис `live_status.json` (БД — вторинний споживач).
2. `queue_history.json` і тренд за 3 год спершу лишаються у файлі; згодом `compute_trend` читає з БД (той самий алгоритм, вікно 1,5–3,5 год).
3. Агрегати для фронтенду (типове навантаження за годиною/днем тижня) — статичні JSON, що генеруються з БД за розкладом і кладуться в те саме сховище (`/v1/stats/{slug}.json`). Фронтенд і далі лише читає статичні файли: без серверних функцій і SSR.
4. PostGIS: найближчі КПП (`ST_Distance`), майбутні шари під'їзних доріг і POI партнерів. Зараз відстані рахує `src/lib/geo.ts` — його інтерфейс не змінюється.

### Резервні копії та доступ

- Нічний `pg_dump` → бакет (каталог `backups/`, зберігання 30 днів).
- Роль колектора — лише `INSERT`/`SELECT` на `queue_snapshots`; аналітична роль — лише `SELECT`.
- Публічного доступу до БД немає. B2B-експорт — лише після правового дозволу від джерел (`docs/DATA_SOURCES_LEGAL_REVIEW.md`).

## 6. Що змінюється в коді (оцінка, коли дійде черга)

| Файл | Зміна | Етап |
| --- | --- | --- |
| `.github/workflows/update-queues.yml` | крок завантаження в бакет; пізніше — без коміту `live_status.json` | 2 |
| `vercel.json` | `connect-src` + домен даних | 2 |
| Змінні Vercel | `PUBLIC_LIVE_STATUS_URL` | 2 |
| `scripts/fetch_queues.py` | необовʼязковий запис у БД (за наявності `DATABASE_URL`) | 3 |
| `src/lib/liveStatus.ts` | **без змін інтерфейсу**; можливо, лише коментарі | — |
| `CLAUDE.md` | зняти заборону БД для Етапу 3 окремим рішенням | 3 |

## 7. Ризики

- Новий домен даних залежить від рішення щодо бренду/домену.
- Вартість і ліміти безкоштовних рівнів змінюються — перевірити перед стартом.
- Подвійний запис тимчасово створює два джерела правди; критерій — `generated_at` (фронтенд уже бере новіший).
- Юридичні обмеження джерел (зокрема єЧерги) стосуються і зберігання історії, і будь-якого її перепродажу.
