"""Build src/data/corridors.json and the demo public/data/live_status.json.

Usage:
    python3 scripts/build_demo_data.py [--now 2026-12-16T19:00:00Z]   # corridors.json + DEMO live_status.json
    python3 scripts/build_demo_data.py --corridors-only               # only corridors.json (keeps real live data)

corridors.json is derived from src/data/checkpoints.json (counts, map centre, bounds): production data, regenerate it
after changing checkpoints.json.
live_status.json holds DEMO queue values for testing the UI only (demo: true). Development / tests only: in production
scripts/fetch_queues.py writes real data (demo: false) every 30 min, and a demo file committed by mistake is replaced on
its next run. The browser shifts demo timestamps (src/lib/live.ts → rebaseDemo) so a demo never turns grey with age.
"""

from __future__ import annotations

import argparse
import json
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHECKPOINTS = ROOT / "src" / "data" / "checkpoints.json"
CORRIDORS = ROOT / "src" / "data" / "corridors.json"
LIVE = ROOT / "public" / "data" / "live_status.json"

CORRIDOR_META = [
    {
        "slug": "ua-pl", "country_to": "PL", "name_ua": "Україна — Польща", "country_to_ua": "Польща",
        "title_ua": "Кордон Україна — Польща: усі пункти пропуску, черги та правила перетину",
        "description_ua": "Найзавантаженіший напрямок для легкових авто та вантажного транзиту до ЄС. "
                          "Дев'ять автомобільних КПП у Волинській та Львівській областях, від Ягодина до Смільниці.",
        "official_sources": [
            {"name": "єЧерга", "url": "https://echerha.gov.ua/"},
            {"name": "ДПСУ", "url": "https://dpsu.gov.ua/"},
            {"name": "Straż Graniczna (granica.gov.pl)", "url": "https://granica.gov.pl/"},
        ],
    },
    {
        "slug": "ua-sk", "country_to": "SK", "name_ua": "Україна — Словаччина", "country_to_ua": "Словаччина",
        "title_ua": "Кордон Україна — Словаччина: пункти пропуску, черги та правила перетину",
        "description_ua": "Короткий гірський відрізок кордону на Закарпатті з двома автомобільними КПП: "
                          "вантажним Ужгородом та легковим Малим Березним.",
        "official_sources": [
            {"name": "єЧерга", "url": "https://echerha.gov.ua/"},
            {"name": "ДПСУ", "url": "https://dpsu.gov.ua/"},
        ],
    },
    {
        "slug": "ua-hu", "country_to": "HU", "name_ua": "Україна — Угорщина", "country_to_ua": "Угорщина",
        "title_ua": "Кордон Україна — Угорщина: пункти пропуску, черги та правила перетину",
        "description_ua": "Шість автомобільних КПП на Закарпатті, від вантажного Чопа (Тиса) до малих денних переходів "
                          "Дзвінкове та Велика Паладь.",
        "official_sources": [
            {"name": "єЧерга", "url": "https://echerha.gov.ua/"},
            {"name": "ДПСУ", "url": "https://dpsu.gov.ua/"},
            {"name": "Rendőrség — Határinfó", "url": "https://www.police.hu/hu/hirek-es-informaciok/hatarinfo"},
        ],
    },
    {
        "slug": "ua-ro", "country_to": "RO", "name_ua": "Україна — Румунія", "country_to_ua": "Румунія",
        "title_ua": "Кордон Україна — Румунія: пункти пропуску, черги та правила перетину",
        "description_ua": "П'ять автомобільних КПП на Закарпатті та Буковині, головний з яких — Порубне — Серет "
                          "на трасі до Сучави і далі на Балкани.",
        "official_sources": [
            {"name": "єЧерга", "url": "https://echerha.gov.ua/"},
            {"name": "ДПСУ", "url": "https://dpsu.gov.ua/"},
            {"name": "Poliția de Frontieră", "url": "https://www.politiadefrontiera.ro/ro/traficonline/"},
        ],
    },
    {
        "slug": "ua-md", "country_to": "MD", "name_ua": "Україна — Молдова", "country_to_ua": "Молдова",
        "title_ua": "Кордон Україна — Молдова: усі пункти пропуску, черги та правила перетину",
        "description_ua": "Найбільша кількість переходів: 21 автомобільний КПП у Чернівецькій, Вінницькій та Одеській "
                          "областях, включно з трасою Одеса — Рені через Паланку.",
        "official_sources": [
            {"name": "єЧерга", "url": "https://echerha.gov.ua/"},
            {"name": "ДПСУ", "url": "https://dpsu.gov.ua/"},
            {"name": "Poliția de Frontieră a Republicii Moldova", "url": "https://www.border.gov.md/"},
        ],
    },
]

# Busy crossings get bigger demo queues.
BUSY = {
    "krakivets-korczowa": 3, "shehyni-medyka": 3, "yahodyn-dorohusk": 3, "rava-ruska-hrebenne": 3,
    "porubne-siret": 3, "chop-zahony": 3, "uzhhorod-vysne-nemecke": 2, "mamalyha-criva": 2,
    "mohyliv-podilskyi-otaci": 2, "maiaky-udobne-palanca": 2, "ustyluh-zosin": 2, "luzhanka-beregsurany": 2,
    "diakove-halmeu": 2, "reni-giurgiulesti": 2, "hrushiv-budomierz": 2,
}
# Demo crossings whose data is deliberately stale (> 2 h), to test the grey "no fresh data" state.
STALE = {"velyka-palad-nagyhodos", "zelena-medveja", "bronnytsia-unguri", "krasnoilsk-vicovu-de-sus"}


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def corridors(checkpoints: list[dict]) -> list[dict]:
    out = []
    for meta in CORRIDOR_META:
        cps = [c for c in checkpoints if c["corridor_slug"] == meta["slug"]]
        lats = [c["lat"] for c in cps]
        lons = [c["lon"] for c in cps]
        out.append({
            "id": meta["slug"],
            "slug": meta["slug"],
            "country_from": "UA",
            "country_to": meta["country_to"],
            "name_ua": meta["name_ua"],
            "country_to_ua": meta["country_to_ua"],
            "title_ua": meta["title_ua"],
            "description_ua": meta["description_ua"],
            "checkpoints_count": len(cps),
            "checkpoint_slugs": [c["slug"] for c in cps],
            "center": [round(sum(lons) / len(lons), 4), round(sum(lats) / len(lats), 4)],
            "bounds": [[round(min(lons) - 0.15, 4), round(min(lats) - 0.15, 4)],
                       [round(max(lons) + 0.15, 4), round(max(lats) + 0.15, 4)]],
            "official_sources": meta["official_sources"],
        })
    return out


def live_status(checkpoints: list[dict], now: datetime) -> dict:
    rnd = random.Random(42)
    items = []
    for c in checkpoints:
        busy = BUSY.get(c["slug"], 1)
        stale = c["slug"] in STALE
        v = c["vehicles"]
        types = []
        if v["car"]:
            types.append(("car", "ДПСУ"))
        if v["truck_under_7_5t"] or v["truck_over_7_5t"]:
            types.append(("truck", "єЧерга"))
        if v["bus"]:
            types.append(("bus", "єЧерга"))
        for vt, source in types:
            if vt == "car":
                cnt = rnd.randint(*{1: (0, 25), 2: (15, 90), 3: (60, 220)}[busy])
                wait = round(cnt * rnd.uniform(1.2, 2.0) / 5) * 5
            elif vt == "truck":
                cnt = rnd.randint(*{1: (0, 40), 2: (60, 350), 3: (300, 1200)}[busy])
                wait = round(cnt * rnd.uniform(0.6, 1.1) / 5) * 5
            else:
                cnt = rnd.randint(*{1: (0, 3), 2: (1, 8), 3: (4, 18)}[busy])
                wait = round(cnt * rnd.uniform(15, 25) / 5) * 5
            delta = rnd.choice([-1, 0, 0, 1]) * rnd.randint(0, max(2, cnt // 6))
            trend = "up" if delta > 2 else "down" if delta < -2 else "stable"
            age = timedelta(hours=rnd.uniform(5, 9)) if stale else timedelta(minutes=rnd.randint(4, 55))
            items.append({
                "checkpoint_id": c["id"],
                "slug": c["slug"],
                "vehicle_type": vt,
                "official_vehicles_cnt": cnt,
                "official_wait_min": wait,
                "source_name": source,
                "updated_at": iso(now - age),
                "trend": trend,
                "trend_delta_3h": delta,
            })
    return {
        "demo": True,
        "note": "Демо-дані для перевірки інтерфейсу. Не є реальними показниками черг.",
        "generated_at": iso(now),
        "stale_after_min": 120,
        "items": items,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--now", help="UTC timestamp for generated_at, e.g. 2026-12-16T19:00:00Z")
    ap.add_argument("--corridors-only", action="store_true", help="write only corridors.json, keep live_status.json")
    args = ap.parse_args()
    now = (datetime.fromisoformat(args.now.replace("Z", "+00:00")) if args.now
           else datetime.now(timezone.utc).replace(second=0, microsecond=0))
    checkpoints = json.loads(CHECKPOINTS.read_text(encoding="utf-8"))
    CORRIDORS.write_text(json.dumps(corridors(checkpoints), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.corridors_only:
        print(f"Wrote {CORRIDORS.relative_to(ROOT)} (live_status.json untouched)")
        return
    LIVE.parent.mkdir(parents=True, exist_ok=True)
    LIVE.write_text(json.dumps(live_status(checkpoints, now), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {CORRIDORS.relative_to(ROOT)} and {LIVE.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
