#!/usr/bin/env python3
"""Validator for universal v2 documents (Python mirror of src/lib/schema-v2.ts) and the Python ↔ Vitest contract.

  python3 scripts/validate_global_v2.py data/global/some.json      # validate a v2 document
  python3 scripts/validate_global_v2.py --contract                  # rebuild in memory and compare with the fixture
  python3 scripts/validate_global_v2.py --write-contract            # after a deliberate format change

The contract (tests/fixtures/global_v2_contract.json) is what the three global adapters produce from
scripts/fixtures/global/ at a fixed time; tests/unit/schema-v2.test.ts parses the same file with Zod, and
tests/fixtures/global_v2_cases.json holds accept/reject cases both validators must agree on.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "adapters_global"))
import cbp_bwt  # noqa: E402
import cbsa_bwt  # noqa: E402
import ro_extended  # noqa: E402
from v2common import (LANE_CATEGORIES_V2, LICENSE_STATUS, METRIC_TYPES, VEHICLE_CLASSES,  # noqa: E402
                      document, parse_now)

FIXTURES = ROOT / "scripts" / "fixtures" / "global"
CONTRACT = ROOT / "tests" / "fixtures" / "global_v2_contract.json"
CONTRACT_NOW = "2026-12-17T11:30:00Z"

ISO2 = re.compile(r"^[A-Z]{2}$")
CROSSING_ID = re.compile(r"^[a-z]{2}-[a-z]{2}-[a-z0-9-]{2,80}$")
SOURCE_ID = re.compile(r"^[a-z0-9_]{2,40}$")
OSM_ID = re.compile(r"^(node|way|relation)/\d{1,15}$")
DT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")
RAW = re.compile(r"^[^<>\x00-\x1f]{1,200}$")
COORD_PRECISION = ("exact_osm", "terminal_center", "unverified")
ANCHOR_PRECISION = ("registry", "source_feed", "unverified")


def _is_int(v, lo, hi) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def _ts(v: str) -> float:
    return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()


def _num(v, lo, hi) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi


def validate_side(s, country: str, where: str) -> list[str]:
    e = []
    if not isinstance(s, dict):
        return [f"{where}: not an object"]
    if s.get("country") != country:
        e.append(f"{where}: country must be {country}")
    if not (isinstance(s.get("name"), str) and 2 <= len(s["name"]) <= 120):
        e.append(f"{where}: name")
    if not (_num(s.get("lat"), -90, 90) and _num(s.get("lon"), -180, 180)):
        e.append(f"{where}: lat/lon")
    if "osm_id" in s and not (isinstance(s["osm_id"], str) and OSM_ID.match(s["osm_id"])):
        e.append(f"{where}: osm_id")
    if s.get("coord_precision") not in COORD_PRECISION:
        e.append(f"{where}: coord_precision")
    if not isinstance(s.get("side_verified"), bool):
        e.append(f"{where}: side_verified")
    if s.get("source") not in ("osm_odbl", "verified"):
        e.append(f"{where}: source")
    return e


def validate_crossing(c) -> list[str]:
    if not isinstance(c, dict):
        return ["crossing: not an object"]
    cid = c.get("id")
    w = f"crossing {cid}"
    e = []
    if not (isinstance(cid, str) and CROSSING_ID.match(cid)):
        e.append(f"{w}: id")
    if not (isinstance(c.get("region"), str) and re.fullmatch(r"[a-z][a-z_]{1,15}", c["region"])):
        e.append(f"{w}: region")
    a, b = c.get("country_a"), c.get("country_b")
    if not (isinstance(a, str) and ISO2.match(a) and isinstance(b, str) and ISO2.match(b)) or a == b:
        e.append(f"{w}: country_a/country_b")
    if not (isinstance(c.get("name"), str) and 2 <= len(c["name"]) <= 160):
        e.append(f"{w}: name")
    an = c.get("anchor", "missing")
    if an == "missing":
        e.append(f"{w}: anchor must be present (null if unknown)")
    elif an is not None and not (isinstance(an, dict) and _num(an.get("lat"), -90, 90) and _num(an.get("lon"), -180, 180)
                                 and an.get("precision") in ANCHOR_PRECISION):
        e.append(f"{w}: anchor")
    for k, country in (("side_a", a), ("side_b", b)):
        if k in c:
            e += validate_side(c[k], country, f"{w} {k}")
    vc = c.get("vehicle_classes")
    if not (isinstance(vc, list) and len(vc) <= 4 and all(v in VEHICLE_CLASSES for v in vc)):
        e.append(f"{w}: vehicle_classes")
    si = c.get("source_ids")
    if not (isinstance(si, list) and si and all(isinstance(x, str) and SOURCE_ID.match(x) for x in si)):
        e.append(f"{w}: source_ids")
    am = c.get("amenities")
    if not (isinstance(am, dict) and isinstance(am.get("duty_free"), list) and len(am["duty_free"]) <= 50):
        e.append(f"{w}: amenities.duty_free")
    else:
        for d in am["duty_free"]:
            if not (isinstance(d, dict) and isinstance(d.get("osm_id"), str) and OSM_ID.match(d["osm_id"])
                    and d.get("source") == "osm_odbl" and isinstance(d.get("verified"), bool)
                    and d.get("side") in ("a", "b", "neutral_zone", "unknown")
                    and _num(d.get("lat"), -90, 90) and _num(d.get("lon"), -180, 180)):
                e.append(f"{w}: duty_free item")
    return e


def validate_observation(o) -> list[str]:
    if not isinstance(o, dict):
        return ["observation: not an object"]
    w = f"observation {o.get('crossing_id')}/{o.get('lane_category')}"
    e = []
    if not isinstance(o.get("crossing_id"), str):
        e.append(f"{w}: crossing_id")
    if not (isinstance(o.get("source_id"), str) and SOURCE_ID.match(o["source_id"])):
        e.append(f"{w}: source_id")
    f, t = o.get("from_country"), o.get("to_country")
    if not (isinstance(f, str) and ISO2.match(f) and isinstance(t, str) and ISO2.match(t)) or f == t:
        e.append(f"{w}: from_country/to_country")
    if o.get("vehicle_class") not in VEHICLE_CLASSES:
        e.append(f"{w}: vehicle_class")
    if o.get("lane_category") not in LANE_CATEGORIES_V2:
        e.append(f"{w}: lane_category")
    for k in ("lane_label_raw", "status_raw"):
        v = o.get(k, "missing")
        if v is not None and not (isinstance(v, str) and RAW.match(v)):
            e.append(f"{w}: {k}")
    m = o.get("metric_type")
    if m not in METRIC_TYPES:
        e.append(f"{w}: metric_type")
    for k, hi in (("wait_min", 43200), ("lanes_open", 200), ("queue_vehicles", 50000)):
        v = o.get(k, "missing")
        if v is not None and not _is_int(v, 0, hi):
            e.append(f"{w}: {k}")
    ing, obs_at = o.get("ingested_at"), o.get("observed_at", "missing")
    if not (isinstance(ing, str) and DT.match(ing)):
        e.append(f"{w}: ingested_at")
    if obs_at is not None and not (isinstance(obs_at, str) and DT.match(obs_at)):
        e.append(f"{w}: observed_at")
    if not _is_int(o.get("freshness_ttl_min"), 5, 1440):
        e.append(f"{w}: freshness_ttl_min")
    if o.get("license_status") not in LICENSE_STATUS:
        e.append(f"{w}: license_status")
    if e:
        return e
    wait = o["wait_min"]
    if m in ("wait_minutes", "wait_upper_bound", "wait_hours") and wait is None:
        e.append(f"{w}: {m} needs wait_min")
    if m == "wait_hours" and wait is not None and wait % 60:
        e.append(f"{w}: wait_hours must be whole hours")
    if m == "queue_vehicles" and o["queue_vehicles"] is None:
        e.append(f"{w}: queue_vehicles metric needs queue_vehicles")
    if m == "status_only" and (wait is not None or o["status_raw"] is None):
        e.append(f"{w}: status_only: no wait_min, status_raw required")
    if obs_at and _ts(obs_at) > _ts(ing) + 600:
        e.append(f"{w}: observed_at is in the future")
    return e


def validate_document(d) -> list[str]:
    if not isinstance(d, dict) or d.get("schema_version") != 2:
        return ["schema_version must be 2"]
    e = []
    if not (isinstance(d.get("generated_at"), str) and DT.match(d["generated_at"])):
        e.append("generated_at")
    cs, os_ = d.get("crossings"), d.get("observations")
    if not isinstance(cs, list) or not isinstance(os_, list):
        return e + ["crossings/observations must be lists"]
    ids = set()
    for c in cs:
        e += validate_crossing(c)
        cid = c.get("id") if isinstance(c, dict) else None
        if cid in ids:
            e.append(f"duplicate crossing id {cid}")
        ids.add(cid)
    for o in os_:
        e += validate_observation(o)
        if isinstance(o, dict) and o.get("crossing_id") not in ids:
            e.append(f"observation for unknown crossing {o.get('crossing_id')}")
    return e


def build_contract() -> dict:
    now = parse_now(CONTRACT_NOW)
    quiet = lambda _s: None  # noqa: E731
    docs = [
        cbp_bwt.run((FIXTURES / "cbp_bwt_sample.xml").read_bytes(), now, as_json=False),
        document(*cbsa_bwt.parse((FIXTURES / "cbsa_bwt_sample.csv").read_bytes(), now), now),
        document(*ro_extended.parse({(vt, dt): (FIXTURES / f"ro_traficonline_vt{vt}_dt{dt}.html").read_bytes()
                                     for vt in (1, 2) for dt in (1, 2)}, now, log=quiet), now),
    ]
    return document([c for d in docs for c in d["crossings"]], [o for d in docs for o in d["observations"]], now)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?", type=Path)
    ap.add_argument("--contract", action="store_true")
    ap.add_argument("--write-contract", action="store_true")
    a = ap.parse_args(argv)
    if a.write_contract or a.contract:
        doc = build_contract()
        errors = validate_document(doc)
        if errors:
            print("\n".join(errors), file=sys.stderr)
            return 1
        text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
        if a.write_contract:
            CONTRACT.write_text(text, encoding="utf-8")
            print(f"wrote {CONTRACT.relative_to(ROOT)}: {len(doc['crossings'])} crossings, {len(doc['observations'])} observations")
            return 0
        same = CONTRACT.exists() and CONTRACT.read_text(encoding="utf-8") == text
        print("contract OK" if same else "contract differs: run --write-contract after a deliberate change")
        return 0 if same else 1
    if not a.file:
        ap.error("give a file, --contract or --write-contract")
    errors = validate_document(json.loads(a.file.read_text(encoding="utf-8")))
    if errors:
        print("\n".join(errors[:50]), file=sys.stderr)
        return 1
    print(f"{a.file}: valid v2 document")
    return 0


if __name__ == "__main__":
    sys.exit(main())
