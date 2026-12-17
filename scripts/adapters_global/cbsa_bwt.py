#!/usr/bin/env python3
"""CBSA Border Wait Times (Canada, Open Government Licence – Canada) → universal v2.

Source: https://www.cbsa-asfc.gc.ca/bwt-taf/bwt-eng.csv (dataset «Current Border Wait Times» on open.canada.ca).
Two flows per office: Travellers (→ passenger) and Commercial (→ truck). Values are text: minutes
(«10 minutes», «1 hour 5 minutes»), or a status («No delay», «Closed», «Temporarily closed», «Not applicable»).
«No delay» stays a status without a number (the CSV gives no figure for it); «Not applicable» = the flow is not
served → no observation. Columns are found by keywords, so a renamed column fails loudly instead of silently.
CBSA measures entry into Canada: from_country = US, to_country = CA. No coordinates in the CSV: anchor is null.

  python3 scripts/adapters_global/cbsa_bwt.py --offline scripts/fixtures/global/cbsa_bwt_sample.csv --now 2026-12-17T11:30:00Z
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from v2common import (clean, crossing, document, http_get, iso, license_of, observation, parse_now,  # noqa: E402
                      slugify, ttl_of)

SOURCE_ID = "ca_cbsa_bwt"
CSV_URL = "https://www.cbsa-asfc.gc.ca/bwt-taf/bwt-eng.csv"
TZ = {"NST": -3.5, "NDT": -2.5, "AST": -4, "ADT": -3, "EST": -5, "EDT": -4, "CST": -6, "CDT": -5,
      "MST": -7, "MDT": -6, "PST": -8, "PDT": -7}
COLUMNS = {  # role → keywords (lower case); the first header containing one of them wins
    "office": ("office", "bureau"),
    "location": ("location", "emplacement"),
    "updated": ("updated", "update", "mis à jour"),
    "travellers": ("travel", "voyageur"),
    "commercial": ("commercial",),
}
NOT_SERVED = ("not applicable", "n/a", "sans objet")
_WAIT_RE = re.compile(r"(\d{1,3})\s*(hours?|hrs?|h|minutes?|mins?|m)\b", re.I)


def find_columns(header: list[str]) -> dict[str, int]:
    low = [h.strip().lower() for h in header]
    out = {}
    for role, keys in COLUMNS.items():
        for i, h in enumerate(low):
            if any(k in h for k in keys):
                out[role] = i
                break
    missing = [r for r in ("office", "travellers", "commercial") if r not in out]
    if missing:
        raise ValueError(f"CBSA CSV: columns not found: {', '.join(missing)} (header: {header})")
    return out


def parse_wait(text: str) -> int | None:
    """«1 hour 5 minutes» → 65, «10 minutes» → 10; None if there is no number with a unit."""
    total, found = 0, False
    for n, unit in _WAIT_RE.findall(text or ""):
        found = True
        total += int(n) * (60 if unit.lower().startswith("h") else 1)
    return total if found and total <= 43200 else None


def parse_updated(text: str) -> str | None:
    m = re.fullmatch(r"\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\s*([A-Z]{3})?\s*", text or "")
    if not m or (m.group(6) and m.group(6) not in TZ):
        return None
    offset = TZ.get(m.group(6) or "", None)
    if offset is None:
        return None  # a time without a zone is ambiguous across Canada's six time zones
    try:
        local = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5)),
                         tzinfo=timezone(timedelta(hours=offset)))
    except ValueError:
        return None
    return iso(local)


def parse(raw: bytes, now: datetime) -> tuple[list[dict], list[dict]]:
    text = raw.decode("utf-8-sig", "replace")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise ValueError("CBSA CSV: empty file")
    col = find_columns(rows[0])
    crossings: dict[str, dict] = {}
    obs: list[dict] = []
    get = lambda row, role: clean(row[col[role]]) if role in col and col[role] < len(row) else ""  # noqa: E731
    for row in rows[1:]:
        office, location = get(row, "office"), get(row, "location")
        if not office:
            continue
        cid = f"ca-us-{slugify(office + ' ' + location)}"[:86].rstrip("-")
        flows = []
        for role, vclass, category in (("travellers", "passenger", "passenger"), ("commercial", "truck", "loaded_truck")):
            value = get(row, role)
            if not value or value.lower() in NOT_SERVED:
                continue
            flows.append(vclass)
            wait = parse_wait(value)
            common = dict(
                crossing_id=cid, source_id=SOURCE_ID, from_country="US", to_country="CA", vehicle_class=vclass,
                lane_category=category, lane_label_raw=f"{rows[0][col[role]].strip()}", lanes_open=None,
                observed_at=parse_updated(get(row, "updated")), ingested_at=iso(now),
                freshness_ttl_min=ttl_of(SOURCE_ID), license_status=license_of(SOURCE_ID),
            )
            if wait is not None:
                obs.append(observation(**common, metric_type="wait_minutes", wait_min=wait, status_raw=value))
            else:
                obs.append(observation(**common, metric_type="status_only", wait_min=None, status_raw=value))
        if cid not in crossings:
            crossings[cid] = crossing(cid, "na", "CA", "US", f"{office} – {location}" if location else office,
                                      anchor=None, source_id=SOURCE_ID, vehicle_classes=sorted(set(flows)))
    return list(crossings.values()), obs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--offline", type=Path)
    src.add_argument("--fetch", action="store_true")
    ap.add_argument("--now")
    ap.add_argument("--out", type=Path)
    a = ap.parse_args(argv)
    now = parse_now(a.now)
    raw = a.offline.read_bytes() if a.offline else http_get(CSV_URL, "text/csv")
    crossings, obs = parse(raw, now)
    doc = document(crossings, obs, now)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    if a.out:
        a.out.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    print(f"cbsa_bwt: {len(crossings)} crossings, {len(obs)} observations", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
