"""Shared helpers for the global adapters: build v2 crossings / observations (docs/UNIVERSAL_BORDER_SCHEMA.md).

Mirror of src/lib/schema-v2.ts; scripts/validate_global_v2.py checks the same rules. Python stdlib only.
Nothing here touches the Ukrainian production data (src/data/, public/data/live_status.json).
"""
from __future__ import annotations

import json
import re
import unicodedata
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = ROOT / "data" / "global" / "sources_registry.json"
USER_AGENT = "KordonLiveGlobal/1.0 (+https://github.com/oleksii-kramarenko/kordon_live)"
TIMEOUT_S = 20

UA_LANE_CATEGORIES = ("loaded_truck", "empty_truck", "light_cargo", "tanker", "priority_cargo",
                      "bus_regular", "bus_irregular", "passenger", "other")
LANE_CATEGORIES_V2 = UA_LANE_CATEGORIES + ("fast_commercial", "trusted_traveller", "ready_lane", "pedestrian")
VEHICLE_CLASSES = ("passenger", "bus", "truck", "pedestrian")
METRIC_TYPES = ("wait_minutes", "wait_upper_bound", "wait_hours", "queue_vehicles", "status_only")
LICENSE_STATUS = ("open_licence", "public_domain", "public_page", "review_required")


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def parse_now(text: str | None) -> datetime:
    if not text:
        return utcnow()
    return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc)


def clean(text: object) -> str:
    """One plain line: no tags, no control characters, no angle brackets, ≤ 200 chars."""
    s = re.sub(r"<[^>]*>", " ", str(text or ""))
    s = re.sub(r"[\x00-\x1f<>]", " ", s)
    return " ".join(s.split())[:200]


def slugify(text: str) -> str:
    s = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:60] or "x"


def license_of(source_id: str) -> str:
    """license_status from data/global/sources_registry.json (the one place where it is decided)."""
    reg = json.loads(REGISTRY.read_text(encoding="utf-8"))
    for s in reg["sources"]:
        if s["id"] == source_id:
            return s["license_status"]
    raise KeyError(f"{source_id} is not in {REGISTRY.name}")


def ttl_of(source_id: str) -> int:
    reg = json.loads(REGISTRY.read_text(encoding="utf-8"))
    for s in reg["sources"]:
        if s["id"] == source_id:
            return int(s["freshness_ttl_min"])
    raise KeyError(source_id)


def crossing(cid: str, region: str, a: str, b: str, name: str, *, anchor: dict | None, source_id: str,
             vehicle_classes: list[str], local_names: dict | None = None, hours: str | None = None) -> dict:
    out = {
        "id": cid, "region": region, "country_a": a, "country_b": b, "name": clean(name)[:160],
        "anchor": anchor, "vehicle_classes": vehicle_classes, "source_ids": [source_id],
        "amenities": {"duty_free": []},
    }
    if local_names:
        out["local_names"] = {k: clean(v)[:120] for k, v in local_names.items() if clean(v)}
    if hours:
        out["hours"] = clean(hours)[:60]
    return out


def observation(*, crossing_id: str, source_id: str, from_country: str, to_country: str, vehicle_class: str,
                lane_category: str, lane_label_raw: str | None, metric_type: str, wait_min: int | None,
                lanes_open: int | None = None, queue_vehicles: int | None = None, status_raw: str | None = None,
                observed_at: str | None, ingested_at: str, freshness_ttl_min: int, license_status: str) -> dict:
    return {
        "crossing_id": crossing_id, "source_id": source_id,
        "from_country": from_country, "to_country": to_country,
        "vehicle_class": vehicle_class, "lane_category": lane_category,
        "lane_label_raw": clean(lane_label_raw) or None if lane_label_raw is not None else None,
        "metric_type": metric_type, "wait_min": wait_min, "lanes_open": lanes_open,
        "queue_vehicles": queue_vehicles,
        "status_raw": (clean(status_raw) or None) if status_raw is not None else None,
        "observed_at": observed_at, "ingested_at": ingested_at,
        "freshness_ttl_min": freshness_ttl_min, "license_status": license_status,
    }


def document(crossings: list[dict], observations: list[dict], now: datetime) -> dict:
    return {"schema_version": 2, "generated_at": iso(now), "crossings": crossings, "observations": observations}


def http_get(url: str, accept: str) -> bytes:
    """One plain GET (no retries loops, no bot-protection workarounds)."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept})
    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:  # noqa: S310 (fixed https URLs)
        return r.read(5_000_000)


def to_int(text: object) -> int | None:
    m = re.fullmatch(r"\s*(\d{1,5})\s*", str(text if text is not None else ""))
    return int(m.group(1)) if m else None
