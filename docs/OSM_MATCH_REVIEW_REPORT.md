# Розбір 19 КПП з `data/drafts/osm_match_review.json`

Стан на 19.12.2026, файл review від 17.12.2026 (`generated_at: 2026-12-17T16:42:22Z`, радіус 3500 м): 24 пари
застосовано, **19 КПП — у review**, з них 2 — у `missing` (пакет Overpass упав).

**Координати не вигадувалися.** Overpass (maps.mail.ru, overpass-api.de, kumi.systems, private.coffee) з цього
середовища недоступний, тому нових запитів не було, а `src/data/checkpoints.json` не змінювався. Нижче — прогноз
поточної евристики на кандидатах, які збереглися у review-файлі з реального запуску:

```bash
python3 scripts/discover_osm_data.py --recheck-review   # без мережі, нічого не записує (projection_only: true)
```

Прогноз не застосовується: у review-файлі немає повних тегів, тому рішення приймає лише справжній точковий запуск
через `--only` (GitHub Actions → «Discover OSM border posts» → `mode: ua`, `only: <slug>[,<slug>…]`, або локально
`python3 scripts/discover_osm_data.py --fetch-ua --only <slug> --apply-ua`). Частковий запуск зберігає решту записів
review-файлу і Duty Free інших КПП.

## Що змінено в евристиці (`scripts/discover_osm_data.py` → `side_country`)

- Пост **усередині обох країнових полігонів** (адмін-межі OSM перекриваються вздовж лінії кордону, типово на UA-MD і
  UA-PL) раніше одразу ставав «невідомо». Тепер його вирішують лише **сильні** ознаки: теги країни (`addr:country`,
  `is_in*`), літери або «прикордонні» слова мови назви (румунське «Punctul de trecere a frontierei…» → MD), назва
  населеного пункту рівно однієї сторони. Слабкі підказки (лише кирилиця / латиниця, самотній `name:<lang>`) такий
  пост не вирішують; пост без назви лишається невідомим. В `evidence` пишеться `inside both country areas; <ознака>`.
- Для постів поза полігонами порядок ознак не змінився (тести `BothCountryAreasTest.test_outside_areas_keep_the_old_order`).
- `--recheck-review`: офлайн-прогін review-файлу через поточний матчер (`recheck_review`), лише звіт.
- Тести: `scripts/test_osm_discovery.py` → `BothCountryAreasTest`, `RecheckReviewTest`, синтетична фікстура
  `scripts/fixtures/osm/overpass_both_areas_sample.json` (ID 9000005xx — не реальні об'єкти OSM).

## Підсумок по 19 КПП

| Результат прогнозу | К-сть | Що робити |
| --- | --- | --- |
| Евристика тепер розділяє сторони | 2 | `--only kelmentsi-larga,starokozache-tudora --apply-ua`, звірити пари на мапі |
| Пакет Overpass упав, даних немає | 2 | `--only chop-zahony,uhryniv-dolhobyczow --apply-ua` |
| В OSM лише одна сторона | 11 | позначити пост другої сторони в OSM або звірити вручну (`side_verified: true`), потім `--only` |
| В OSM немає жодного поста | 4 | позначити `barrier=border_control` в OSM або звірити вручну, потім `--only` |

Без парних координат після цієї зміни залишаються **17 з 19** (усі, крім двох прогнозованих пар); для 2 з них
(`chop-zahony`, `uhryniv-dolhobyczow`) просто треба повторити запит. Сайт для них і далі показує один пін з обома
назвами — так, як задумано.

### Евристика тепер розділяє сторони (прогноз) — 2

| КПП | slug | Причина в review | Кандидати OSM з останнього запуску | Наступний крок |
| --- | --- | --- | --- | --- |
| Кельменці — Ларга | `kelmentsi-larga` | no post with certain country MD (1 without country evidence) | node/3895734128 (UA, 13 м), way/1333335698 (UA, 19 м), relation/12854577 (?, 160 м) → node/3895734128 + relation/12854577, 169 м | `--fetch-ua --only kelmentsi-larga --apply-ua` |
| Старокозаче — Тудора | `starokozache-tudora` | no post with certain country MD (1 without country evidence) | node/851182320 (UA, 38 м), node/1413600117 (UA, 29 м), relation/12378330 (?, 1296 м) → node/1413600117 + relation/12378330, 1267 м | `--fetch-ua --only starokozache-tudora --apply-ua` |

### Немає даних: пакет Overpass упав — 2

| КПП | slug | Причина в review | Кандидати OSM з останнього запуску | Наступний крок |
| --- | --- | --- | --- | --- |
| Чоп (Тиса) — Захонь | `chop-zahony` | Overpass batch failed; run again | — | `--fetch-ua --only chop-zahony --apply-ua` |
| Угринів — Долгобичув | `uhryniv-dolhobyczow` | Overpass batch failed; run again | — | `--fetch-ua --only uhryniv-dolhobyczow --apply-ua` |

### В OSM є лише одна сторона — 11

| КПП | slug | Причина в review | Кандидати OSM з останнього запуску | Наступний крок |
| --- | --- | --- | --- | --- |
| Бронниця — Унгурь | `bronnytsia-unguri` | no post with certain country MD (0 without country evidence) | node/1252140967 (UA, 229 м) | `add the MD post in OSM (or verify by hand), then --only` |
| Грушів — Будомєж | `hrushiv-budomierz` | no post with certain country UA (1 without country evidence) | node/2583954475 (?, 1 м), way/240131987 (PL, 180 м) | `add the UA post in OSM (or verify by hand), then --only` |
| Маяки-Удобне — Паланка | `maiaky-udobne-palanca` | no post with certain country MD (0 without country evidence) | node/1682163040 (UA, 55 м) | `add the MD post in OSM (or verify by hand), then --only` |
| Малоярославець Перший — Чадир-Лунга | `maloiaroslavets-pershyi-ceadir-lunga` | no post with certain country UA (0 without country evidence) | node/322817133 (MD, 464 м) | `add the UA post in OSM (or verify by hand), then --only` |
| Нові Трояни — Чадир-Лунга | `novi-troiany-ceadir-lunga` | no post with certain country UA (0 without country evidence) | node/322817130 (MD, 106 м) | `add the UA post in OSM (or verify by hand), then --only` |
| Нижанковичі — Мальховіце | `nyzhankovychi-malhowice` | no post with certain country UA (0 without country evidence) | node/560178543 (PL, 17 м), node/14061682011 (PL, 164 м), node/14061682012 (PL, 165 м) … | `add the UA post in OSM (or verify by hand), then --only` |
| Рава-Руська — Хребенне | `rava-ruska-hrebenne` | no post with certain country UA (0 without country evidence) | node/2870827373 (PL, 151 м), node/1604264818 (PL, 608 м) | `add the UA post in OSM (or verify by hand), then --only` |
| Смільниця — Кросьценко | `smilnytsia-kroscienko` | no post with certain country UA (0 without country evidence) | node/4589214418 (PL, 228 м), node/4589214419 (PL, 225 м), node/4589214420 (PL, 218 м) … | `add the UA post in OSM (or verify by hand), then --only` |
| Сокиряни — Клокушна | `sokyriany-clocusna` | no post with certain country MD (0 without country evidence) | way/823468288 (UA, 117 м) | `add the MD post in OSM (or verify by hand), then --only` |
| Велика Паладь — Надьгодош | `velyka-palad-nagyhodos` | no post with certain country UA (0 without country evidence) | way/1376426567 (HU, 172 м) | `add the UA post in OSM (or verify by hand), then --only` |
| Залізничне — Кайраклія | `zaliznychne-cairaclia` | no post with certain country UA (0 without country evidence) | node/974099267 (MD, 145 м) | `add the UA post in OSM (or verify by hand), then --only` |

### В OSM немає жодного поста — 4

| КПП | slug | Причина в review | Кандидати OSM з останнього запуску | Наступний крок |
| --- | --- | --- | --- | --- |
| Лісне — Сеіць | `lisne-saiti` | no border_control / customs element in OSM near the checkpoint | — | `map the posts in OSM (or verify by hand), then --only` |
| Подвір'ївка — Липкань | `podvirivka-lipcani` | no border_control / customs element in OSM near the checkpoint | — | `map the posts in OSM (or verify by hand), then --only` |
| Вашківці — Гріменкеуць | `vashkivtsi-grimancauti` | no border_control / customs element in OSM near the checkpoint | — | `map the posts in OSM (or verify by hand), then --only` |
| Зелена — Медвеже | `zelena-medveja` | no border_control / customs element in OSM near the checkpoint | — | `map the posts in OSM (or verify by hand), then --only` |
