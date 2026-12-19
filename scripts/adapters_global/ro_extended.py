#!/usr/bin/env python3
"""Romanian Border Police «Trafic online» for Romania's other borders (MD, BG, RS, HU) → universal v2.

Same page and layout as the production Romania–Ukraine collector (scripts/fetch_queues.py → collect_ro):
https://www.politiadefrontiera.ro/ro/traficonline/?vt={1 cars|2 trucks}&dt={1 entry into RO|2 exit from RO}.
The page does not say which country a crossing leads to, so NEIGHBOUR below maps crossing names to countries;
unknown names are skipped and logged, never guessed. Ukrainian crossings are skipped here (the production collector
covers them). Coordinates: only the marker position the source itself publishes (precision «source_feed»);
an empty marker position gives anchor null. Buses are not published by the source.

  python3 scripts/adapters_global/ro_extended.py --offline scripts/fixtures/global --now 2026-12-17T11:30:00Z
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fetch_queues import parse_neighbor_wait  # noqa: E402  (same wait-text rules as production)
from v2common import (clean, crossing, document, http_get, iso, license_of, observation, parse_now,  # noqa: E402
                      slugify, ttl_of)

SOURCE_ID = "ro_traficonline_ext"
URL = "https://www.politiadefrontiera.ro/ro/traficonline/?vt={vt}&dt={dt}"
VTYPES = {1: ("passenger", "passenger"), 2: ("truck", "loaded_truck")}

# Crossing name on the page (lower case, without diacritics) → neighbouring country. Road crossings only;
# extend from the live list (?vw=2) — see docs/GLOBAL_DATA_SOURCES_AUDIT.md.
NEIGHBOUR = {
    # Moldova
    "albita": "MD", "sculeni": "MD", "oancea": "MD", "galati": "MD", "radauti prut": "MD", "stinca": "MD",
    "stanca": "MD", "ungheni": "MD", "giurgiulesti": "MD",
    # Bulgaria
    "giurgiu": "BG", "calafat": "BG", "vama veche": "BG", "negru voda": "BG", "ostrov": "BG", "lipnita": "BG",
    "dobromir": "BG", "bechet": "BG", "turnu magurele": "BG", "calarasi": "BG", "zimnicea": "BG", "corabia": "BG",
    # Serbia
    "jimbolia": "RS", "moravita": "RS", "naidas": "RS", "portile de fier i": "RS", "portile de fier": "RS",
    "foeni": "RS", "lunga": "RS", "valcani": "RS", "stamora moravita": "RS",
    # Hungary
    "bors": "HU", "bors ii": "HU", "nadlac": "HU", "nadlac ii": "HU", "petea": "HU", "turnu": "HU", "varsand": "HU",
    "urziceni": "HU", "valea lui mihai": "HU", "salonta": "HU", "cenad": "HU", "episcopia bihor": "HU",
}
UKRAINE = {"halmeu", "siret", "isaccea", "racovat", "sighetu marmatiei", "sighetu marmatiei ii", "vicovu de sus",
           "valea viseului"}

MARKER_RE = re.compile(
    r"\"title\"\s*:\s*'(?P<title>[^']*)'\s*,\s*\"lat\"\s*:\s*'(?P<lat>[^']*)'\s*,\s*\"lng\"\s*:\s*'(?P<lng>[^']*)'"
    r".*?\"description\"\s*:\s*'(?P<desc>.*?)',\s*\"marker_color\"\s*:\s*'(?P<color>\w*)'",
    re.S,
)


def key_of(name: str) -> str:
    return slugify(name).replace("-", " ")


def status_text(desc: str, name: str) -> str | None:
    """«Sculeni Trafic suspendat temporar Surse info trafic: RO Navigare către» → «Trafic suspendat temporar»."""
    t = desc[len(name):] if desc.startswith(name) else desc
    t = re.split(r"Surse info trafic|Navigare c", t, maxsplit=1)[0]
    return clean(t) or None


def markers(raw: bytes) -> list[dict]:
    text = raw.decode("utf-8", "replace")
    if "var markers" not in text:
        raise ValueError("politiadefrontiera.ro: `var markers` not found (markup changed?)")
    out = []
    for m in MARKER_RE.finditer(text):
        desc = clean(m.group("desc"))
        wm = re.search(r"Timp de a\S*teptare\s+([^.]*)", desc, re.I)
        try:
            lat, lng = float(m.group("lat")), float(m.group("lng"))
            anchor = {"lat": round(lat, 6), "lon": round(lng, 6), "precision": "source_feed"} \
                if -90 <= lat <= 90 and -180 <= lng <= 180 else None
        except ValueError:
            anchor = None
        status = None if wm else status_text(desc, clean(m.group("title")))
        out.append({"name": clean(m.group("title")), "anchor": anchor,
                    "wait": parse_neighbor_wait(wm.group(1)) if wm else None, "status": status})
    return out


def parse(pages: dict[tuple[int, int], bytes], now: datetime, log=lambda s: print(s, file=sys.stderr)):
    crossings: dict[str, dict] = {}
    obs: list[dict] = []
    unknown: set[str] = set()
    for (vt, dt), raw in sorted(pages.items()):
        vclass, category = VTYPES[vt]
        for mk in markers(raw):
            k = key_of(mk["name"])
            if k in UKRAINE:
                continue
            country = NEIGHBOUR.get(k)
            if not country:
                unknown.add(mk["name"])
                continue
            cid = f"ro-{country.lower()}-{slugify(mk['name'])}"
            c = crossings.get(cid)
            if not c:
                c = crossings[cid] = crossing(cid, "eu_external", "RO", country, mk["name"], anchor=mk["anchor"],
                                              source_id=SOURCE_ID, vehicle_classes=[], local_names={"RO": mk["name"]})
            elif c["anchor"] is None and mk["anchor"]:
                c["anchor"] = mk["anchor"]
            if vclass not in c["vehicle_classes"]:
                c["vehicle_classes"] = sorted(c["vehicle_classes"] + [vclass])
            frm, to = ("RO", country) if dt == 2 else (country, "RO")
            common = dict(crossing_id=cid, source_id=SOURCE_ID, from_country=frm, to_country=to, vehicle_class=vclass,
                          lane_category=category, lane_label_raw=f"{mk['name']} vt={vt} dt={dt}", lanes_open=None,
                          observed_at=None,  # the page publishes no measurement time
                          ingested_at=iso(now), freshness_ttl_min=ttl_of(SOURCE_ID), license_status=license_of(SOURCE_ID))
            if mk["wait"] is not None:
                obs.append(observation(**common, metric_type="wait_minutes", wait_min=mk["wait"], status_raw=None))
            elif mk["status"]:
                obs.append(observation(**common, metric_type="status_only", wait_min=None, status_raw=mk["status"]))
    if unknown:
        log(f"ro_extended: {len(unknown)} crossings with unknown neighbour skipped: {', '.join(sorted(unknown))}")
    return list(crossings.values()), obs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--offline", type=Path, help="folder with ro_traficonline_vt{1,2}_dt{1,2}.html")
    src.add_argument("--fetch", action="store_true", help="4 plain GETs to the live page")
    ap.add_argument("--now")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args(argv)
    now = parse_now(a.now)
    pages = {}
    for vt in VTYPES:
        for dt in (1, 2):
            pages[(vt, dt)] = (a.offline / f"ro_traficonline_vt{vt}_dt{dt}.html").read_bytes() if a.offline \
                else http_get(URL.format(vt=vt, dt=dt), "text/html")
    crossings, obs = parse(pages, now)
    doc = document(crossings, obs, now)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    if a.out:
        a.out.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    print(f"ro_extended: {len(crossings)} crossings, {len(obs)} observations", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
