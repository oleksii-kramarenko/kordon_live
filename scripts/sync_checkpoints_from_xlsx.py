"""Sync src/data/checkpoints.json with the source registry ukr_border_crossings.xlsx.

Usage:
    python3 scripts/sync_checkpoints_from_xlsx.py path/to/ukr_border_crossings.xlsx [--check]

The registry xlsx is not kept in the repository (src/data/checkpoints.json is the current
registry), so pass the path to a new registry file explicitly. Do not commit it.

Unlike build_checkpoints.py (which rebuilds the file from scratch), this script updates
the existing checkpoints.json in place, matching rows by the English name (NameEN):

* always taken from the registry: coordinates (Lat/Lon), Ukrainian names (NameUK),
  neighbour-side name and the registry date (StatusDate);
* taken from the registry only when the sheet has such a column (otherwise the current
  values are kept): working hours, vehicle categories, notes — see OPTIONAL_COLUMNS;
* never touched: id, slug (stable URLs), corridor, description_ua and faq.

--check prints the changes and exits with code 1 if the JSON is out of sync, without writing.

Requires: openpyxl (pip install openpyxl).
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JSON_PATH = ROOT / "src" / "data" / "checkpoints.json"
SHEET = "Border Crossings"
COUNTRIES = {"Poland", "Slovakia", "Hungary", "Romania", "Moldova"}
COORD_DIGITS = 6  # ≈ 0.1 m — more digits add nothing for navigation

VEHICLE_KEYS = ("car", "truck_under_7_5t", "truck_over_7_5t", "bus", "pedestrian")

# Optional columns (any of the listed header spellings, case-insensitive).
OPTIONAL_COLUMNS = {
    "hours": ("WorkingHours", "Hours", "Графік", "Режим роботи"),
    "notes": ("Notes", "Note", "Comment", "Примітки", "Примітка"),
    # Either one text column ("car, bus, truck>7.5t, pedestrian") …
    "vehicles": ("Vehicles", "Transport", "Транспорт"),
    # … or one yes/no column per category.
    "car": ("Car", "Cars", "Легкові"),
    "truck_under_7_5t": ("TruckUnder7.5t", "Truck<7.5t", "Вантажні до 7,5 т"),
    "truck_over_7_5t": ("TruckOver7.5t", "Truck>7.5t", "Вантажні понад 7,5 т"),
    "bus": ("Bus", "Buses", "Автобуси"),
    "pedestrian": ("Pedestrian", "Pedestrians", "Пішоходи"),
}

TRUE_WORDS = {"1", "true", "yes", "y", "так", "+", "✓", "x"}


def norm_header(h: object) -> str:
    return re.sub(r"\s+", "", str(h or "")).lower()


def parse_hours(v: object) -> str | None:
    s = str(v or "").strip().lower()
    if not s:
        return None
    if s in {"24/7", "24", "цілодобово", "round the clock", "24h"}:
        return "24/7"
    m = re.fullmatch(r"(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})", s)
    if not m:
        raise SystemExit(f"Unrecognised working hours: {v!r}")
    a, b, c, d = m.groups()
    return f"{int(a):02d}:{b}–{int(c):02d}:{d}"


def parse_vehicle_text(v: object) -> dict[str, bool] | None:
    s = str(v or "").lower()
    if not s.strip():
        return None
    return {
        "car": bool(re.search(r"\bcar|легков", s)),
        "bus": bool(re.search(r"\bbus|автобус", s)),
        "truck_under_7_5t": bool(re.search(r"truck|вантаж", s)),
        "truck_over_7_5t": bool(re.search(r"(truck|вантаж)[^,;]*(>|over|понад)\s*7[.,]5", s)),
        "pedestrian": bool(re.search(r"pedestr|пішох", s)),
    }


def flag(v: object) -> bool | None:
    if v is None or str(v).strip() == "":
        return None
    return str(v).strip().lower() in TRUE_WORDS


def main(argv: list[str]) -> int:
    check = "--check" in argv
    args = [a for a in argv if not a.startswith("--")]
    if not args:
        print("Usage: python3 scripts/sync_checkpoints_from_xlsx.py path/to/ukr_border_crossings.xlsx [--check]\n"
              "The registry xlsx is not stored in the repository; pass the path to a new registry file.",
              file=sys.stderr)
        return 2
    xlsx = Path(args[0])
    if not xlsx.is_file():
        print(f"File not found: {xlsx}", file=sys.stderr)
        return 2

    import openpyxl  # imported here so the usage message works without it

    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    rows = list(wb[SHEET].iter_rows(values_only=True))
    header = [norm_header(h) for h in rows[0]]
    col = {h: i for i, h in enumerate(header)}
    opt: dict[str, int] = {}
    for key, names in OPTIONAL_COLUMNS.items():
        for n in names:
            if norm_header(n) in col:
                opt[key] = col[norm_header(n)]
                break

    registry = {}
    for r in rows[1:]:
        if r[col["country"]] in COUNTRIES and r[col["type"]] == "Road" and r[col["status"]] == "Operational":
            registry[r[col["nameen"]].strip()] = r

    checkpoints = json.loads(JSON_PATH.read_text(encoding="utf-8"))
    known = {c["name_en"] for c in checkpoints}
    missing = sorted(known - set(registry))
    extra = sorted(set(registry) - known)
    if missing:
        raise SystemExit(f"Not found in the registry as operational road crossings: {missing}")
    if extra:
        print(f"WARNING: new operational crossings in the registry, add them via build_checkpoints.py: {extra}")

    changes: list[str] = []

    def setv(c: dict, path: str, new: object) -> None:
        obj, *rest = path.split(".")
        target = c if not rest else c[obj]
        key = rest[0] if rest else obj
        if target.get(key) != new:
            changes.append(f"{c['slug']}: {path} {target.get(key)!r} → {new!r}")
            target[key] = new

    for c in checkpoints:
        r = registry[c["name_en"]]
        setv(c, "lat", round(float(r[col["lat"]]), COORD_DIGITS))
        setv(c, "lon", round(float(r[col["lon"]]), COORD_DIGITS))

        ua_side, nb_ua = [s.strip() for s in str(r[col["nameuk"]]).split(" - ", 1)]
        nb = c["name_en"].split(" - ", 1)[1].strip()
        setv(c, "name_ua", ua_side)
        setv(c, "name_neighbor_ua", nb_ua)
        setv(c, "name_neighbor", nb)
        setv(c, "title_ua", f"{ua_side} — {nb_ua}")

        d = r[col["statusdate"]]
        setv(c, "source.registry", "ukr_border_crossings.xlsx")
        setv(c, "source.status_date", d.date().isoformat() if hasattr(d, "date") else str(d)[:10])

        if "hours" in opt and (h := parse_hours(r[opt["hours"]])):
            setv(c, "working_hours", h)
            setv(c, "source.hours_verified", True)

        vehicles = parse_vehicle_text(r[opt["vehicles"]]) if "vehicles" in opt else None
        per_col = {k: flag(r[opt[k]]) for k in VEHICLE_KEYS if k in opt}
        if per_col and all(v is not None for v in per_col.values()):
            vehicles = {**c["vehicles"], **per_col}
        if vehicles:
            for k in VEHICLE_KEYS:
                setv(c, f"vehicles.{k}", vehicles[k])
            setv(c, "source.vehicles_verified", True)

        if "notes" in opt:
            note = str(r[opt["notes"]] or "").strip()
            if note:
                setv(c, "notes_ua", note)
            elif "notes_ua" in c:
                changes.append(f"{c['slug']}: notes_ua removed")
                del c["notes_ua"]

    absent = [k for k in ("hours", "vehicles", "notes") if k not in opt and not (k == "vehicles" and any(x in opt for x in VEHICLE_KEYS))]
    if absent:
        print(f"Registry has no column for: {', '.join(absent)} — kept the current values.")

    for line in changes:
        print("  " + line)
    if any(".vehicles." in f".{l.split(': ', 1)[1]}" or "working_hours" in l for l in changes):
        print("NOTE: hours or vehicles changed — the FAQ answers were kept as they are; review them "
              "(or update ENRICHMENT in build_checkpoints.py so a full rebuild gives the same result).")
    print(f"{len(checkpoints)} checkpoints, {len(changes)} change(s).")

    if check:
        return 1 if changes else 0
    if changes:
        JSON_PATH.write_text(json.dumps(checkpoints, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Updated {JSON_PATH.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
