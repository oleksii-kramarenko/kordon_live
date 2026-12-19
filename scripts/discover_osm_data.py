#!/usr/bin/env python3
"""Find the exact border posts of both sides of every crossing and Duty Free zones near it in OpenStreetMap.

Nothing is invented: every coordinate comes from real OSM geometry (or from a checkpoint marked "verified" by hand,
which this script never overwrites). Where the two sides cannot be told apart for certain, nothing is applied and the
candidates go to data/drafts/osm_match_review.json for a human to look at; the site then keeps one pin with both names.

Usage:
    python3 scripts/discover_osm_data.py --offline scripts/fixtures/osm/overpass_ua_sample.json   # no network
    python3 scripts/discover_osm_data.py --fetch-ua                # 43 UA checkpoints: pairs → review file, Duty Free
    python3 scripts/discover_osm_data.py --fetch-ua --apply-ua     # …and write side_a / side_b into checkpoints.json
    python3 scripts/discover_osm_data.py --recheck-review          # no network: the review file through today's matcher
    python3 scripts/discover_osm_data.py --fetch-global            # RO-BG, RO-MD, RO-RS, HU-RS, HR-BA, HR-RS, BG-TR,
                                                                   # US-MX, US-CA → data/global/osm_crossings_draft.json
The normal way to run it is GitHub Actions → «Discover OSM border posts» → Run workflow (.github/workflows/discover-osm.yml).

Overpass QL (one query per batch of 2–3 checkpoints): barrier=border_control, amenity=customs, office=customs,
shop=duty_free and name~"duty.?free" within POST_RADIUS_M of each checkpoint, `out tags center geom;` for every element,
followed by the country (admin_level=2 area with ISO3166-1) that contains it (`is_in`). The country decides the side;
when OSM has no country area for an element, explicit tags (addr:country, is_in:country_code, is_in) and the script of
the name (Ukrainian letters vs. Latin) are used, and the evidence is written next to every candidate.

Protection against a struggling Overpass (incident 16.12.2026: the 4th batch of 8 checkpoints × 4 tags failed, a mirror
answered HTTP 200 with text/html, and a Cyrillic User-Agent raised UnicodeEncodeError):
  * batches of at most 3 checkpoints, a random 6–10 s pause between requests;
  * exponential backoff (with jitter) on HTTP 429 / 5xx, timeouts, HTML instead of JSON and fatal «remark» answers;
  * an ASCII-only User-Agent;
  * a response is used only if Content-Type says JSON, the body starts with «{» and it is not a fatal remark without
    elements;
  * every successful batch is cached in data/drafts/osm_cache/ (git-ignored), so a failure on batch 10 keeps batches
    1–9 and the next run fetches only what is missing (--refresh ignores the cache).

Python standard library only. Data © OpenStreetMap contributors, ODbL 1.0.
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import math
import os
import random
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

ROOT = Path(__file__).resolve().parent.parent
CHECKPOINTS = ROOT / "src" / "data" / "checkpoints.json"
AMENITIES = ROOT / "public" / "data" / "osm_amenities.json"
REVIEW = ROOT / "data" / "drafts" / "osm_match_review.json"
CACHE_DIR = ROOT / "data" / "drafts" / "osm_cache"
BACKUP = ROOT / "data" / "drafts" / "checkpoints.backup.json"
GLOBAL_OUT = ROOT / "data" / "global" / "osm_crossings_draft.json"

# Public Overpass instances, tried in turn (attempt n of a batch goes to mirror (batch + n) % len). Incident 17.12.2026:
# overpass-api.de answered 502 / read timeouts for 23 minutes in a row and the job was cancelled by hand, so a single
# endpoint is not enough. OVERPASS_URL (comma-separated) replaces the list.
# Order from the 17.12.2026 runs on GitHub Actions: maps.mail.ru answered, overpass-api.de gave only 502 to the runners.
DEFAULT_OVERPASS_URLS = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
)
OVERPASS_URLS = [u.strip() for u in os.environ.get("OVERPASS_URL", ",".join(DEFAULT_OVERPASS_URLS)).split(",") if u.strip()]
# ASCII only: a Cyrillic character in a header raises UnicodeEncodeError in http.client.
USER_AGENT = "KordonLiveOSMDiscovery/1.0 (+https://github.com/oleksii-kramarenko/kordon_live)"
HTTP_TIMEOUT_S = 75       # a little over the server-side [timeout:]: a hung mirror is dropped, not waited on
QUERY_TIMEOUT_S = 60
MAX_BATCH = 3
DEFAULT_BATCH = 1         # one checkpoint per request: a 2-checkpoint batch around Chop / Krakivets timed out
PAUSE_S = (4.0, 7.0)
MAX_ATTEMPTS = 4
BACKOFF_BASE_S = 5.0
# Whole run: past this, the remaining batches are not requested (they go to «missing», the run ends normally, the
# results so far and the cache are kept). Lower than the job's timeout-minutes, so a run is never killed half-way.
TIME_BUDGET_S = int(os.environ.get("OSM_TIME_BUDGET_S", "2400"))
RETRY_STATUS = (429, 500, 502, 503, 504)

POST_RADIUS_M = 3500       # search radius around each checkpoint for posts and Duty Free
DUTY_FREE_RADIUS_M = 2500  # a Duty Free zone counts only this close to a post (or to the checkpoint)
PAIR_MIN_M = 15            # closer: the «two sides» are one point
PAIR_REVIEW_M = 6000       # farther: probably two different crossings → human review
CLUSTER_SPLIT_M = 1000     # two posts of the same side farther apart than this → separate clusters
CLUSTER_DOMINANCE = 2.0    # the nearest cluster wins only if the next one is at least this many times farther…
CLUSTER_NEAR_M = 1500      # …and it is itself this close to the checkpoint; otherwise → review
PAIR_MIDPOINT_MAX_M = 3000 # the midpoint of a pair must lie this close to the checkpoint
DUTY_FREE_SIDE_M = 400     # a Duty Free without country evidence takes the side of a post this close (labelled)

COUNTRY_OF_CORRIDOR = {"ua-pl": "PL", "ua-sk": "SK", "ua-hu": "HU", "ua-ro": "RO", "ua-md": "MD"}
# Language tags that hint at a side (in addition to explicit country tags).
NAME_LANG = {"UA": "uk", "PL": "pl", "SK": "sk", "HU": "hu", "RO": "ro", "MD": "ro", "RS": "sr", "BG": "bg", "HR": "hr",
             "BA": "bs", "TR": "tr", "US": "en", "CA": "en", "MX": "es"}
UA_LETTERS = re.compile(r"[іїєґІЇЄҐ]")
CYRILLIC = re.compile(r"[А-Яа-яЁё]")

# Global pairs: coarse search boxes (south, west, north, east) along each border section. These are search areas, not
# crossing coordinates; every crossing in the draft comes from OSM elements found inside them.
GLOBAL_PAIRS: dict[str, list[tuple[float, float, float, float]]] = {
    "RO-BG": [(43.60, 22.30, 44.30, 25.50), (43.60, 25.50, 44.30, 28.60)],
    "RO-MD": [(45.40, 26.60, 48.30, 28.30)],
    "RO-RS": [(44.30, 20.20, 46.20, 22.70)],
    "HU-RS": [(45.90, 19.00, 46.25, 20.30)],
    "HR-BA": [(44.70, 15.70, 45.30, 19.10), (42.50, 16.90, 44.70, 18.60)],
    "HR-RS": [(44.80, 18.90, 45.95, 19.50)],
    "BG-TR": [(41.60, 26.30, 42.10, 28.10)],
    "US-MX": [(32.40, -117.20, 32.80, -114.40), (31.30, -114.90, 32.80, -108.20), (29.00, -108.20, 31.90, -104.30),
              (25.80, -104.30, 29.90, -97.10)],
    "US-CA": [(48.90, -123.40, 49.10, -110.00), (48.90, -110.00, 49.10, -95.10), (44.90, -95.10, 49.10, -82.40),
              (42.00, -83.60, 45.10, -74.60), (45.00, -74.60, 47.50, -66.90)],
}


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Distance in metres between (lat, lon) points."""
    r = 6371000.0
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def clean(s: Any, limit: int = 120) -> str | None:
    if not isinstance(s, str):
        return None
    t = re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f<>]", " ", s)).strip()[:limit]
    return t or None


# --------------------------------------------------------------------------------------------------
# Overpass: queries, transport, response checks, cache
# --------------------------------------------------------------------------------------------------

TAG_FILTERS = ('["barrier"="border_control"]', '["amenity"="customs"]', '["office"="customs"]', '["shop"="duty_free"]',
               '["name"~"duty.?free",i]')


def ua_query(anchors: list[tuple[float, float]], radius: int = POST_RADIUS_M) -> str:
    """One query for a batch of checkpoints: every element with its geometry, then the countries that contain it.

    Incident 17.12.2026 (68 requests, 3 mirrors, all 502 / 504 / timeouts): `nwr(around:…)["name"~"duty.?free",i]`
    makes Overpass walk the global index of every «name» tag, so the query timed out on every server. Now each
    checkpoint takes ONE spatial set (`nwr(around:…)`), and all tag filters — the regex included — run on that small
    set only."""
    parts = []
    for i, (lat, lon) in enumerate(anchors):
        parts.append(f"nwr(around:{radius},{lat:.6f},{lon:.6f})->.a{i};")
        parts.append("(" + " ".join(f"nwr.a{i}{f};" for f in TAG_FILTERS) + f")->.k{i};")
    union = "(" + " ".join(f".k{i};" for i in range(len(anchors))) + ")->.c;"
    return _wrap_sets(parts, union)


def _wrap_sets(parts: list[str], union: str) -> str:
    return (
        f"[out:json][timeout:{QUERY_TIMEOUT_S}];\n" + "\n".join(parts) + "\n" + union + "\n"
        "foreach.c(\n"
        "  out tags center geom;\n"
        "  (._;>;)->.n;\n"
        "  .n is_in;\n"
        '  area._["admin_level"="2"]["ISO3166-1"];\n'
        "  out tags;\n"
        ");\n"
    )


def bbox_query(bbox: tuple[float, float, float, float]) -> str:
    s, w, n, e = bbox
    parts = [f"  nwr{f}({s:.4f},{w:.4f},{n:.4f},{e:.4f});" for f in TAG_FILTERS[:3]]
    return _wrap(parts)


def _wrap(parts: list[str]) -> str:
    return (
        f"[out:json][timeout:{QUERY_TIMEOUT_S}];\n(\n" + "\n".join(parts) + "\n)->.c;\n"
        "foreach.c(\n"
        "  out tags center geom;\n"
        "  (._;>;)->.n;\n"
        "  .n is_in;\n"
        '  area._["admin_level"="2"]["ISO3166-1"];\n'
        "  out tags;\n"
        ");\n"
    )


class OverpassError(Exception):
    """A response that cannot be used (HTML, broken JSON, fatal remark, HTTP error)."""

    def __init__(self, msg: str, retryable: bool = True):
        super().__init__(msg)
        self.retryable = retryable


FATAL_REMARK = re.compile(r"runtime error|timed out|out of memory|query run out|rate_limited", re.I)


def check_response(raw: bytes, content_type: str | None) -> dict:
    """Parsed Overpass JSON, or OverpassError: Content-Type must be JSON, the body must start with «{», and a fatal
    «remark» (timeout, out of memory) without elements is a failure, not an empty result."""
    ct = (content_type or "").lower()
    head = raw.lstrip()[:1]
    if "json" not in ct or head != b"{":
        kind = "HTML" if b"<html" in raw[:500].lower() or "html" in ct else f"content-type {ct or 'none'}"
        raise OverpassError(f"not JSON ({kind})")
    try:
        doc = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        raise OverpassError(f"broken JSON: {e}") from e
    if not isinstance(doc, dict) or not isinstance(doc.get("elements"), list):
        raise OverpassError("no elements array")
    remark = str(doc.get("remark") or "")
    if remark and FATAL_REMARK.search(remark) and not doc["elements"]:
        raise OverpassError(f"fatal remark: {remark[:160]}")
    return doc


Fetcher = Callable[[str, str], tuple[bytes, str | None]]


def http_fetch(url: str, query: str) -> tuple[bytes, str | None]:
    data = urllib.parse.urlencode({"data": query}).encode("ascii")
    req = urllib.request.Request(url, data=data, headers={
        "User-Agent": USER_AGENT, "Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded",
    })
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as r:
            return r.read(), r.headers.get("Content-Type")
    except urllib.error.HTTPError as e:
        raise OverpassError(f"HTTP {e.code}", retryable=e.code in RETRY_STATUS) from e
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
        raise OverpassError(f"network: {type(e).__name__}: {e}") from e


@dataclass
class Runner:
    fetch: Fetcher = http_fetch
    sleep: Callable[[float], None] = time.sleep
    cache_dir: Path | None = CACHE_DIR
    refresh: bool = False
    pause: tuple[float, float] = PAUSE_S
    attempts: int = MAX_ATTEMPTS
    requests: int = 0
    failed: list[str] = field(default_factory=list)
    budget_s: float = TIME_BUDGET_S
    clock: Callable[[], float] = time.monotonic
    started: float | None = None
    batches_run: int = 0
    over_budget: bool = False

    def out_of_time(self) -> bool:
        if self.started is None:
            self.started = self.clock()
        if not self.over_budget and self.clock() - self.started > self.budget_s:
            self.over_budget = True
            log(f"  time budget of {self.budget_s:.0f} s spent: remaining batches are skipped (run again to finish)")
        return self.over_budget

    def cache_path(self, tag: str, query: str) -> Path | None:
        if not self.cache_dir:
            return None
        return self.cache_dir / f"{tag}_{hashlib.sha1(query.encode()).hexdigest()[:16]}.json"

    def run(self, tag: str, query: str) -> dict | None:
        """Response of one batch: from the cache, else from Overpass with backoff. None when every attempt failed."""
        cp = self.cache_path(tag, query)
        if cp and cp.exists() and not self.refresh:
            try:
                return check_response(cp.read_bytes(), "application/json")
            except OverpassError:
                log(f"  cache {cp.name} unusable, fetching again")
        if self.out_of_time():
            self.failed.append(f"{tag}: time budget")
            return None
        if self.requests:
            self.sleep(random.uniform(*self.pause))
        last = ""
        offset = self.batches_run
        self.batches_run += 1
        for attempt in range(self.attempts):
            if attempt and self.out_of_time():
                break
            url = OVERPASS_URLS[(offset + attempt) % len(OVERPASS_URLS)]
            self.requests += 1
            try:
                raw, ct = self.fetch(url, query)
                doc = check_response(raw, ct)
            except OverpassError as e:
                last = str(e)
                log(f"  {tag}: attempt {attempt + 1}/{self.attempts} failed ({urllib.parse.urlsplit(url).hostname}): {e}")
                if not e.retryable or attempt + 1 == self.attempts:
                    break
                self.sleep(BACKOFF_BASE_S * (2 ** attempt) + random.uniform(0, 3))
                continue
            if cp:
                write_atomic(cp, json.dumps(doc, ensure_ascii=False))
            return doc
        self.failed.append(f"{tag}: {last}")
        return None


# --------------------------------------------------------------------------------------------------
# Elements → candidates
# --------------------------------------------------------------------------------------------------


@dataclass
class Candidate:
    osm_id: str          # "node/123"
    kind: str            # "post" | "duty_free"
    tags: dict[str, str]
    lat: float
    lon: float
    precision: str       # exact_osm (node) | terminal_center (way / relation centre)
    countries: set[str] = field(default_factory=set)  # ISO codes of the admin_level=2 areas containing it
    geometry: dict | None = None

    @property
    def name(self) -> str | None:
        return clean(self.tags.get("name"))


def element_kind(tags: dict[str, str]) -> str | None:
    if tags.get("barrier") == "border_control" or tags.get("amenity") == "customs" or tags.get("office") == "customs":
        return "post"
    if tags.get("shop") == "duty_free" or re.search(r"duty.?free", tags.get("name", ""), re.I):
        return "duty_free"
    return None


def _ring_from_geom(geom: Any) -> list[list[float]] | None:
    if not isinstance(geom, list) or len(geom) < 4:
        return None
    pts = []
    for p in geom:
        if not isinstance(p, dict) or not isinstance(p.get("lat"), (int, float)) or not isinstance(p.get("lon"), (int, float)):
            return None
        pts.append([round(float(p["lon"]), 7), round(float(p["lat"]), 7)])
    return pts


def _closed(ring: list[list[float]]) -> bool:
    return len(ring) >= 4 and ring[0] == ring[-1]


def stitch_rings(segments: list[list[list[float]]]) -> list[list[list[float]]]:
    """Join open way segments of a multipolygon relation into closed rings (end-to-start matching)."""
    rings: list[list[list[float]]] = []
    pool = [s for s in segments if s]
    while pool:
        ring = list(pool.pop(0))
        changed = True
        while not _closed(ring) and changed:
            changed = False
            for i, seg in enumerate(pool):
                if seg[0] == ring[-1]:
                    ring += seg[1:]
                elif seg[-1] == ring[-1]:
                    ring += list(reversed(seg))[1:]
                elif seg[-1] == ring[0]:
                    ring = seg[:-1] + ring
                elif seg[0] == ring[0]:
                    ring = list(reversed(seg))[:-1] + ring
                else:
                    continue
                pool.pop(i)
                changed = True
                break
        if _closed(ring):
            rings.append(ring)
    return rings


def polygon_of(el: dict) -> dict | None:
    """GeoJSON Polygon / MultiPolygon of a closed way or a multipolygon relation; None for points and open ways."""
    if el.get("type") == "way":
        ring = _ring_from_geom(el.get("geometry"))
        return {"type": "Polygon", "coordinates": [ring]} if ring and _closed(ring) else None
    if el.get("type") == "relation":
        outers, inners = [], []
        for m in el.get("members") or []:
            if m.get("type") != "way":
                continue
            geom = m.get("geometry")
            ring = [[round(float(p["lon"]), 7), round(float(p["lat"]), 7)] for p in geom
                    if isinstance(p, dict) and isinstance(p.get("lat"), (int, float)) and isinstance(p.get("lon"), (int, float))] \
                if isinstance(geom, list) else []
            if len(ring) >= 2:
                (inners if m.get("role") == "inner" else outers).append(ring)
        outer_rings = stitch_rings(outers)
        if not outer_rings:
            return None
        inner_rings = stitch_rings(inners)
        polys = [[r] for r in outer_rings]
        for hole in inner_rings:
            for poly in polys:
                if point_in_ring(hole[0], poly[0]):
                    poly.append(hole)
                    break
        if len(polys) == 1:
            return {"type": "Polygon", "coordinates": polys[0]}
        return {"type": "MultiPolygon", "coordinates": polys}
    return None


def point_in_ring(pt: list[float], ring: list[list[float]]) -> bool:
    x, y = pt
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-12) + x1:
            inside = not inside
    return inside


def centre_of(el: dict, geometry: dict | None) -> tuple[float, float] | None:
    if el.get("type") == "node" and isinstance(el.get("lat"), (int, float)):
        return float(el["lat"]), float(el["lon"])
    c = el.get("center")
    if isinstance(c, dict) and isinstance(c.get("lat"), (int, float)):
        return float(c["lat"]), float(c["lon"])
    pts: list[list[float]] = []
    if geometry:
        rings = geometry["coordinates"] if geometry["type"] == "Polygon" else [p[0] for p in geometry["coordinates"]]
        for ring in (rings[:1] if geometry["type"] == "Polygon" else rings):
            pts += ring[:-1]
    elif isinstance(el.get("geometry"), list):
        pts = [[p["lon"], p["lat"]] for p in el["geometry"] if isinstance(p, dict) and "lat" in p]
    elif isinstance(el.get("bounds"), dict):
        b = el["bounds"]
        return (b["minlat"] + b["maxlat"]) / 2, (b["minlon"] + b["maxlon"]) / 2
    if not pts:
        return None
    return sum(p[1] for p in pts) / len(pts), sum(p[0] for p in pts) / len(pts)


def parse_elements(doc: dict) -> list[Candidate]:
    """Overpass output (element, then the areas containing it, element, areas, …) → candidates with countries."""
    out: dict[str, Candidate] = {}
    current: Candidate | None = None
    for el in doc.get("elements", []):
        t = el.get("type")
        if t == "area":
            code = (el.get("tags") or {}).get("ISO3166-1")
            if current is not None and isinstance(code, str) and re.fullmatch(r"[A-Z]{2}", code):
                current.countries.add(code)
            continue
        if t not in ("node", "way", "relation") or not isinstance(el.get("id"), int):
            current = None
            continue
        tags = {k: str(v) for k, v in (el.get("tags") or {}).items()}
        kind = element_kind(tags)
        if not kind:
            current = None
            continue
        geometry = polygon_of(el) if kind == "duty_free" else None
        centre = centre_of(el, geometry)
        if not centre:
            current = None
            continue
        oid = f"{t}/{el['id']}"
        if oid in out:
            current = out[oid]
            continue
        current = Candidate(osm_id=oid, kind=kind, tags=tags, lat=round(centre[0], 7), lon=round(centre[1], 7),
                            precision="exact_osm" if t == "node" else "terminal_center", geometry=geometry)
        out[oid] = current
    return list(out.values())


# Letters that only (or almost only) one of the languages around the UA border uses. A name with them says which side
# of the border it was written on. Romanian is also the state language of Moldova, so «ro» letters mean RO or MD.
LANG_LETTERS: dict[str, re.Pattern[str]] = {
    "uk": UA_LETTERS,
    "pl": re.compile(r"[ąćęłńśźżĄĆĘŁŃŚŹŻ]"),
    "sk": re.compile(r"[ľĺŕťďňôäĽĹŔŤĎŇÔÄ]"),
    "hu": re.compile(r"[őűŐŰ]"),
    "ro": re.compile(r"[ăâîșțşţĂÂÎȘȚŞŢ]"),
}
# Border-post words. Ukrainian wording → UA; the neighbour's language → that neighbour.
LANG_WORDS: dict[str, re.Pattern[str]] = {
    "uk": re.compile(r"пункт пропуску|митн[иі]|прикордонн|державн\w* кордон", re.I),
    "pl": re.compile(r"przej[sś]cie graniczne|granic|placówka|stra[zż] graniczn|urz[aą]d celny|odprawa", re.I),
    "sk": re.compile(r"hrani[cč]n|colnic|colný|priechod", re.I),
    "hu": re.compile(r"határ|átkelő|vámhivatal|vám\b", re.I),
    "ro": re.compile(r"vam[aă]|punct(ul)? de trecere|frontier|poli[tț]ia de frontier[aă]|biroul vamal", re.I),
}
COUNTRY_LANGS = {"UA": ("uk",), "PL": ("pl",), "SK": ("sk",), "HU": ("hu",), "RO": ("ro",), "MD": ("ro",)}
COUNTRY_WORDS = {"UA": r"ukrain|україн", "PL": r"pol(and|ska)", "SK": r"slovak", "HU": r"hungar|magyar",
                 "RO": r"romani", "MD": r"moldov"}

# Ukrainian → Latin (the national 2010 transliteration), only to compare a Latin post name with a Ukrainian place.
_TRANSLIT = {"а": "a", "б": "b", "в": "v", "г": "h", "ґ": "g", "д": "d", "е": "e", "є": "ie", "ж": "zh", "з": "z",
             "и": "y", "і": "i", "ї": "i", "й": "i", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p",
             "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh",
             "щ": "shch", "ь": "", "ю": "iu", "я": "ia", "'": "", "’": "", "ʼ": ""}


def fold(text: str) -> str:
    """Lower-case ASCII skeleton of a place name: Ukrainian transliterated, diacritics dropped, only letters kept."""
    import unicodedata

    t = "".join(_TRANSLIT.get(ch, ch) for ch in text.lower())
    t = unicodedata.normalize("NFKD", t.replace("ł", "l"))
    return re.sub(r"[^a-z]", "", "".join(ch for ch in t if not unicodedata.combining(ch)))


def place_stems(name: str | None) -> list[str]:
    """Folded words (≥ 4 letters) of a place name: «Рава-Руська» → ['rava', 'ruska']."""
    if not name:
        return []
    return [w for w in (fold(x) for x in re.split(r"[\s\-–—/()]+", name)) if len(w) >= 4]


def name_place_side(c: Candidate, home: str, neighbor: str, places: dict[str, list[str]] | None) -> str | None:
    """The side whose place name (and only that one) occurs in the candidate's names."""
    if not places:
        return None
    names = " ".join(v for k, v in c.tags.items() if k == "name" or k.startswith(("name:", "official_name", "alt_name")))
    words = place_stems(names)
    if not words:
        return None

    def found(stem: str) -> bool:  # «krakivets» ≈ «krakovets» (Russian-style spelling): ratio ≥ 0.8
        return any(stem in w or difflib.SequenceMatcher(None, stem, w).ratio() >= 0.8 for w in words)

    hits = {side for side in (home, neighbor) if any(found(stem) for stem in places.get(side, []))}
    return next(iter(hits)) if len(hits) == 1 else None


def side_country(c: Candidate, home: str, neighbor: str,
                 places: dict[str, list[str]] | None = None) -> tuple[str | None, str]:
    """(country, evidence) of a candidate among {home, neighbor}; (None, why) when it cannot be told for certain.

    Evidence, strongest first: the OSM country area that contains it; explicit country tags; the script / letters /
    border-post words of its name (Ukrainian letters → UA, Polish ł/ż, Slovak ľ/ť, Hungarian ő/ű, Romanian ș/ț → that
    neighbour); the place name of exactly one side in its names (transliteration-tolerant: «Krakovets» = «Краківець»);
    finally a name:<lang> tag of one side only. Conflicting signals → no answer.

    An element inside BOTH country areas (the admin polygons overlap along the line, common at UA-MD / UA-PL) is decided
    only by the strong evidence — country tags, letters / border-post words of its name, the place name of one side
    (review of 17.12.2026: «Punctul de trecere a frontierei „Larga - Kelmențî“» is the Moldovan post); the weak hints
    (script alone, a lone name:<lang> tag) never decide it, and an unnamed one stays unknown."""
    pair = {home, neighbor}
    hits = c.countries & pair
    if len(hits) == 1:
        return next(iter(hits)), "osm_area"
    if len(hits) == 2:
        side, why = _strong_evidence(c, home, neighbor, places)
        return (side, f"inside both country areas; {why}") if side else (None, "inside both country areas")
    # Same order as before the «both areas» rule: tags, name letters / words, Cyrillic script, place name, Latin script.
    side, why = _strong_evidence(c, home, neighbor, None)
    if side:
        return side, why
    conflict = why == "conflicting name evidence"
    t = c.tags
    name = t.get("name", "")
    # Cyrillic without Ukrainian-only letters: UA for Latin-script neighbours; not for MD, where Russian names occur.
    if home == "UA" and not conflict and CYRILLIC.search(name) and neighbor != "MD":
        return "UA", "name script (Cyrillic)"
    place = name_place_side(c, home, neighbor, places)
    if place:
        return place, "place name"
    if home == "UA" and not conflict and name and not CYRILLIC.search(name) and neighbor in ("PL", "SK", "HU", "RO", "MD"):
        return neighbor, "name script (Latin)"
    lang_home, lang_nb = f"name:{NAME_LANG.get(home, '')}", f"name:{NAME_LANG.get(neighbor, '')}"
    if lang_home in t and lang_nb not in t:
        return home, f"tag {lang_home} only"
    if lang_nb in t and lang_home not in t:
        return neighbor, f"tag {lang_nb} only"
    return None, why


def _strong_evidence(c: Candidate, home: str, neighbor: str,
                     places: dict[str, list[str]] | None) -> tuple[str | None, str]:
    """Country tags, then letters / border-post words of the name, then (with `places`) the place name of one side."""
    pair = {home, neighbor}
    t = c.tags
    for key in ("addr:country", "is_in:country_code", "ISO3166-1"):
        v = t.get(key, "").upper()
        if v in pair:
            return v, f"tag {key}"
    is_in = t.get("is_in", "") + " " + t.get("is_in:country", "")
    named = [code for code in pair if re.search(COUNTRY_WORDS.get(code, r"$^"), is_in, re.I)]
    if len(named) == 1:
        return named[0], "tag is_in"
    name = t.get("name", "")
    # Letters and words of the name's language. Romanian letters fit both RO and MD, which is fine: never a pair.
    votes: dict[str, str] = {}
    for side in (home, neighbor):
        for lang in COUNTRY_LANGS.get(side, ()):
            if LANG_LETTERS[lang].search(name):
                votes.setdefault(side, f"name letters ({lang})")
            elif LANG_WORDS[lang].search(name):
                votes.setdefault(side, f"name words ({lang})")
    if len(votes) == 1:
        side, why = next(iter(votes.items()))
        return side, why
    if len(votes) > 1:
        return None, "conflicting name evidence"
    place = name_place_side(c, home, neighbor, places)
    if place:
        return place, "place name"
    return None, "no country evidence"


def checkpoint_places(cp: dict) -> dict[str, list[str]]:
    """Place-name stems of both sides of a UA checkpoint, for name_place_side()."""
    nb = COUNTRY_OF_CORRIDOR[cp["corridor_slug"]]
    ua = place_stems(cp.get("name_ua")) + place_stems(str(cp.get("name_en") or "").split(" - ")[0])
    other = place_stems(cp.get("name_neighbor")) + place_stems(cp.get("name_neighbor_ua"))
    shared = set(ua) & set(other)  # e.g. Tysa / Tisa: a name of both sides proves nothing
    return {"UA": [w for w in ua if w not in shared], nb: sorted(set(other) - shared)}


# --------------------------------------------------------------------------------------------------
# Matching: two sides of one checkpoint
# --------------------------------------------------------------------------------------------------


def _cand_json(c: Candidate, anchor: tuple[float, float], country: str | None, evidence: str) -> dict:
    return {"osm_id": c.osm_id, "kind": c.kind, "name": c.name, "country": country, "evidence": evidence,
            "lat": c.lat, "lon": c.lon, "distance_to_anchor_m": round(haversine_m(anchor, (c.lat, c.lon)))}


def _rank(c: Candidate, anchor: tuple[float, float]) -> tuple[int, float]:
    return (0 if c.tags.get("barrier") == "border_control" else 1, haversine_m(anchor, (c.lat, c.lon)))


def side_json(c: Candidate, display_name: str) -> dict:
    s = {"name": display_name, "lat": c.lat, "lon": c.lon, "osm_id": c.osm_id, "coord_precision": c.precision,
         "side_verified": False, "source": "osm_odbl"}
    local = c.name
    if local and local != display_name:
        s["local_name"] = local
    return s


# Posts of railway, river or pedestrian-only crossings near a road checkpoint (Chop: road «Тиса» and the railway
# station 2 km away) are not the road post. Matched on tags and on the word in UA / PL / SK / HU / RO / EN.
NOT_ROAD = re.compile(r"залізни|railway|kolej|železni|vasút|feroviar|cfr\b|пішохід|pedestrian|piesz|gyalog|pietonal", re.I)


def is_road_post(c: Candidate) -> bool:
    t = c.tags
    if t.get("railway") or t.get("public_transport") == "station" or t.get("foot") == "designated" and not t.get("motor_vehicle"):
        return False
    return not NOT_ROAD.search(" ".join(v for k, v in t.items() if k == "name" or k.startswith("name:")))


def split_clusters(posts: list[Candidate], within_m: float = CLUSTER_SPLIT_M) -> list[list[Candidate]]:
    return cluster(posts, within_m)


def pick_side(posts: list[Candidate], anchor: tuple[float, float]) -> tuple[Candidate | None, str]:
    """Best post of one side: the nearest cluster when it clearly dominates, else (None, reason)."""
    groups = split_clusters(posts)
    if len(groups) > 1:
        dist = sorted((min(haversine_m(anchor, (c.lat, c.lon)) for c in g), i) for i, g in enumerate(groups))
        (d0, i0), (d1, _i1) = dist[0], dist[1]
        if d0 > CLUSTER_NEAR_M or d1 < CLUSTER_DOMINANCE * max(d0, 1.0):
            return None, (f"several posts more than {CLUSTER_SPLIT_M} m apart (possibly two crossings: "
                          f"{round(d0)} m and {round(d1)} m from the checkpoint)")
        posts = groups[i0]
    return min(posts, key=lambda c: _rank(c, anchor)), ""


def match_checkpoint(cp: dict, cands: list[Candidate], radius: int = POST_RADIUS_M) -> tuple[dict | None, dict | None]:
    """(pair, review): pair = {side_a, side_b, side_pair_distance_m} only when the sides split unambiguously;
    otherwise review = {slug, reason, candidates}. Never both.

    1. posts (border_control / customs) within `radius`, minus railway / pedestrian posts;
    2. the country of each (side_country: OSM area, tags, letters and words of the name, place names of the sides);
    3. per side, the cluster nearest to the checkpoint — only when it clearly dominates (CLUSTER_DOMINANCE);
    4. the pair must be PAIR_MIN_M…PAIR_REVIEW_M apart and its midpoint within PAIR_MIDPOINT_MAX_M of the checkpoint."""
    anchor = (cp["lat"], cp["lon"])
    home, neighbor = "UA", COUNTRY_OF_CORRIDOR[cp["corridor_slug"]]
    places = checkpoint_places(cp)
    near = [c for c in cands if c.kind == "post" and haversine_m(anchor, (c.lat, c.lon)) <= radius]
    posts = [c for c in near if is_road_post(c)]
    by_side: dict[str, list[Candidate]] = {home: [], neighbor: []}
    listed = []
    unknown = 0
    for c in near:
        country, ev = side_country(c, home, neighbor, places)
        if c not in posts:
            listed.append(_cand_json(c, anchor, country, ev) | {"skipped": "not a road post"})
            continue
        listed.append(_cand_json(c, anchor, country, ev))
        if country in by_side:
            by_side[country].append(c)
        else:
            unknown += 1

    def review(reason: str) -> tuple[None, dict]:
        return None, {"slug": cp["slug"], "title": cp.get("title_ua"), "reason": reason,
                      "anchor": {"lat": cp["lat"], "lon": cp["lon"]}, "candidates": listed}

    if not posts:
        return review("no border_control / customs element in OSM near the checkpoint")
    if not by_side[home] or not by_side[neighbor]:
        missing = home if not by_side[home] else neighbor
        return review(f"no post with certain country {missing} ({unknown} without country evidence)")
    chosen: dict[str, Candidate] = {}
    for side, lst in by_side.items():
        best, why = pick_side(lst, anchor)
        if best is None:
            return review(f"{side}: {why}")
        chosen[side] = best
    a, b = chosen[home], chosen[neighbor]
    dist = round(haversine_m((a.lat, a.lon), (b.lat, b.lon)))
    if dist < PAIR_MIN_M:
        return review(f"the two sides are {dist} m apart (one point twice?)")
    if dist > PAIR_REVIEW_M:
        return review(f"the two sides are {dist} m apart (more than {PAIR_REVIEW_M} m)")
    mid = ((a.lat + b.lat) / 2, (a.lon + b.lon) / 2)
    mid_d = round(haversine_m(anchor, mid))
    if mid_d > PAIR_MIDPOINT_MAX_M:
        return review(f"the pair's midpoint is {mid_d} m from the checkpoint (more than {PAIR_MIDPOINT_MAX_M} m)")
    return {
        "slug": cp["slug"],
        "side_a": side_json(a, cp["name_ua"]),
        "side_b": side_json(b, cp["name_neighbor"]),
        "side_pair_distance_m": dist,
        "evidence": {"side_a": side_country(a, home, neighbor, places)[1],
                     "side_b": side_country(b, home, neighbor, places)[1]},
    }, None


def duty_free_for(cp: dict, cands: list[Candidate], pair: dict | None, radius: int = DUTY_FREE_RADIUS_M) -> list[dict]:
    """Duty Free zones (shop=duty_free or «duty free» in the name) within `radius` of the checkpoint or of one of its
    posts. Side: country evidence of the element; without it, the side of a post within DUTY_FREE_SIDE_M (labelled
    «nearest post»); otherwise «unknown». distance_m = to the nearest anchor (dedupe_amenities keeps the nearest
    checkpoint when two are in range)."""
    anchors: list[tuple[tuple[float, float], str | None]] = [((cp["lat"], cp["lon"]), None)]
    home, neighbor = "UA", COUNTRY_OF_CORRIDOR[cp["corridor_slug"]]
    if pair:
        anchors += [((pair["side_a"]["lat"], pair["side_a"]["lon"]), home),
                    ((pair["side_b"]["lat"], pair["side_b"]["lon"]), neighbor)]
    places = checkpoint_places(cp)
    out = []
    for c in cands:
        if c.kind != "duty_free":
            continue
        dists = [(haversine_m(x, (c.lat, c.lon)), side) for x, side in anchors]
        nearest = min(d for d, _ in dists)
        if nearest > radius:
            continue
        country, ev = side_country(c, home, neighbor, places)
        if country is None:
            post = min(((d, side) for d, side in dists if side), default=None)
            if post and post[0] <= DUTY_FREE_SIDE_M:
                country, ev = post[1], f"nearest post ({round(post[0])} m)"
        item: dict[str, Any] = {
            "id": f"df-{c.osm_id.replace('/', '-')}",
            "checkpoint_slug": cp["slug"],
            "kind": "duty_free",
            "side": "ua" if country == home else "neighbor" if country == neighbor else "unknown",
            "side_evidence": clean(ev, 60) or "none",
            "distance_m": round(nearest),
            "lat": c.lat,
            "lon": c.lon,
            "osm_id": c.osm_id,
            "source": "osm_odbl",
            "verified": False,
        }
        for key, tag in (("name", "name"), ("operator", "operator"), ("hours", "opening_hours")):
            v = clean(c.tags.get(tag))
            if v:
                item[key] = v
        if c.geometry:
            item["geometry"] = c.geometry
        out.append(item)
    return out


def dedupe_amenities(items: Iterable[dict], checkpoints: list[dict]) -> list[dict]:
    """One entry per osm_id: an element found for several checkpoints goes to the nearest one (distance_m, or the
    distance to the checkpoint itself for entries without it)."""
    by_cp = {c["slug"]: c for c in checkpoints}
    best: dict[str, tuple[float, dict]] = {}
    for it in items:
        cp = by_cp.get(it["checkpoint_slug"])
        if cp is None:
            continue
        d = it.get("distance_m")
        if not isinstance(d, (int, float)):
            d = haversine_m((cp["lat"], cp["lon"]), (it["lat"], it["lon"]))
        prev = best.get(it["osm_id"])
        if prev is None or d < prev[0]:
            best[it["osm_id"]] = (d, it)
    return sorted((v[1] for v in best.values()), key=lambda x: (x["checkpoint_slug"], x["osm_id"]))


# --------------------------------------------------------------------------------------------------
# Validation and --apply-ua
# --------------------------------------------------------------------------------------------------

SIDE_KEYS = {"name", "local_name", "lat", "lon", "osm_id", "coord_precision", "side_verified", "source"}


def validate_side(s: Any) -> list[str]:
    if not isinstance(s, dict) or set(s) - SIDE_KEYS:
        return ["keys"]
    errs = []
    if not isinstance(s.get("name"), str) or not 2 <= len(s["name"]) <= 120:
        errs.append("name")
    if not isinstance(s.get("lat"), (int, float)) or not -90 <= s["lat"] <= 90:
        errs.append("lat")
    if not isinstance(s.get("lon"), (int, float)) or not -180 <= s["lon"] <= 180:
        errs.append("lon")
    if "osm_id" in s and not re.fullmatch(r"(node|way|relation)/\d{1,15}", str(s["osm_id"])):
        errs.append("osm_id")
    if s.get("coord_precision") not in ("exact_osm", "terminal_center", "unverified"):
        errs.append("coord_precision")
    if not isinstance(s.get("side_verified"), bool):
        errs.append("side_verified")
    if s.get("source") not in ("osm_odbl", "verified"):
        errs.append("source")
    return errs


def validate_amenity(a: dict) -> list[str]:
    errs = []
    if not re.fullmatch(r"[a-z0-9_/-]{3,60}", str(a.get("id"))):
        errs.append("id")
    if a.get("side") not in ("ua", "neighbor", "neutral_zone", "unknown"):
        errs.append("side")
    if not re.fullmatch(r"(node|way|relation)/\d{1,15}", str(a.get("osm_id"))):
        errs.append("osm_id")
    if a.get("source") != "osm_odbl" or a.get("verified") is not False:
        errs.append("source")
    if "distance_m" in a and not (isinstance(a["distance_m"], int) and 0 <= a["distance_m"] <= 10000):
        errs.append("distance_m")
    if "side_evidence" in a and not (isinstance(a["side_evidence"], str) and 1 <= len(a["side_evidence"]) <= 60):
        errs.append("side_evidence")
    g = a.get("geometry")
    if g is not None and (not isinstance(g, dict) or g.get("type") not in ("Polygon", "MultiPolygon")):
        errs.append("geometry")
    return errs


def apply_pairs(checkpoints: list[dict], pairs: list[dict]) -> tuple[list[dict], list[str], list[str]]:
    """Checkpoints with side_a / side_b from the pairs; a checkpoint with any side marked source "verified" is never
    touched. → (new list, applied slugs, skipped slugs with reason)."""
    by_slug = {p["slug"]: p for p in pairs}
    applied, skipped = [], []
    out = []
    for cp in checkpoints:
        cp = dict(cp)
        p = by_slug.get(cp["slug"])
        if p:
            if any((cp.get(k) or {}).get("source") == "verified" for k in ("side_a", "side_b")):
                skipped.append(f"{cp['slug']}: verified by hand")
            elif validate_side(p["side_a"]) or validate_side(p["side_b"]):
                skipped.append(f"{cp['slug']}: invalid side data")
            else:
                cp["side_a"], cp["side_b"] = p["side_a"], p["side_b"]
                cp["side_pair_distance_m"] = p["side_pair_distance_m"]
                applied.append(cp["slug"])
        out.append(cp)
    return out, applied, skipped


def write_checkpoints(path: Path, checkpoints: list[dict], backup: Path) -> None:
    """Backup of the current file, then an atomic write of the updated one (after a final validation)."""
    for cp in checkpoints:
        for k in ("side_a", "side_b"):
            if k in cp and validate_side(cp[k]):
                raise SystemExit(f"refusing to write: {cp['slug']}.{k} is invalid: {validate_side(cp[k])}")
    if len(checkpoints) != len(json.loads(path.read_text(encoding="utf-8"))):
        raise SystemExit("refusing to write: the number of checkpoints changed")
    backup.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(path, backup)
    write_atomic(path, json.dumps(checkpoints, ensure_ascii=False, indent=2) + "\n")


# --------------------------------------------------------------------------------------------------
# Offline re-check of the review file
# --------------------------------------------------------------------------------------------------


def candidates_from_review(entry: dict, neighbor: str) -> list[Candidate]:
    """Candidates of one review entry, rebuilt from what the file keeps (OSM id, name, coordinates, country evidence).

    Only real OSM coordinates from the earlier run; the full tags are not stored, so this is a projection of what the
    current heuristics would do, never something to apply: the result goes to a report, a real `--only` run decides."""
    out: list[Candidate] = []
    for c in entry.get("candidates") or []:
        if not isinstance(c, dict) or not isinstance(c.get("lat"), (int, float)) or not isinstance(c.get("lon"), (int, float)):
            continue
        ev = str(c.get("evidence") or "")
        if ev.startswith("osm_area") and c.get("country") in ("UA", neighbor):
            countries = {c["country"]}
        elif ev.startswith("inside both country areas"):
            countries = {"UA", neighbor}
        else:
            countries = set()
        tags = {"barrier": "border_control"}
        if c.get("name"):
            tags["name"] = str(c["name"])
        if c.get("skipped"):
            tags["railway"] = "yes"  # kept out of the road posts, as in the original run
        oid = str(c.get("osm_id") or "")
        out.append(Candidate(osm_id=oid, kind=str(c.get("kind") or "post"), tags=tags, lat=float(c["lat"]),
                             lon=float(c["lon"]), precision="exact_osm" if oid.startswith("node/") else "terminal_center",
                             countries=countries))
    return out


def recheck_review(review_doc: dict, checkpoints: list[dict]) -> list[dict]:
    """Every review entry through the current matcher, offline. → [{slug, outcome, reason, next_step}], where
    outcome is «would_pair» (the heuristics now split the sides: confirm with `--only <slug>` on Overpass),
    «refetch» (no data from the last run: the batch failed), «one_side» / «no_posts» / «ambiguous»."""
    by_slug = {c["slug"]: c for c in checkpoints}
    missing = set(review_doc.get("missing") or [])
    rows: list[dict] = []
    for entry in review_doc.get("review") or []:
        slug = entry.get("slug")
        cp = by_slug.get(slug)
        if not cp:
            continue
        nb = COUNTRY_OF_CORRIDOR[cp["corridor_slug"]]
        if slug in missing or "batch failed" in str(entry.get("reason", "")):
            rows.append({"slug": slug, "outcome": "refetch", "reason": entry.get("reason"),
                         "next_step": f"--fetch-ua --only {slug} --apply-ua"})
            continue
        pair, rev = match_checkpoint(cp, candidates_from_review(entry, nb))
        if pair:
            rows.append({"slug": slug, "outcome": "would_pair", "reason": f"{pair['evidence']['side_a']} / {pair['evidence']['side_b']}",
                         "side_a": pair["side_a"]["osm_id"], "side_b": pair["side_b"]["osm_id"],
                         "side_pair_distance_m": pair["side_pair_distance_m"],
                         "next_step": f"--fetch-ua --only {slug} --apply-ua"})
            continue
        reason = rev["reason"] if rev else "unknown"
        if reason.startswith("no border_control"):
            outcome, step = "no_posts", "map the posts in OSM (or verify by hand), then --only"
        elif reason.startswith("no post with certain country"):
            outcome, step = "one_side", f"add the {reason.split('country ')[1].split(' ')[0]} post in OSM (or verify by hand), then --only"
        else:
            outcome, step = "ambiguous", "human review"
        rows.append({"slug": slug, "outcome": outcome, "reason": reason, "next_step": step})
    return sorted(rows, key=lambda r: (r["outcome"], r["slug"]))


# --------------------------------------------------------------------------------------------------
# Modes
# --------------------------------------------------------------------------------------------------


def batches(items: list[Any], size: int) -> list[list[Any]]:
    size = max(1, min(size, MAX_BATCH))
    return [items[i:i + size] for i in range(0, len(items), size)]


def discover_ua(checkpoints: list[dict], runner: Runner | None, offline_doc: dict | None, batch_size: int) -> dict:
    cands: list[Candidate] = []
    missing: list[str] = []
    if offline_doc is not None:
        cands = parse_elements(offline_doc)
    else:
        assert runner is not None
        for i, group in enumerate(batches(checkpoints, batch_size)):
            q = ua_query([(c["lat"], c["lon"]) for c in group])
            doc = runner.run(f"ua{i:02d}", q)
            if doc is None:
                missing += [c["slug"] for c in group]
                continue
            cands += parse_elements(doc)
            log(f"  batch {i + 1}: {', '.join(c['slug'] for c in group)} → {len(doc['elements'])} elements")
    # The same element can come back in two batches: keep one (the first, with its countries merged).
    uniq: dict[str, Candidate] = {}
    for c in cands:
        if c.osm_id in uniq:
            uniq[c.osm_id].countries |= c.countries
        else:
            uniq[c.osm_id] = c
    cands = list(uniq.values())
    pairs, reviews, amenities = [], [], []
    for cp in checkpoints:
        if cp["slug"] in missing:
            reviews.append({"slug": cp["slug"], "title": cp.get("title_ua"), "reason": "Overpass batch failed; run again",
                            "candidates": []})
            continue
        pair, review = match_checkpoint(cp, cands)
        if pair:
            pairs.append(pair)
        else:
            reviews.append(review)
        amenities += duty_free_for(cp, cands, pair)
    amenities = dedupe_amenities(amenities, checkpoints)
    return {"pairs": pairs, "reviews": reviews, "amenities": amenities, "missing": missing}


def cluster(cands: list[Candidate], within_m: float = 3000) -> list[list[Candidate]]:
    groups: list[list[Candidate]] = []
    for c in cands:
        hit = [g for g in groups if any(haversine_m((c.lat, c.lon), (x.lat, x.lon)) <= within_m for x in g)]
        merged = [c] + [x for g in hit for x in g]
        groups = [g for g in groups if g not in hit] + [merged]
    return groups


def discover_global(runner: Runner | None, offline_doc: dict | None, pairs_filter: set[str] | None = None) -> dict:
    crossings, reviews, failed = [], [], []
    for pair_code, boxes in GLOBAL_PAIRS.items():
        if pairs_filter and pair_code not in pairs_filter:
            continue
        a, b = pair_code.split("-")
        cands: list[Candidate] = []
        for j, box in enumerate(boxes):
            if offline_doc is not None:
                doc: dict | None = offline_doc
            else:
                assert runner is not None
                doc = runner.run(f"g_{pair_code}_{j}", bbox_query(box))
            if doc is None:
                failed.append(f"{pair_code}#{j}")
                continue
            cands += [c for c in parse_elements(doc) if c.kind == "post"
                      and box[0] <= c.lat <= box[2] and box[1] <= c.lon <= box[3]]
        for g in cluster(cands):
            sides: dict[str, list[Candidate]] = {a: [], b: []}
            for c in g:
                country, _ = side_country(c, a, b)
                if country in sides:
                    sides[country].append(c)
            centre = (sum(c.lat for c in g) / len(g), sum(c.lon for c in g) / len(g))
            if sides[a] and sides[b]:
                sa = min(sides[a], key=lambda c: _rank(c, centre))
                sb = min(sides[b], key=lambda c: _rank(c, centre))
                d = round(haversine_m((sa.lat, sa.lon), (sb.lat, sb.lon)))
                if PAIR_MIN_M <= d <= PAIR_REVIEW_M:
                    crossings.append({"pair": pair_code, "id": f"{pair_code.lower()}-{sa.osm_id.replace('/', '')}",
                                      "side_a": side_json(sa, sa.name or a) | {"country": a},
                                      "side_b": side_json(sb, sb.name or b) | {"country": b},
                                      "side_pair_distance_m": d, "verified": False})
                    continue
            reviews.append({"pair": pair_code, "reason": "sides not split unambiguously",
                            "candidates": [_cand_json(c, centre, *side_country(c, a, b)) for c in g]})
    return {"crossings": crossings, "reviews": reviews, "failed": failed}


def summary_lines(title: str, rows: list[tuple[str, Any]]) -> str:
    return f"### {title}\n\n| | |\n|---|---|\n" + "\n".join(f"| {k} | {v} |" for k, v in rows) + "\n"


def emit_summary(text: str) -> None:
    print(text)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text + "\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--offline", type=Path, help="Overpass JSON fixture instead of the network (UA mode unless --global)")
    mode.add_argument("--fetch-ua", action="store_true", help="query Overpass for the 43 UA checkpoints")
    mode.add_argument("--fetch-global", action="store_true", help="query Overpass for the international pairs")
    mode.add_argument("--recheck-review", action="store_true",
                      help="no network: run the review file through the current matcher and print what would change")
    ap.add_argument("--global", dest="global_mode", action="store_true", help="with --offline: run the global matcher")
    ap.add_argument("--apply-ua", action="store_true", help="write unambiguous pairs into src/data/checkpoints.json")
    ap.add_argument("--only", help="comma-separated checkpoint slugs (UA) or pairs like RO-MD (global)")
    ap.add_argument("--batch-size", type=int, default=DEFAULT_BATCH, help=f"checkpoints per query (max {MAX_BATCH})")
    ap.add_argument("--time-budget", type=int, default=TIME_BUDGET_S, help="seconds for all Overpass requests of a run")
    ap.add_argument("--refresh", action="store_true", help="ignore cached batches")
    ap.add_argument("--checkpoints", type=Path, default=CHECKPOINTS)
    ap.add_argument("--amenities-out", type=Path, default=AMENITIES)
    ap.add_argument("--review-out", type=Path, default=REVIEW)
    ap.add_argument("--output-global", type=Path, default=GLOBAL_OUT)
    ap.add_argument("--cache-dir", type=Path, default=CACHE_DIR)
    ap.add_argument("--backup", type=Path, default=BACKUP)
    args = ap.parse_args(argv)

    if args.recheck_review:
        rows = recheck_review(json.loads(args.review_out.read_text(encoding="utf-8")),
                              json.loads(args.checkpoints.read_text(encoding="utf-8")))
        print(json.dumps({"generated_from": args.review_out.name, "projection_only": True, "rows": rows},
                         ensure_ascii=False, indent=2))
        return 0

    offline_doc = None
    if args.offline:
        offline_doc = check_response(args.offline.read_bytes(), "application/json")
    runner = None if offline_doc is not None else Runner(cache_dir=args.cache_dir, refresh=args.refresh,
                                                         budget_s=args.time_budget)
    now = utcnow_iso()
    only = set(args.only.split(",")) if args.only else None

    if args.fetch_global or (args.offline and args.global_mode):
        res = discover_global(runner, offline_doc, only)
        doc = {"generated_at": now, "source": "osm_odbl", "status": "draft — not used by the site, needs review",
               "attribution": "© OpenStreetMap contributors, ODbL 1.0", "crossings": res["crossings"],
               "review": res["reviews"], "failed_batches": res["failed"]}
        write_atomic(args.output_global, json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
        emit_summary(summary_lines("OSM discovery (global draft)", [
            ("pairs of posts (both sides)", len(res["crossings"])), ("groups for review", len(res["reviews"])),
            ("failed batches", ", ".join(res["failed"]) or "—"), ("file", args.output_global.name)]))
        return 2 if res["failed"] and not res["crossings"] else 0

    checkpoints = json.loads(args.checkpoints.read_text(encoding="utf-8"))
    selected = [c for c in checkpoints if not only or c["slug"] in only]
    res = discover_ua(selected, runner, offline_doc, args.batch_size)

    for a in res["amenities"]:
        errs = validate_amenity(a)
        if errs:
            raise SystemExit(f"invalid amenity {a['id']}: {errs}")
    # Partial runs (--only, failed batches) keep the other checkpoints' zones from the current file.
    prev = json.loads(args.amenities_out.read_text(encoding="utf-8")) if args.amenities_out.exists() else {"items": []}
    done = {c["slug"] for c in selected} - set(res["missing"])
    kept = [a for a in prev.get("items", []) if a.get("checkpoint_slug") not in done]
    items = dedupe_amenities(kept + res["amenities"], checkpoints)
    amen_doc = {
        "generated_at": now,
        "source": "osm_odbl",
        "attribution": "© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)",
        "note": "Згенеровано scripts/discover_osm_data.py з реальної геометрії OpenStreetMap; verified: false — уточнюйте на місці.",
        "items": items,
    }
    write_atomic(args.amenities_out, json.dumps(amen_doc, ensure_ascii=False, indent=2) + "\n")
    # Partial runs (--only) keep the other checkpoints' entries of the previous review file.
    prev_rev = json.loads(args.review_out.read_text(encoding="utf-8")) if args.review_out.exists() else {}
    sel = {c["slug"] for c in selected}
    keep = lambda lst: [x for x in (lst or []) if isinstance(x, dict) and x.get("slug") not in sel]  # noqa: E731
    review_doc = {"generated_at": now, "source": "osm_odbl", "radius_m": POST_RADIUS_M,
                  "pairs_proposed": sorted(keep(prev_rev.get("pairs_proposed")) + res["pairs"], key=lambda x: x["slug"]),
                  "review": sorted(keep(prev_rev.get("review")) + res["reviews"], key=lambda x: x["slug"]),
                  "missing": sorted(set(x for x in prev_rev.get("missing", []) if x not in sel) | set(res["missing"]))}
    write_atomic(args.review_out, json.dumps(review_doc, ensure_ascii=False, indent=2) + "\n")

    applied: list[str] = []
    skipped: list[str] = []
    if args.apply_ua and res["pairs"]:
        updated, applied, skipped = apply_pairs(checkpoints, res["pairs"])
        if applied:
            write_checkpoints(args.checkpoints, updated, args.backup)
    polys = sum(1 for a in items if a.get("geometry"))
    emit_summary(summary_lines("OSM discovery (UA)", [
        ("exact side_a / side_b pairs", len(res["pairs"])),
        ("applied to checkpoints.json", len(applied) if args.apply_ua else "— (no --apply-ua)"),
        ("skipped (verified by hand / invalid)", "; ".join(skipped) or "—"),
        ("ambiguous / incomplete → review", len(res["reviews"])),
        ("Duty Free: points", len(items) - polys),
        ("Duty Free: polygons", polys),
        ("failed batches (checkpoints)", ", ".join(res["missing"]) or "—"),
        ("Overpass requests", runner.requests if runner else "offline"),
    ]))
    if runner and runner.failed:
        log("Failed batches: " + "; ".join(runner.failed))
    return 2 if res["missing"] and len(res["missing"]) == len(selected) else 0


if __name__ == "__main__":
    sys.exit(main())
