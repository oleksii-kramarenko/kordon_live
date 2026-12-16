#!/usr/bin/env python3
"""Collect real border-queue data for Kordon Live and write public/data/live_status.json.

Usage:
    python3 scripts/fetch_queues.py                 # fetch all sources, write files
    python3 scripts/fetch_queues.py --dry-run       # fetch, print a summary, write nothing
    python3 scripts/fetch_queues.py --only granica  # run only some collectors (comma-separated)
    python3 scripts/fetch_queues.py --offline DIR   # read saved responses from DIR instead of the network
                                                    #   (granica_ukraina.html, echerha_workload_{1,2,3}.json)

Architecture (see README → «Збір даних про черги»):
  * Each source is an independent collector. A collector that fails (network, HTTP error, changed markup,
    missing configuration) is logged and skipped; the others still run.
  * Observations are merged per (checkpoint, vehicle type) by source priority: єЧерга > ДПСУ > granica.gov.pl.
  * A checkpoint/type without a fresh observation keeps its last known value from the 24-hour history with
    its ORIGINAL timestamp, so the site turns it grey («Дані не оновлювалися з …») after stale_after_min.
    A checkpoint/type that never had data is left out, which the site also shows as grey.
  * data/queue_history.json keeps 24 hours of measurements; the 3-hour trend is computed from it.

Only the Python standard library is used (see scripts/requirements.txt).
"""

from __future__ import annotations

import argparse
import difflib
import html
import json
import os
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable, Iterable
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
CHECKPOINTS = ROOT / "src" / "data" / "checkpoints.json"
LIVE = ROOT / "public" / "data" / "live_status.json"
HISTORY = ROOT / "data" / "queue_history.json"

STALE_AFTER_MIN = 120
HISTORY_HOURS = 24
# A missing observation keeps its last value for this long (it is shown grey once older than STALE_AFTER_MIN).
CARRY_OVER_HOURS = 24
HTTP_TIMEOUT_S = 20
USER_AGENT = os.environ.get(
    "FETCH_USER_AGENT", "KordonLiveBot/1.0 (+https://github.com/oleksii-kramarenko/kordon_live)"
)

VEHICLE_TYPES = ("car", "truck", "bus")


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


# --------------------------------------------------------------------------------------------------
# Data model
# --------------------------------------------------------------------------------------------------


@dataclass
class Lane:
    label: str
    vehicles_cnt: int | None
    wait_min: int | None


@dataclass
class Observation:
    slug: str
    vehicle_type: str  # car | truck | bus
    vehicles_cnt: int | None
    wait_min: int | None
    updated_at: datetime
    source_name: str
    lanes: list[Lane] = field(default_factory=list)


class SourceUnavailable(Exception):
    """The source cannot be used right now (not configured, blocked, no public endpoint)."""


@dataclass
class Context:
    checkpoints: list[dict]
    now: datetime
    offline_dir: Path | None
    matcher: "CheckpointMatcher"

    def http_get(self, url: str, headers: dict[str, str] | None = None, offline_name: str | None = None) -> bytes:
        if self.offline_dir is not None:
            if not offline_name:
                raise SourceUnavailable(f"offline mode: no saved response for {url}")
            p = self.offline_dir / offline_name
            if not p.exists():
                raise SourceUnavailable(f"offline mode: {p} not found")
            return p.read_bytes()
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_S) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            body = e.read(300).decode("utf-8", "replace").strip().replace("\n", " ")
            raise SourceUnavailable(f"HTTP {e.code} from {url}: {body[:200]}") from e
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise SourceUnavailable(f"network error for {url}: {e}") from e


# --------------------------------------------------------------------------------------------------
# Name matching: source names → 43 checkpoints of src/data/checkpoints.json
# --------------------------------------------------------------------------------------------------


def fold(s: str) -> str:
    """Lowercase, no diacritics/apostrophes/punctuation, single spaces. Keeps Cyrillic letters."""
    s = unicodedata.normalize("NFC", s.lower().replace("ł", "l").replace("ё", "е"))
    # Strip diacritics from Latin letters only («Dołhobyczów» → «dolhobyczow»); keep «й», «ї» intact.
    s = "".join(
        ch if "\u0400" <= ch <= "\u04ff"
        else "".join(c for c in unicodedata.normalize("NFKD", ch) if not unicodedata.combining(c))
        for ch in s
    )
    s = re.sub(r"[’'ʼ`\"]", "", s)
    s = re.sub(r"\(.*?\)", " ", s)
    s = re.sub(r"\b(перший|1)\b", " ", s)
    s = re.sub(r"[^0-9a-zа-яіїєґ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


# Names the sources spell differently from the registry (folded form → checkpoint slug).
UA_ALIASES = {
    "тиса": "chop-zahony",
}


class CheckpointMatcher:
    def __init__(self, checkpoints: list[dict]):
        self.cps = checkpoints
        self.by_slug = {c["slug"]: c for c in checkpoints}

    def _best(self, name: str, keyf: Callable[[dict], str], pool: Iterable[dict]) -> list[tuple[float, dict]]:
        target = fold(name)
        scored = [(difflib.SequenceMatcher(None, target, fold(keyf(c))).ratio(), c) for c in pool]
        top = max((s for s, _ in scored), default=0)
        return [(s, c) for s, c in scored if s >= 0.84 and s >= top - 0.01]

    def by_ua_pair(self, ua: str, neighbor: str | None) -> dict | None:
        """«Ягодин» + «Дорогуськ» (Ukrainian spelling of both sides), as єЧерга names lanes."""
        alias = UA_ALIASES.get(fold(ua))
        if alias:
            return self.by_slug[alias]
        hits = self._best(ua, lambda c: c["name_ua"], self.cps)
        if len(hits) == 1:
            return hits[0][1]
        if len(hits) > 1 and neighbor:
            pool = [c for _, c in hits]
            nb = self._best(neighbor, lambda c: c.get("name_neighbor_ua") or "", pool)
            if len(nb) == 1:
                return nb[0][1]
        return None

    def by_neighbor(self, name: str, country: str) -> dict | None:
        """«Dorohusk» (neighbour-side name in Latin script), as granica.gov.pl names crossings."""
        pool = [c for c in self.cps if c["country_to"] == country]
        hits = self._best(name, lambda c: c["name_neighbor"], pool)
        return hits[0][1] if len(hits) == 1 else None


# --------------------------------------------------------------------------------------------------
# Collector a) єЧерга (echerha.gov.ua)
# --------------------------------------------------------------------------------------------------
#
# Verified 16.12.2026 in a browser: the public «Завантаженість» pages (echerha.gov.ua/workload/{truck,bus,car}/1)
# load their table from https://back.echerha.gov.ua/api/v5/workload/{1|2|3} (1 = вантажівки, 2 = автобуси,
# 3 = легкові; for cars only Рені – Джурджулешти is published). The API answers HTTP 400
# «Missed or incorrect value for header 'X-User-Agent'» unless the web client's X-User-Agent header is sent.
# That value is not documented, so it is NOT hard-coded here: set the ECHERHA_X_USER_AGENT secret
# (see README). Without it the collector is skipped and єЧерга checkpoints stay grey.
# The JSON layout is parsed defensively (see _echerha_rows) because it is not documented either.

ECHERHA_API = os.environ.get("ECHERHA_API", "https://back.echerha.gov.ua/api/v5/workload/{type_id}")
ECHERHA_TYPES = {1: "truck", 2: "bus", 3: "car"}
ECHERHA_SOURCE = "єЧерга"

NAME_KEYS = ("title", "name", "checkpoint_name", "checkpoint_title", "label")
COUNT_KEYS = ("vehicle_in_active_queues_counts", "vehicles_count", "vehicle_count", "queue_count",
              "count", "cars_count", "in_queue", "queue")
WAIT_KEYS = ("wait_time", "waiting_time", "time_wait", "avg_wait_time", "estimated_wait_time", "wait")
TIME_KEYS = ("updated_at", "update_time", "last_update", "actual_at", "date")


def _first(d: dict, keys: Iterable[str]) -> Any:
    for k in keys:
        if k in d and d[k] not in (None, ""):
            return d[k]
    # Fallback: any key that contains one of the names (e.g. «vehicle_queue_count»).
    for k, v in d.items():
        if v not in (None, "") and any(x in k.lower() for x in keys):
            return v
    return None


def _iter_dicts(x: Any) -> Iterable[dict]:
    if isinstance(x, dict):
        yield x
        for v in x.values():
            yield from _iter_dicts(v)
    elif isinstance(x, list):
        for v in x:
            yield from _iter_dicts(v)


DURATION_RE = re.compile(r"(\d+)\s*(дн|д|год|г|хв|хвил|min|h|d)", re.I)


def parse_duration_min(v: Any, unit: str) -> int | None:
    """Numbers in `unit` ('s' or 'min'); strings like «5 дн 23 год», «12 год 34 хв», «0 хв» or «HH:MM»."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return max(0, round(v / 60 if unit == "s" else v))
    s = str(v).strip()
    if re.fullmatch(r"\d+", s):
        return parse_duration_min(int(s), unit)
    m = re.fullmatch(r"(\d+):(\d{2})(?::\d{2})?", s)
    if m:
        return int(m.group(1)) * 60 + int(m.group(2))
    total, found = 0, False
    for n, u in DURATION_RE.findall(s):
        found = True
        u = u.lower()
        total += int(n) * (1440 if u in ("дн", "д", "d") else 60 if u in ("год", "г", "h") else 1)
    return total if found else None


def _to_int(v: Any) -> int | None:
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return int(v)
    m = re.search(r"\d+", str(v))
    return int(m.group()) if m else None


LANE_SPLIT = re.compile(r"\s[–—-]\s")


def split_lane_title(title: str) -> tuple[str, str]:
    """«Малоярославець 1 – Чадир-Лунга.Автобуси (за розкладом)» → («Малоярославець 1», «Чадир-Лунга»)."""
    parts = LANE_SPLIT.split(title, maxsplit=1)
    ua = parts[0].strip()
    rest = parts[1] if len(parts) > 1 else ""
    neighbor = re.split(r"[.(]", rest, maxsplit=1)[0].strip()
    return ua, neighbor


def is_main_lane(label: str) -> bool:
    """Empty trucks, fuel tankers and goods-group lanes are special queues; prefer the general one."""
    l = label.lower()
    return not any(x in l for x in ("порожн", "паливовоз", "товари 1-24", "уктзед"))


def echerha_wait(row: dict) -> Any:
    """v5 layout (seen 16.12.2026): row["timing"]["header"] = {"label": "Час очікування", "text": "12 год 34 хв"}.
    Scheduled bus lanes have no «Час очікування» block, so they get no wait. Older/flat layouts: WAIT_KEYS."""
    timing = row.get("timing")
    if isinstance(timing, dict):
        for block in (timing.get("header"), timing.get("additional")):
            if isinstance(block, dict) and "очікування" in str(block.get("label", "")).lower():
                return block.get("text")
        return None
    return _first(row, WAIT_KEYS)


def _echerha_rows(payload: Any) -> list[dict]:
    rows = [d for d in _iter_dicts(payload) if isinstance(_first(d, NAME_KEYS), str)
            and LANE_SPLIT.search(_first(d, NAME_KEYS))]
    return rows


def collect_echerha(ctx: Context) -> list[Observation]:
    xua = os.environ.get("ECHERHA_X_USER_AGENT", "").strip()
    if not xua and ctx.offline_dir is None:
        raise SourceUnavailable(
            "ECHERHA_X_USER_AGENT is not set: back.echerha.gov.ua/api/v5/workload answers HTTP 400 without it"
        )
    wait_unit_env = os.environ.get("ECHERHA_WAIT_UNIT", "auto")  # auto | s | min
    out: list[Observation] = []
    errors: list[str] = []
    for type_id, vtype in ECHERHA_TYPES.items():
        try:
            raw = ctx.http_get(
                ECHERHA_API.format(type_id=type_id),
                headers={"X-User-Agent": xua, "X-Client-Locale": "uk", "Accept": "application/json"},
                offline_name=f"echerha_workload_{type_id}.json",
            )
            payload = json.loads(raw)
        except (SourceUnavailable, json.JSONDecodeError) as e:
            errors.append(f"{vtype}: {e}")
            continue

        rows = _echerha_rows(payload)
        if not rows:
            errors.append(f"{vtype}: no checkpoint rows found (top-level keys: {list(payload)[:10] if isinstance(payload, dict) else type(payload).__name__})")
            continue
        log(f"  echerha/{vtype}: {len(rows)} lanes; keys of first row: {sorted(rows[0].keys())}")

        raw_waits = [echerha_wait(r) for r in rows]
        unit = wait_unit_env
        if unit == "auto":
            nums = [v for v in raw_waits if isinstance(v, (int, float)) and not isinstance(v, bool)]
            # 20160 min = 14 days: no real queue is that long, so bigger numbers must be seconds.
            unit = "s" if nums and max(nums) > 20160 else "min"

        grouped: dict[str, list[tuple[Lane, datetime]]] = {}
        unmapped: list[str] = []
        for r, w in zip(rows, raw_waits):
            title = " ".join(str(_first(r, NAME_KEYS)).split())
            ua, nb = split_lane_title(title)
            cp = ctx.matcher.by_ua_pair(ua, nb)
            if not cp:
                unmapped.append(title)
                continue
            ts = _first(r, TIME_KEYS)
            try:
                when = parse_iso(ts) if isinstance(ts, str) and "T" in ts else ctx.now
            except ValueError:
                when = ctx.now
            if when.tzinfo is None:
                when = when.replace(tzinfo=ZoneInfo("Europe/Kyiv"))
            lane = Lane(label=title, vehicles_cnt=_to_int(_first(r, COUNT_KEYS)), wait_min=parse_duration_min(w, unit))
            grouped.setdefault(cp["slug"], []).append((lane, when))
        if unmapped:
            log(f"  echerha/{vtype}: not one of the 43 checkpoints: {sorted(set(unmapped))}")

        for slug, lanes in grouped.items():
            main = [x for x in lanes if is_main_lane(x[0].label)] or lanes
            cnts = [l.vehicles_cnt for l, _ in main if l.vehicles_cnt is not None]
            waits = [l.wait_min for l, _ in main if l.wait_min is not None]
            if not waits:
                # Scheduled bus lanes publish free slots only, no queue: nothing to show as a status.
                continue
            out.append(Observation(
                slug=slug, vehicle_type=vtype,
                vehicles_cnt=sum(cnts) if cnts else None,
                wait_min=max(waits),
                updated_at=max(t for _, t in lanes).astimezone(timezone.utc).replace(microsecond=0),
                source_name=ECHERHA_SOURCE,
                lanes=[l for l, _ in lanes],
            ))
    if errors and not out:
        raise SourceUnavailable("; ".join(errors))
    for e in errors:
        log(f"  echerha: partial failure: {e}")
    return out


# --------------------------------------------------------------------------------------------------
# Collector b) ДПСУ (dpsu.gov.ua)
# --------------------------------------------------------------------------------------------------
#
# Checked 16.12.2026: dpsu.gov.ua answers every request with a Cloudflare JavaScript challenge (HTTP 403,
# «Just a moment...»), and ДПСУ publishes no open API or open-data set with current queues. Solving the
# challenge would mean bypassing bot protection, which this project does not do. The collector therefore
# reports the source as unavailable on every run; if ДПСУ publishes an open endpoint, implement it here.


def collect_dpsu(ctx: Context) -> list[Observation]:
    raise SourceUnavailable(
        "no public queue endpoint: dpsu.gov.ua is behind a Cloudflare challenge (HTTP 403) and publishes no open API"
    )


# --------------------------------------------------------------------------------------------------
# Collector c) Straż Graniczna RP (granica.gov.pl)
# --------------------------------------------------------------------------------------------------
#
# Verified 16.12.2026: the Ukraine page is a static HTML table «Szacunkowy czas oczekiwania na rozpoczęcie
# odprawy [h]» for 9 crossings, rows for trucks (CIĘŻAROWE, with ≤7,5T / >7,5T DMC lane), buses (AUTOKARY)
# and cars (OSOBOWE), a «Godzina aktualizacji» row (Polish local time) and «Stan na: YYYY-MM-DD».
# Grey cells (bgcolor #CCCCCC) mean «brak danych». Direction: WYJAZD Z RP (exit from Poland, i.e. towards
# Ukraine). Waits are in whole hours; no vehicle counts are published.

GRANICA_URL = os.environ.get(
    "GRANICA_URL", "https://granica.gov.pl/index.php?option=com_content&view=article&id=208&p=u&c=t&v=pl&k=w"
)
GRANICA_SOURCE = "Straż Graniczna RP (виїзд з Польщі)"
GRANICA_ROWS = {"ciężarowe": "truck", "ciezarowe": "truck", "autokary": "bus", "osobowe": "car"}


class _TableParser(HTMLParser):
    """Collects rows of the first <table class="border-table">: each cell as (text, attrs, img alts)."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.depth = 0  # nesting depth inside the target table
        self.rows: list[list[dict]] = []
        self.cell: dict | None = None
        self.done = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k: (v or "") for k, v in attrs}
        if tag == "table":
            if self.depth or (not self.done and "border-table" in a.get("class", "")):
                self.depth += 1
            return
        if not self.depth:
            return
        if tag == "tr":
            self.rows.append([])
        elif tag in ("td", "th") and self.rows is not None:
            self.cell = {"text": "", "attrs": a, "imgs": []}
            if not self.rows:
                self.rows.append([])
            self.rows[-1].append(self.cell)
        elif tag == "img" and self.cell is not None:
            self.cell["imgs"].append(a.get("alt", ""))
        elif tag == "br" and self.cell is not None:
            self.cell["text"] += "\n"

    def handle_endtag(self, tag: str) -> None:
        if tag == "table" and self.depth:
            self.depth -= 1
            if not self.depth:
                self.done = True
        elif tag in ("td", "th"):
            self.cell = None

    def handle_data(self, data: str) -> None:
        if self.cell is not None:
            self.cell["text"] += data


def _clean(s: str) -> str:
    return " ".join(html.unescape(s).replace("\xa0", " ").split())


def parse_granica(raw: bytes, matcher: CheckpointMatcher, now: datetime) -> list[Observation]:
    text = raw.decode("utf-8", "replace")
    p = _TableParser()
    p.feed(text)
    rows = p.rows
    if len(rows) < 4:
        raise SourceUnavailable("granica.gov.pl: waiting-time table not found (markup changed?)")

    m = re.search(r"Stan na:\s*(?:</strong>)?\s*(?:<br\s*/?>)?\s*(\d{4}-\d{2}-\d{2})", text)
    day = datetime.strptime(m.group(1), "%Y-%m-%d").date() if m else now.astimezone(ZoneInfo("Europe/Warsaw")).date()

    # Header row with crossing names: the row whose cells are all bold names (the 2nd row).
    names: list[str] | None = None
    for r in rows[:3]:
        cells = [_clean(c["text"]) for c in r]
        if len(cells) >= 5 and all(cells) and not any(":" in c for c in cells) and "IAS" not in " ".join(cells):
            names = cells
            break
    if not names:
        raise SourceUnavailable("granica.gov.pl: crossing names row not found")

    update_times: list[str | None] = [None] * len(names)
    data_rows: list[tuple[str, list[dict]]] = []
    for r in rows:
        if not r:
            continue
        label = _clean(r[0]["text"]).lower() + " " + " ".join(r[0]["imgs"]).lower()
        if "godzina aktualizacji" in label:
            update_times = [(_clean(c["text"]) or None) for c in r[1:]]
        else:
            vt = next((v for k, v in GRANICA_ROWS.items() if k in label), None)
            if vt:
                data_rows.append((vt, r[1:]))
    if not data_rows:
        raise SourceUnavailable("granica.gov.pl: no vehicle rows found (markup changed?)")

    warsaw = ZoneInfo("Europe/Warsaw")
    out: list[Observation] = []
    unmapped = []
    for i, name in enumerate(names):
        cp = matcher.by_neighbor(name, "PL")
        if not cp:
            unmapped.append(name)
            continue
        t = update_times[i] if i < len(update_times) else None
        tm = re.fullmatch(r"(\d{1,2}):(\d{2})", t or "")
        if not tm:
            continue
        when = datetime(day.year, day.month, day.day, int(tm.group(1)), int(tm.group(2)), tzinfo=warsaw)
        if when > now + timedelta(minutes=10):  # date header lags behind a post-midnight update
            when -= timedelta(days=1)
        for vt, cells in data_rows:
            if i >= len(cells):
                continue
            c = cells[i]
            txt = _clean(c["text"])
            grey = c["attrs"].get("bgcolor", "").lower() in ("#cccccc", "#ccc")
            hm = re.findall(r"(\d{1,3}):(\d{2})", txt)
            if grey or not hm:
                continue
            h, mi = hm[-1]
            lane_label = re.sub(r"\s*\d{1,3}:\d{2}\s*$", "", txt).strip()
            out.append(Observation(
                slug=cp["slug"], vehicle_type=vt, vehicles_cnt=None,
                wait_min=int(h) * 60 + int(mi),
                updated_at=when.astimezone(timezone.utc),
                source_name=GRANICA_SOURCE,
                lanes=[Lane(label=f"{name}{' · ' + lane_label if lane_label else ''}", vehicles_cnt=None,
                            wait_min=int(h) * 60 + int(mi))],
            ))
    if unmapped:
        log(f"  granica: unmapped crossings: {unmapped}")
    return out


def collect_granica(ctx: Context) -> list[Observation]:
    raw = ctx.http_get(GRANICA_URL, headers={"Accept": "text/html"}, offline_name="granica_ukraina.html")
    return parse_granica(raw, ctx.matcher, ctx.now)


# Priority order: the first source with an observation for (checkpoint, type) wins.
COLLECTORS: list[tuple[str, str, Callable[[Context], list[Observation]]]] = [
    ("echerha", ECHERHA_SOURCE, collect_echerha),
    ("dpsu", "ДПСУ", collect_dpsu),
    ("granica", "Straż Graniczna RP", collect_granica),
]


# --------------------------------------------------------------------------------------------------
# History and trend
# --------------------------------------------------------------------------------------------------


def load_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def update_history(history: dict, obs: list[Observation], now: datetime) -> dict:
    series: dict[str, list[dict]] = history.get("series", {})
    for o in obs:
        key = f"{o.slug}/{o.vehicle_type}"
        pts = series.setdefault(key, [])
        point = {"t": iso(o.updated_at), "cnt": o.vehicles_cnt, "wait": o.wait_min, "src": o.source_name}
        if pts and parse_iso(pts[-1]["t"]) >= o.updated_at:
            continue  # the source has not published a newer measurement
        pts.append(point)
    cutoff = now - timedelta(hours=HISTORY_HOURS)
    series = {k: [p for p in v if parse_iso(p["t"]) >= cutoff] for k, v in series.items()}
    series = {k: v for k, v in sorted(series.items()) if v}
    return {"updated_at": iso(now), "window_hours": HISTORY_HOURS, "series": series}


def compute_trend(points: list[dict], current: dict) -> tuple[str, int | None, str]:
    """Compare the current point with the one closest to 3 h earlier (accepted 1.5–3.5 h back).

    Metric: vehicles in queue when both points have it (єЧерга), otherwise minutes of waiting.
    Returns (trend, delta, unit); delta is None when there is no reference point.
    """
    t_now = parse_iso(current["t"])
    target = t_now - timedelta(hours=3)
    cands = [p for p in points if t_now - timedelta(hours=3.5) <= parse_iso(p["t"]) <= t_now - timedelta(hours=1.5)
             and p.get("src") == current.get("src")]
    if not cands:
        return "stable", None, "vehicles" if current.get("cnt") is not None else "min"
    ref = min(cands, key=lambda p: abs((parse_iso(p["t"]) - target).total_seconds()))
    if current.get("cnt") is not None and ref.get("cnt") is not None:
        unit, a, b, floor = "vehicles", ref["cnt"], current["cnt"], 5
    elif current.get("wait") is not None and ref.get("wait") is not None:
        unit, a, b, floor = "min", ref["wait"], current["wait"], 15
    else:
        return "stable", None, "vehicles"
    delta = b - a
    threshold = max(floor, 0.1 * a)
    trend = "up" if delta > threshold else "down" if delta < -threshold else "stable"
    return trend, delta, unit


# --------------------------------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------------------------------


def build_live(checkpoints: list[dict], fresh: dict[tuple[str, str], Observation], history: dict,
               sources: list[dict], now: datetime) -> dict:
    items = []
    for cp in checkpoints:
        for vt in VEHICLE_TYPES:
            key = f"{cp['slug']}/{vt}"
            pts = history["series"].get(key, [])
            o = fresh.get((cp["slug"], vt))
            if o:
                cur = {"t": iso(o.updated_at), "cnt": o.vehicles_cnt, "wait": o.wait_min, "src": o.source_name}
            elif pts and parse_iso(pts[-1]["t"]) >= now - timedelta(hours=CARRY_OVER_HOURS):
                cur = pts[-1]  # last known value, original timestamp → shown grey once stale
            else:
                continue
            trend, delta, unit = compute_trend(pts, cur)
            item = {
                "checkpoint_id": cp["id"],
                "slug": cp["slug"],
                "vehicle_type": vt,
                "official_vehicles_cnt": cur["cnt"],
                "official_wait_min": cur["wait"],
                "source_name": cur["src"],
                "updated_at": cur["t"],
                "trend": trend,
            }
            if delta is not None:
                item["trend_delta_3h"] = int(delta)
                item["trend_delta_unit"] = unit
            if o and o.lanes and len(o.lanes) > 1:
                item["lanes"] = [{"label": l.label, "vehicles_cnt": l.vehicles_cnt, "wait_min": l.wait_min} for l in o.lanes]
            items.append(item)
    return {
        "demo": False,
        "note": "Офіційні дані: єЧерга (back.echerha.gov.ua), Straż Graniczna RP (granica.gov.pl). "
                "Оновлюється автоматично кожні 30 хв через GitHub Actions.",
        "generated_at": iso(now),
        "stale_after_min": STALE_AFTER_MIN,
        "sources": sources,
        "items": items,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="do not write any file")
    ap.add_argument("--only", help="comma-separated collectors to run: " + ",".join(n for n, _, _ in COLLECTORS))
    ap.add_argument("--offline", type=Path, help="read saved responses from this directory")
    ap.add_argument("--now", help="override current time (ISO, UTC), for tests")
    args = ap.parse_args(argv)

    now = parse_iso(args.now) if args.now else utcnow()
    checkpoints = json.loads(CHECKPOINTS.read_text(encoding="utf-8"))
    ctx = Context(checkpoints=checkpoints, now=now, offline_dir=args.offline, matcher=CheckpointMatcher(checkpoints))
    only = set(args.only.split(",")) if args.only else None

    fresh: dict[tuple[str, str], Observation] = {}
    sources: list[dict] = []
    for name, label, fn in COLLECTORS:
        if only and name not in only:
            continue
        log(f"[{name}] collecting…")
        try:
            obs = fn(ctx)
            status = {"id": name, "name": label, "ok": True, "items": len(obs)}
            log(f"[{name}] ok: {len(obs)} observations")
        except SourceUnavailable as e:
            obs, status = [], {"id": name, "name": label, "ok": False, "items": 0, "error": str(e)[:300]}
            log(f"[{name}] unavailable: {e}")
        except Exception as e:  # noqa: BLE001 — a broken collector must never stop the others
            obs, status = [], {"id": name, "name": label, "ok": False, "items": 0, "error": f"{type(e).__name__}: {e}"[:300]}
            log(f"[{name}] FAILED: {type(e).__name__}: {e}")
        sources.append(status)
        for o in obs:
            if o.updated_at > now + timedelta(minutes=10):
                log(f"  skip {o.slug}/{o.vehicle_type}: timestamp in the future ({iso(o.updated_at)})")
                continue
            fresh.setdefault((o.slug, o.vehicle_type), o)

    history = update_history(load_json(HISTORY, {"series": {}}), list(fresh.values()), now)
    live = build_live(checkpoints, fresh, history, sources, now)

    n_fresh = sum(1 for i in live["items"] if parse_iso(i["updated_at"]) >= now - timedelta(minutes=STALE_AFTER_MIN))
    with_data = {i["slug"] for i in live["items"] if parse_iso(i["updated_at"]) >= now - timedelta(minutes=STALE_AFTER_MIN)}
    log(f"Result: {len(live['items'])} items, {n_fresh} fresh, "
        f"{len(with_data)}/{len(checkpoints)} checkpoints with fresh data, the rest grey.")

    if args.dry_run:
        print(json.dumps(live, ensure_ascii=False, indent=2))
        return 0
    LIVE.write_text(json.dumps(live, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    HISTORY.parent.mkdir(parents=True, exist_ok=True)
    HISTORY.write_text(json.dumps(history, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    log(f"Wrote {LIVE.relative_to(ROOT)} and {HISTORY.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
