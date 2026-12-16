# Kordon Live

Карта та довідник 43 діючих автомобільних пунктів пропуску України (PL, SK, HU, RO, MD) з окремими SEO-сторінками КПП і коридорів.

Стек: Astro (static) · TypeScript · Tailwind CSS · MapLibre GL JS + OpenFreeMap. Деплой: Vercel. Збір черг: Python + GitHub Actions.

```bash
npm install
npm run dev
npm run build   # перевіряє дані та збирає сайт у dist/
```

Правила архітектури, дизайну та структура даних — у [CLAUDE.md](./CLAUDE.md).

## Збір даних про черги

```
GitHub Actions (кожні 30 хв)                      Браузер відвідувача
  scripts/fetch_queues.py                           src/lib/liveStatus.ts → fetchLiveStatus()
   ├─ єЧерга      ┐                                  1) raw.githubusercontent.com/…/main/public/data/live_status.json?v=<5-хв інтервал>
   ├─ ДПСУ        ├─ злиття за пріоритетом           2) якщо помилка або > 4 с — /data/live_status.json з останнього деплою
   └─ granica.pl  ┘   + історія 24 год + тренд 3 год
        │
        └─ git commit «chore: update border queue statuses [skip ci]» → main
             (Vercel не перезбирає сайт: ignoreCommand у vercel.json)
```

- Статичний сайт збирається лише при зміні коду. Свіжі черги браузер бере напряму з GitHub Raw, тож оновлення даних не витрачає білд-хвилини Vercel.
- Параметр `?v=Math.floor(Date.now() / 300000)` змінюється раз на 5 хвилин і оминає кеш CDN GitHub (`max-age=300`).
- Час оновлення показується в часовому поясі Києва: «Оновлено 16.12.2026 о 21:37 (Київ), 14 хв тому». Дані, старші за `stale_after_min` (120 хв), стають сірими: «Дані не оновлювалися з …».
- **Важливо:** GitHub Raw віддає файли анонімним відвідувачам лише з **публічного** репозиторію. Для приватного репозиторію запит повертає 404, і сайт показує копію з останнього деплою Vercel (а вона не оновлюється, бо коміти з `[skip ci]` не деплояться). Інший публічний URL можна задати змінною `PUBLIC_LIVE_STATUS_URL`.

### Джерела (адаптери в `scripts/fetch_queues.py`)

Кожне джерело — окремий колектор. Помилка одного (мережа, HTTP-код, змінена розмітка, відсутній ключ) записується в лог і в поле `sources` файлу `live_status.json`, решта працюють далі. Для однієї пари «КПП + тип транспорту» береться перше джерело за пріоритетом.

| Пріоритет | Джерело | Що дає | Стан (перевірено 16.12.2026) |
| --- | --- | --- | --- |
| 1 | **єЧерга** — `back.echerha.gov.ua/api/v5/workload/{1,2,3}` (1 вантажівки, 2 автобуси, 3 легкові) | авто в черзі, час очікування, окремі черги («≤ 7,5 т», «порожні», «паливовози», «УКТЗЕД 1–24») | Ендпоінт існує, але без заголовка `X-User-Agent` вебклієнта відповідає HTTP 400. Значення заголовка не документоване, тому в коді його немає: задайте секрет `ECHERHA_X_USER_AGENT`. Без нього колектор пропускається. Час очікування береться з `timing.header.text` («12 год 34 хв»), кількість авто — з `vehicle_in_active_queues_counts` |
| 2 | **ДПСУ** — `dpsu.gov.ua` | — | Відкритого API черг немає, сайт віддає перевірку Cloudflare (HTTP 403). Колектор чесно звітує «недоступно» |
| 3 | **Straż Graniczna RP** — `granica.gov.pl` (Україна, WYJAZD Z RP) | очікуваний час (години) для 9 польських КПП: вантажівки, автобуси, легкові; без кількості авто | Працює: статична HTML-таблиця, оновлюється 8 разів на добу. Напрямок — **виїзд з Польщі** (в Україну), це вказано в назві джерела |

КПП або тип транспорту без даних від жодного джерела показується сірим. Якщо джерело раніше давало значення, воно зберігається з **початковим** часом оновлення (до 24 год), тож сайт показує «Дані не оновлювалися з …», а не застарілий «зелений».

Відповідність назв джерел 43 КПП (`src/data/checkpoints.json`): єЧерга — за українськими назвами обох сторін («Ягодин – Дорогуськ…»), granica.gov.pl — за назвою польської сторони. Назви, яких немає серед 43 КПП (наприклад, пором Орлівка – Ісакча), пишуться в лог як «not one of the 43 checkpoints».

### Історія і тренд

`data/queue_history.json` зберігає заміри за останні 24 години (`"slug/тип": [{t, cnt, wait, src}]`). Тренд: поточний замір порівнюється із заміром того самого джерела, найближчим до моменту «3 год тому» (вікно 1,5–3,5 год). Метрика — кількість авто (єЧерга) або хвилини очікування (granica.gov.pl), поле `trend_delta_unit`. «Стабільна», якщо зміна менша за 10 % (не менше 5 авто / 15 хв).

### Ручний запуск

```bash
pip install -r scripts/requirements.txt            # лише tzdata; решта — стандартна бібліотека Python 3.11+
python3 scripts/fetch_queues.py --dry-run          # зібрати й показати результат, нічого не записуючи
python3 scripts/fetch_queues.py                    # записати public/data/live_status.json і data/queue_history.json
python3 scripts/fetch_queues.py --only granica     # лише вибрані колектори: echerha, dpsu, granica
ECHERHA_X_USER_AGENT='…' python3 scripts/fetch_queues.py --only echerha
python3 scripts/fetch_queues.py --offline scripts/fixtures --dry-run   # зі збережених відповідей
python3 -m unittest scripts/test_fetch_queues.py   # офлайн-тести парсерів, мапінгу і тренду
```

Демо-дані для перевірки інтерфейсу без мережі, як і раніше: `python3 scripts/build_demo_data.py --now <UTC>` (`"demo": true`).

### GitHub Actions

`.github/workflows/update-queues.yml` запускається кожні 30 хв (`cron: '*/30 * * * *'`, GitHub може затримувати запуск на кілька хвилин) і вручну (Actions → Update border queues → Run workflow). Якщо `live_status.json` або `queue_history.json` змінилися, він комітить їх у `main` з повідомленням `chore: update border queue statuses [skip ci]`.

Секрети (Settings → Secrets and variables → Actions):

| Секрет | Призначення |
| --- | --- |
| `ECHERHA_X_USER_AGENT` | Необовʼязковий. Значення заголовка `X-User-Agent`, яке надсилає сайт echerha.gov.ua: відкрийте echerha.gov.ua/workload/truck/1, DevTools → Network → запит `workload/1` → Request Headers. Без нього дані єЧерги не збираються |

Для приватного репозиторію кожен запуск витрачає хвилини GitHub Actions (≈ 1 440 хв/міс при запуску кожні 30 хв; безкоштовний ліміт — 2 000 хв/міс). Для публічного — безкоштовно.

## Змінні середовища (Vercel)

Задаються у Vercel → Project → Settings → Environment Variables (для Production і Preview), після зміни потрібен новий деплой.

| Змінна | Призначення |
| --- | --- |
| `PUBLIC_WEB3FORMS_KEY` | Ключ [Web3Forms](https://web3forms.com) для форми заявок на `/advertise`. Отримайте ключ на web3forms.com (вкажіть пошту, на яку мають приходити заявки), додайте змінну у Vercel і перезапустіть деплой (Deployments → Redeploy). Ключ публічний за задумом Web3Forms. Без ключа форма показує повідомлення, що приймання заявок налаштовується. |
| `PUBLIC_LIVE_STATUS_URL` | Необовʼязкова. Інша адреса `live_status.json` замість GitHub Raw цього репозиторію (наприклад, для форку). |

`vercel.json` містить `ignoreCommand`: збірка скасовується, якщо останній коміт містить `[skip ci]` (автоматичні оновлення черг), і запускається для всіх інших комітів.
