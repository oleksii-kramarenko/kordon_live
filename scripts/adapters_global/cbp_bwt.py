#!/usr/bin/env python3
"""U.S. CBP Border Wait Times → universal v2 (docs/UNIVERSAL_BORDER_SCHEMA.md).

Sources (structure checked 17.12.2026): XML https://bwt.cbp.gov/xml/bwt.xml (primary) and JSON
https://bwt.cbp.gov/api/bwtnew (fallback, same lanes). Every lane type is kept:
commercial standard / FAST, passenger standard / NEXUS-SENTRI / Ready, pedestrian standard / Ready, with lanes_open.
CBP measures entry into the U.S., so from_country = CA or MX, to_country = US. CBP publishes no coordinates:
anchor is null (never guessed).

  python3 scripts/adapters_global/cbp_bwt.py --offline scripts/fixtures/global/cbp_bwt_sample.xml --now 2026-12-17T11:30:00Z
  python3 scripts/adapters_global/cbp_bwt.py --fetch [--json] [--out data/global/cbp_observations.json]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from v2common import (clean, crossing, document, http_get, iso, license_of, observation, parse_now,  # noqa: E402
                      slugify, to_int, ttl_of)

SOURCE_ID = "us_cbp_bwt"
XML_URL = "https://bwt.cbp.gov/xml/bwt.xml"
JSON_URL = "https://bwt.cbp.gov/api/bwtnew"

# (group, lane element) → (vehicle_class, lane_category)
LANES = {
    ("commercial_vehicle_lanes", "standard_lanes"): ("truck", "loaded_truck"),
    ("commercial_vehicle_lanes", "FAST_lanes"): ("truck", "fast_commercial"),
    ("passenger_vehicle_lanes", "standard_lanes"): ("passenger", "passenger"),
    ("passenger_vehicle_lanes", "NEXUS_SENTRI_lanes"): ("passenger", "trusted_traveller"),
    ("passenger_vehicle_lanes", "ready_lanes"): ("passenger", "ready_lane"),
    ("pedestrian_lanes", "standard_lanes"): ("pedestrian", "pedestrian"),
    ("pedestrian_lanes", "ready_lanes"): ("pedestrian", "ready_lane"),
}
BORDER = {"canadian border": "CA", "mexican border": "MX"}
TZ = {"EST": -5, "EDT": -4, "CST": -6, "CDT": -5, "MST": -7, "MDT": -6, "PST": -8, "PDT": -7,
      "AKST": -9, "AKDT": -8, "HST": -10}
_TIME_RE = re.compile(r"(\d{1,2}):(\d{2})\s*([ap])\.?m\.?\s*([A-Z]{3,4})", re.I)


def observed_at(date_text: str, update_time: str) -> str | None:
    """«12/17/2026» + «At 6:00 am EST» → UTC ISO; None when either part is missing or unparseable."""
    m = _TIME_RE.search(update_time or "")
    d = re.fullmatch(r"\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*", date_text or "") or \
        re.fullmatch(r"\s*(\d{4})-(\d{2})-(\d{2})\s*", date_text or "")
    if not m or not d or m.group(4).upper() not in TZ:
        return None
    if "/" in d.group(0):
        month, day, year = int(d.group(1)), int(d.group(2)), int(d.group(3))
    else:
        year, month, day = int(d.group(1)), int(d.group(2)), int(d.group(3))
    hour = int(m.group(1)) % 12 + (12 if m.group(3).lower() == "p" else 0)
    try:
        local = datetime(year, month, day, hour, int(m.group(2)), tzinfo=timezone(timedelta(hours=TZ[m.group(4).upper()])))
    except ValueError:
        return None
    return iso(local)


def lane_observation(port: dict, cid: str, frm: str, key: tuple[str, str], lane: dict, now: datetime) -> dict | None:
    status = clean(lane.get("operational_status"))
    low = status.lower()
    if not status or low in ("n/a", "na"):
        return None  # lane type not offered at this port
    vclass, category = LANES[key]
    delay = to_int(lane.get("delay_minutes"))
    common = dict(
        crossing_id=cid, source_id=SOURCE_ID, from_country=frm, to_country="US", vehicle_class=vclass,
        lane_category=category, lane_label_raw=f"{key[0]} / {key[1]}", lanes_open=to_int(lane.get("lanes_open")),
        observed_at=observed_at(port.get("date", ""), lane.get("update_time", "")), ingested_at=iso(now),
        freshness_ttl_min=ttl_of(SOURCE_ID), license_status=license_of(SOURCE_ID),
    )
    if low in ("delay", "no delay") and delay is not None:
        return observation(**common, metric_type="wait_minutes", wait_min=delay, status_raw=status)
    # «Lanes Closed», «Update Pending», a delay without a number: no figure, only the status.
    return observation(**common, metric_type="status_only", wait_min=None, status_raw=status)


def ports_from_xml(raw: bytes) -> list[dict]:
    root = ET.fromstring(raw)
    if root.tag != "border_wait_time":
        raise ValueError(f"unexpected root <{root.tag}>")
    ports = []
    for p in root.iter("port"):
        d = {c.tag: (c.text or "").strip() for c in p if len(c) == 0}
        for group in ("commercial_vehicle_lanes", "passenger_vehicle_lanes", "pedestrian_lanes"):
            g = p.find(group)
            d[group] = {} if g is None else {
                lane.tag: {f.tag: (f.text or "").strip() for f in lane} for lane in g if len(lane)
            }
        ports.append(d)
    return ports


def ports_from_json(raw: bytes) -> list[dict]:
    data = json.loads(raw)
    if not isinstance(data, list):
        raise ValueError("expected a JSON array of ports")
    return [p for p in data if isinstance(p, dict)]


def parse(ports: list[dict], now: datetime) -> tuple[list[dict], list[dict]]:
    crossings: dict[str, dict] = {}
    obs: list[dict] = []
    for port in ports:
        frm = BORDER.get(clean(port.get("border")).lower())
        number = re.sub(r"\D", "", str(port.get("port_number", "")))
        if not frm or not number:
            continue
        name = clean(port.get("port_name"))
        cross_name = clean(port.get("crossing_name"))
        cid = f"us-{frm.lower()}-{number}-{slugify(cross_name or name)}"[:83].rstrip("-")
        if cid in crossings:
            continue
        classes = sorted({LANES[(g, l)][0] for (g, l) in LANES
                          if clean((port.get(g) or {}).get(l, {}).get("operational_status")).lower() not in ("", "n/a", "na")})
        crossings[cid] = crossing(
            cid, "na", "US", frm, f"{name} – {cross_name}" if cross_name and cross_name != name else name,
            anchor=None, source_id=SOURCE_ID, vehicle_classes=classes, hours=port.get("hours") or None,
        )
        for key in LANES:
            lane = (port.get(key[0]) or {}).get(key[1])
            if isinstance(lane, dict):
                o = lane_observation(port, cid, frm, key, lane, now)
                if o:
                    obs.append(o)
    return list(crossings.values()), obs


def run(raw: bytes, now: datetime, as_json: bool) -> dict:
    ports = ports_from_json(raw) if as_json else ports_from_xml(raw)
    crossings, obs = parse(ports, now)
    return document(crossings, obs, now)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--offline", type=Path, help="saved XML (or JSON with --json)")
    src.add_argument("--fetch", action="store_true", help="one GET to the live feed")
    ap.add_argument("--json", action="store_true", help="use the JSON variant")
    ap.add_argument("--now", help="ingestion time, ISO UTC (tests)")
    ap.add_argument("--out", type=Path, help="write the v2 document here (default: stdout)")
    a = ap.parse_args(argv)
    now = parse_now(a.now)
    as_json = a.json or (a.offline is not None and a.offline.suffix == ".json")
    raw = a.offline.read_bytes() if a.offline else http_get(JSON_URL if a.json else XML_URL,
                                                             "application/json" if a.json else "application/xml")
    doc = run(raw, now, as_json)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    if a.out:
        a.out.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    print(f"cbp_bwt: {len(doc['crossings'])} crossings, {len(doc['observations'])} observations", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
