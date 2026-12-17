# Універсальна схема даних про кордони, версія 2

_17.12.2026. Код: `src/lib/schema-v2.ts` (Zod), дзеркало на Python — `scripts/validate_global_v2.py`. Схема **не замінює** `src/lib/schemas.ts`: український сайт працює на своїх форматах, v2 — спільна форма для `data/global/` і глобальних адаптерів._

## Навіщо

Джерела в різних країнах публікують різне: хвилини чи цілі години, кількість авто, «немає затримки» без числа, кількість відкритих смуг, окремі програми (FAST, NEXUS/SENTRI). v2 описує все це однією структурою і **не втрачає сенс**: «менше години» не стає «0 хв», закритий перехід не стає «зеленим», а координата без джерела не вигадується.

Документ v2: `{ schema_version: 2, generated_at, crossings: Crossing[], observations: Observation[] }`. Кожне спостереження посилається на наявний `crossing.id`; дублікати id заборонені.

## Crossing — перехід

| Поле | Тип | Зміст |
| --- | --- | --- |
| `id` | `cc-cc-…` | Стабільний id: `ua-pl-01` (43 українські КПП зберігають свої id), `us-ca-070801-thousand-islands-bridge`, `ro-md-albita`. |
| `region` | рядок | `ua`, `eu`, `na`… |
| `country_a`, `country_b` | ISO 3166-1 alpha-2 | Сторони переходу; мають відрізнятися. Для українських КПП `country_a = UA`. |
| `name`, `local_names?` | рядок, `{ISO2: назва}` | Двостороння назва й місцеві назви. |
| `anchor` | `{lat, lon, precision}` або `null` | Де перехід, **лише якщо це каже джерело**: `registry` (реєстр 43 КПП), `source_feed` (маркер самого джерела, напр. RO), `unverified`. CBP і CBSA координат не публікують → `null`. |
| `side_a?`, `side_b?` | Side | Точні пости сторін (як у `checkpoints.json`) + `country`: `{country, name, local_name?, lat, lon, osm_id?, coord_precision: exact_osm \| terminal_center \| unverified, side_verified, source: osm_odbl \| verified}`. Країна `side_a` = `country_a`, `side_b` = `country_b`. |
| `side_pair_distance_m?` | ціле | Відстань між постами. |
| `vehicle_classes` | `passenger \| bus \| truck \| pedestrian` | Що обслуговує перехід (за джерелом або реєстром). |
| `hours?` | рядок | Режим роботи. |
| `source_ids` | `string[]` | Id з `data/global/sources_registry.json`. |
| `amenities.duty_free` | Amenity[] | Duty Free з OSM: `{osm_id, name?, operator?, hours?, side: a \| b \| neutral_zone \| unknown, lat, lon, geometry? (Polygon/MultiPolygon), source: "osm_odbl", verified}`. |

## Observation — один замір

| Поле | Тип | Зміст |
| --- | --- | --- |
| `crossing_id`, `source_id` | рядки | Звʼязок із переходом і джерелом. |
| `from_country`, `to_country` | ISO2 | Напрямок руху; напрямки ніколи не змішуються. |
| `vehicle_class` | `passenger \| bus \| truck \| pedestrian` | |
| `lane_category` | див. нижче | Вузька категорія смуги. |
| `lane_label_raw` | рядок або `null` | Назва смуги/колонки як у джерелі (без HTML). |
| `metric_type` | див. нижче | Що означає число. |
| `wait_min` | ціле або `null` | Хвилини. |
| `lanes_open` | ціле або `null` | Відкриті смуги (CBP). |
| `queue_vehicles` | ціле або `null` | Авто в черзі (єЧерга). |
| `status_raw` | рядок або `null` | Статус джерела як є: `Lanes Closed`, `No delay`, `Trafic suspendat temporar`… |
| `observed_at` | ISO UTC або `null` | Час джерела; `null`, якщо джерело його не дає (RO, HU) — тоді свіжість рахується від `ingested_at`. |
| `ingested_at` | ISO UTC | Коли ми забрали дані. |
| `freshness_ttl_min` | 5–1440 | Після цього значення вважається застарілим (сірим). |
| `license_status` | `open_licence \| public_domain \| public_page \| review_required` | Робоча класифікація з реєстру джерел; не юридичний висновок. |

### `lane_category`

Українські 9: `loaded_truck`, `empty_truck`, `light_cargo`, `tanker`, `priority_cargo`, `bus_regular`, `bus_irregular`, `passenger`, `other`. Додані для інших країн: `fast_commercial` (CBP FAST), `trusted_traveller` (NEXUS/SENTRI), `ready_lane` (Ready Lane, також для пішоходів), `pedestrian`.

### `metric_type` і правила

| Значення | Обовʼязково | Приклад |
| --- | --- | --- |
| `wait_minutes` | `wait_min` ≠ null | CBP `delay_minutes`, єЧерга, RO |
| `wait_upper_bound` | `wait_min` = верхня межа | granica.gov.pl «0 год» → 60. police.hu «немає очікування понад 15 хв» за змістом теж межа, але в поточному `live_status.json` воно не відрізняється від виміряних 15 хв, тож мапер пише `wait_minutes` |
| `wait_hours` | `wait_min` кратне 60 | granica.gov.pl (лише цілі години) |
| `queue_vehicles` | `queue_vehicles` ≠ null | смуга єЧерги без часу очікування |
| `status_only` | `wait_min` = null, `status_raw` ≠ null | `Lanes Closed`, `No delay` (CBSA без числа), «трафік призупинено», `no_data` |

Також: `from_country ≠ to_country`; `observed_at` не пізніше `ingested_at` + 10 хв; тексти — один рядок без `<`, `>` і керівних символів.

## Мапінг українських даних

`checkpointToCrossing()` і `liveItemToObservations()` у `schema-v2.ts`:

- КПП → Crossing з `anchor.precision = "registry"`, сторонами й Duty Free (`ua` → `a`, `neighbor` → `b`).
- Пункт `live_status.json` → одне спостереження на кожну смугу з `lanes`, або одне агреговане (легкові → `passenger`, вантажні → `loaded_truck`, автобуси → `other`).
- `exit` → `UA → сусід`, `entry` → `сусід → UA`.
- `under_one_hour` → `wait_upper_bound` 60; granica.gov.pl → `wait_hours`; `unknown` / `no_data` → `queue_vehicles` (якщо є кількість) або `status_only`.

Vitest (`tests/unit/schema-v2.test.ts`) проганяє всі 43 КПП і поточний `live_status.json` через мапер і Zod.

## Контракт Python ↔ Vitest

- `tests/fixtures/global_v2_contract.json` — вихід трьох адаптерів (`cbp_bwt`, `cbsa_bwt`, `ro_extended`) на фікстурах `scripts/fixtures/global/` у фіксований момент. Python перевіряє, що вихід не змінився (`python3 scripts/validate_global_v2.py --contract`), Vitest — що файл проходить Zod.
- `tests/fixtures/global_v2_cases.json` — спільні кейси «прийняти / відхилити»; обидва валідатори мають дати однаковий результат.
- Після свідомої зміни формату: `python3 scripts/validate_global_v2.py --write-contract`, потім оновити `schema-v2.ts`.

## Адаптери

| Скрипт | Джерело | Офлайн-запуск |
| --- | --- | --- |
| `scripts/adapters_global/cbp_bwt.py` | CBP XML (`--json` — JSON) | `--offline scripts/fixtures/global/cbp_bwt_sample.xml --now 2026-12-17T11:30:00Z` |
| `scripts/adapters_global/cbsa_bwt.py` | CBSA CSV | `--offline scripts/fixtures/global/cbsa_bwt_sample.csv` |
| `scripts/adapters_global/ro_extended.py` | RO traficonline (MD/BG/RS/HU) | `--offline scripts/fixtures/global` |

Усі пишуть v2-документ у stdout або `--out`; `--fetch` робить по одному GET без повторів. Жоден не запускається за розкладом і не пише в продакшн-файли сайту. Тести: `python3 -m unittest scripts/test_global_adapters.py`.
