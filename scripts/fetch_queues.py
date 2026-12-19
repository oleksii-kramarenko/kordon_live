#!/usr/bin/env python3
"""Collect real border-queue data for Kordon Live and write public/data/live_status.json.

Usage:
    python3 scripts/fetch_queues.py                 # fetch all sources, write files
    python3 scripts/fetch_queues.py --dry-run       # fetch, print a summary, write nothing
    python3 scripts/fetch_queues.py --only granica  # run only some collectors (comma-separated)
    python3 scripts/fetch_queues.py --offline DIR   # read saved responses from DIR instead of the network
                                                    #   (granica_ukraina.html, echerha_workload_{1,2,3}.json or
                                                    #    echerha_v5_sample.json, ro_traficonline_vt{1,2}_dt{1,2}.html,
                                                    #    police_hu_ukraine.html); sends no alert
    python3 scripts/fetch_queues.py --offline scripts/fixtures --dry-run   # full offline check, no network, no writes

The last line of every run is one machine-readable summary for the GitHub Actions log, e.g.
    SUMMARY: result=written ok=4 degraded=0 error=0 disabled=1 items=93 fresh=92 duration_ms=13121
(stdout; with --dry-run it goes to stderr, so stdout stays pure JSON).

Architecture (see README → «Збір даних про черги»):
  * Each source is an independent collector. A collector that fails (network, HTTP error, changed markup,
    missing configuration) is logged and skipped; the others still run.
  * Active sources (17.12.2026): єЧерга (back.echerha.gov.ua v5, needs ECHERHA_X_USER_AGENT; UA → EU, mostly
    trucks and buses), Straż Graniczna RP (granica.gov.pl; EU → UA, all types), Poliția de Frontieră Română and
    Rendőrség — Határinfó (both directions). ДПСУ is disabled: dpsu.gov.ua is behind a Cloudflare challenge and has
    no open API, and this project never bypasses bot protection.
  * Observations are merged per (checkpoint, vehicle type, direction): the first collector in COLLECTORS order
    wins (єЧерга, then granica.gov.pl, RO, HU). In practice only UA → EU can overlap (єЧерга vs. entry into RO/HU);
    nothing is ever borrowed from another type or direction. "exit" = UA → EU (єЧерга, entry into RO/HU),
    "entry" = EU → UA (exit from PL/RO/HU). Every item says what its value means ("wait_kind": a 0 is never shown
    as «0 min» unless the source confirms it) and when it turns grey ("stale_after_min": 210 min for
    granica.gov.pl, which updates ~every 3 h, 120 min for the others).
  * granica.gov.pl gets browser-like Accept headers and up to 3 attempts (2–3 s apart) on transient failures.
  * Every observation is validated (known checkpoint, vehicle type, integer ranges, timestamp) before it is used;
    anomalous values are dropped. A collector that returns nothing usable counts as failed.
  * A checkpoint/type without a fresh observation (network error, HTTP >= 400, empty or anomalous response) is
    never overwritten with emptiness: it keeps its last known value with its REAL timestamp for up to
    KEEP_LAST_KNOWN_HOURS (6 h), so the site shows it grey («Дані не оновлювалися з …») once older than
    stale_after_min. After 6 h the item is written as "status": "no_data" (values null, last real timestamp).
    The last known value comes from the 24-hour history, or from the previous live_status.json if the
    history is missing. A checkpoint/type that never had data is left out, which the site also shows as grey.
  * data/queue_history.json keeps 24 hours of measurements; the 3-hour trend is computed from it.
  * The result is validated against the live_status.json schema (src/lib/schemas.ts → liveStatusSchema) and
    written atomically. If it does not validate, nothing is written and the previous file stays live.
    Source errors in the JSON are short public messages: no response bodies, no tracebacks.
  * ETL metrics: every source in sources[] gets status (ok | degraded | error | disabled), items_count,
    duration_ms and last_success_at; the run as a whole gets the top-level "etl" block. A source that answers
    with an error, nothing usable, a partial failure or a sharp drop in records is flagged, and a Telegram
    alert is sent when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set (scripts/telegram_alert.py). No alert
    while everything works; an unchanged problem is repeated at most every ALERT_REPEAT_HOURS.

Only the Python standard library is used (see scripts/requirements.txt).
"""

from __future__ import annotations

import argparse
import difflib
import html
import http.client
import json
import os
import random
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable, Iterable
from zoneinfo import ZoneInfo

from telegram_alert import run_url, send_telegram, telegram_config

ROOT = Path(__file__).resolve().parent.parent
CHECKPOINTS = ROOT / "src" / "data" / "checkpoints.json"
LIVE = ROOT / "public" / "data" / "live_status.json"
HISTORY = ROOT / "data" / "queue_history.json"
# Public 24-hour slice for the charts (src/scripts/history-chart.ts); data/queue_history.json stays the master copy.
PUBLIC_HISTORY = ROOT / "public" / "data" / "queue_history.json"
MAX_PUBLIC_HISTORY_BYTES = 400_000

STALE_AFTER_MIN = 120
# granica.gov.pl updates about every 3 h (≈ 8×/day), so its values stay fresh longer than the 30-min sources.
GRANICA_STALE_AFTER_MIN = 210
HISTORY_HOURS = 24
# A missing observation keeps its last known value (real timestamp) for this long; the site shows it grey once it
# is older than STALE_AFTER_MIN. After that, and until the history forgets it, the item is written as "no_data".
KEEP_LAST_KNOWN_HOURS = 6
HTTP_TIMEOUT_S = 20
# Retries for transient network failures (RemoteDisconnected, connection reset, timeouts, HTTP 429/5xx).
HTTP_RETRY_STATUS = (429, 500, 502, 503, 504)
HTTP_RETRY_DELAY_S = (2.0, 3.0)  # random pause before the 2nd attempt, seconds; doubled for every next one
HTTP_RETRY_MAX_DELAY_S = 8.0     # cap of one pause (exponential backoff with jitter)
# Sanity limits for a single observation (anything outside is treated as an anomalous response).
MAX_VEHICLES = 50000
MAX_WAIT_MIN = 43200  # 30 days: truck queues on some crossings reach several days
MAX_TEXT = 120
USER_AGENT = os.environ.get(
    "FETCH_USER_AGENT", "KordonLiveBot/1.0 (+https://github.com/oleksii-kramarenko/kordon_live)"
)

VEHICLE_TYPES = ("car", "truck", "bus")

# Direction of a queue, from Ukraine's point of view: "exit" = UA → EU (leaving Ukraine), "entry" = EU → UA.
DIRECTIONS = ("exit", "entry")

# What a published value means (README → «Семантика очікування»). "stale" and "error" depend on the time the page
# is viewed and on the source health, so the browser derives them (src/lib/status.ts → classifyWait).
#   confirmed_zero  the source explicitly reports a 0-minute wait (and no vehicles, when it publishes counts)
#   under_one_hour  whole-hour rounding: «0 h» on granica.gov.pl means «less than an hour», never «0 min»
#   measured        a numeric wait > 0 min
#   unknown         ambiguous: vehicles in the queue but 0 min, or 0 / 0 that the source does not confirm as empty
#   no_data         no value (the source has been silent for over KEEP_LAST_KNOWN_HOURS)
WAIT_KINDS = ("confirmed_zero", "under_one_hour", "measured", "unknown", "no_data")

# ETL monitoring (see README → «Моніторинг і сповіщення»).
SOURCE_STATUSES = ("ok", "degraded", "error", "disabled")
MIN_FRESH_ITEMS = 15        # fewer fresh items than this in one run → alert
DROP_RATIO = 0.5            # a source that returns less than half of its previous count → degraded
DROP_MIN_PREVIOUS = 4       # …but only when the previous run had at least this many records
ALERT_REPEAT_HOURS = 6      # the same unchanged problem is re-sent at most this often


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
    # Narrow sub-queue (see LANE_CATEGORIES / classify_lane). None → classified from the label when published.
    category: str | None = None
    # The source's own id of the lane (єЧерга row id), as a string; None where the source has no ids.
    source_lane_id: str | None = None
    # Short, safe extra facts of the source (paused lane, notice text, raw status text, empty tanker, …).
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class Observation:
    slug: str
    vehicle_type: str  # car | truck | bus
    vehicles_cnt: int | None
    wait_min: int | None
    updated_at: datetime
    source_name: str
    lanes: list[Lane] = field(default_factory=list)
    direction: str = "exit"  # exit = UA → EU, entry = EU → UA (see DIRECTIONS)


class SourceUnavailable(Exception):
    """The source cannot be used right now (not configured, blocked, no public endpoint)."""


class SourceDisabled(SourceUnavailable):
    """The source is switched off on purpose (no public endpoint, required secret not set): status "disabled",
    never an alert. Subclass of SourceUnavailable, so older callers that catch that still work."""


# --------------------------------------------------------------------------------------------------
# Narrow sub-queues (lanes): category classifier
# --------------------------------------------------------------------------------------------------
#
# Every lane a source publishes is kept in live_status.json → items[].lanes with a `lane_category`. A lane that does
# not match any rule is never dropped: it becomes "other" and keeps its exact name. Order matters: the most specific
# rule wins (a «порожній паливовоз» is a tanker; the «empty» fact is kept in raw_meta.empty).
LANE_CATEGORIES = (
    "empty_truck",     # порожні вантажівки / без вантажу
    "loaded_truck",    # завантажені / ≥ 7,5 т / основна вантажна смуга
    "light_cargo",     # малотоннажні: < 3,5 т, 3,5–7,5 т, ≤ 7,5 т
    "tanker",          # паливовози / цистерни / наливні вантажі
    "priority_cargo",  # товари 1–24 груп УКТЗЕД / швидкопсувні / живі тварини / гуманітарні / ADR
    "bus_regular",     # регулярні рейси (за розкладом)
    "bus_irregular",   # нерегулярні / туристичні автобуси
    "passenger",       # легкові
    "other",           # усе інше або нерозпізнане
)
MAX_LANES = 60  # sanity cap against a broken response (real crossings publish ≤ 6 lanes); never 8
MAX_LANE_META = 6

_EMPTY_RE = re.compile(r"порожн|без\s+вантаж|\bempty\b|pust[ey]|\büres|\bgoale?\b", re.I)
_TANKER_RE = re.compile(r"паливовоз|цистерн|налив|tanker|cystern|tartály|cistern", re.I)
_PRIORITY_RE = re.compile(
    r"товари\s*1\s*[-–]\s*24|уктзед|швидкопсув|жив(их|і)\s+тварин|тварин|гуманітар|\badr\b|небезпечн|perishable|humanitar",
    re.I,
)
_BUS_REG_RE = re.compile(r"за\s+розкладом|регулярн(?!о)|\bregular\b|menetrend", re.I)
_BUS_IRREG_RE = re.compile(r"нерегулярн|туристич|чартер|irregular|tourist", re.I)
_BUS_RE = re.compile(r"автобус|autokar|\bbus\b|busz|autocar", re.I)
_CAR_RE = re.compile(r"легков|osobow|személy|autoturism|\bcars?\b|szgk", re.I)
# Tonnage: «≤ 7,5», «до ≤ 7,5», «< 3,5», «3,5–7,5» → light cargo; «≥ 7,5», «> 7,5» → main (loaded) lane.
_LIGHT_RE = re.compile(r"(≤|<=|<|до)\s*(3[,.]5|7[,.]5)|3[,.]5\s*[-–]\s*7[,.]5|малотонаж", re.I)
_HEAVY_RE = re.compile(r"(≥|>=|>|понад)\s*7[,.]5|завантаж|loaded", re.I)
_TRUCK_RE = re.compile(r"вантаж|ciężar|ciezar|camion|tgk|truck|teher", re.I)


def classify_lane(label: str, vehicle_type: str | None = None, generic_bus: str = "other") -> str:
    """lane_category of one lane from its name (any of the source languages) and the queue's vehicle type.
    `generic_bus`: category of a bus lane without a qualifier (єЧерга's bus queue is the irregular one: its
    scheduled lanes say «за розкладом»). Unknown lanes are "other", never dropped."""
    s = label or ""
    # The queue's vehicle type decides only when the source gives the lane no name of its own (RO, HU, granica cars);
    # a named lane that matches nothing stays "other" instead of being passed off as the main lane.
    bare = not s.strip()
    if _TANKER_RE.search(s):
        return "tanker"
    if _PRIORITY_RE.search(s):
        return "priority_cargo"
    if _EMPTY_RE.search(s):
        return "empty_truck"
    if _BUS_RE.search(s) or _BUS_IRREG_RE.search(s) or (bare and vehicle_type == "bus"):
        if _BUS_IRREG_RE.search(s):
            return "bus_irregular"
        if _BUS_REG_RE.search(s):
            return "bus_regular"
        return generic_bus
    if _LIGHT_RE.search(s):
        return "light_cargo"
    if _HEAVY_RE.search(s):
        return "loaded_truck"
    if _TRUCK_RE.search(s) or (bare and vehicle_type == "truck"):
        return "loaded_truck"  # the main truck lane of the crossing (no tonnage / empty qualifier)
    if _CAR_RE.search(s) or (bare and vehicle_type == "car"):
        return "passenger"
    return "other"


def lane_meta(raw: dict[str, Any]) -> dict[str, Any]:
    """Safe raw_meta: at most MAX_LANE_META keys, strings cleaned to one line of ≤ 120 chars, no HTML."""
    out: dict[str, Any] = {}
    for k, v in raw.items():
        if len(out) >= MAX_LANE_META or not isinstance(k, str) or not re.fullmatch(r"[a-z_]{2,24}", k):
            continue
        if isinstance(v, bool):
            out[k] = v
        elif isinstance(v, int) and 0 <= v <= MAX_WAIT_MIN:
            out[k] = v
        elif isinstance(v, str):
            t = clean_text(re.sub(r"<[^>]*>", " ", v))
            if len(t) >= 2:
                out[k] = t
    return out


# --------------------------------------------------------------------------------------------------
# Value semantics: direction, wait kind, freshness threshold (mirrored in src/lib/status.ts)
# --------------------------------------------------------------------------------------------------

_NEIGHBOR_POLICE = ("Straż Graniczna", "Poliția de Frontieră", "Rendőrség")


def direction_of_source(source_name: str | None) -> str:
    """Direction of a queue from the source name (for history points and files written before `direction`).
    Neighbour police publish the queue to leave their country (EU → UA) unless the name says «вʼїзд до …»
    (entry into the neighbour country = UA → EU). єЧерга counts vehicles leaving Ukraine (UA → EU)."""
    s = source_name or ""
    if s.startswith(_NEIGHBOR_POLICE):
        return "exit" if "вʼїзд до" in s else "entry"
    return "exit"


def stale_after_for(source_name: str | None) -> int:
    """Minutes after which a value of this source is shown grey: aligned with how often the source updates."""
    return GRANICA_STALE_AFTER_MIN if (source_name or "").startswith("Straż Graniczna") else STALE_AFTER_MIN


def classify_wait(source_name: str | None, cnt: int | None, wait: int | None) -> str:
    """One of WAIT_KINDS for a published (cnt, wait) pair. Missing or unconfirmed values are never «0 min»."""
    s = source_name or ""
    if wait is None:
        return "no_data" if cnt is None else "unknown"
    if s.startswith("Straż Graniczna"):
        # Whole hours: «0:00» means «less than an hour».
        return "under_one_hour" if wait == 0 else "measured"
    if wait > 0:
        return "measured"
    # wait == 0
    if cnt is not None and cnt > 0:
        return "unknown"  # vehicles queue but the wait is 0: contradictory
    if s.startswith(("Poliția de Frontieră", "Rendőrség")):
        return "confirmed_zero"  # the police state the wait in minutes and say «0 min»
    # єЧерга 0 / 0 can mean «no queue registered in the e-queue», not «the border is empty».
    return "unknown"


@dataclass
class Context:
    checkpoints: list[dict]
    now: datetime
    offline_dir: Path | None
    matcher: "CheckpointMatcher"
    # Partial failures of the collector that is running (some sub-requests failed, others gave data).
    warnings: list[str] = field(default_factory=list)
    # Hosts that failed hard earlier in this run (network error after all attempts, or HTTP 401/403), with the reason.
    # Further requests to such a host fail at once: one unreachable server (politiadefrontiera.ro timing out on all
    # four views, 19.12.2026: 80 s) or a refusing API (back.echerha.gov.ua HTTP 403 on all three types, 18.12.2026)
    # costs one request, not one per view.
    failed_hosts: dict[str, str] = field(default_factory=dict)

    def http_get(self, url: str, headers: dict[str, str] | None = None, offline_name: str | None = None,
                 attempts: int = 1, timeout: float | None = None) -> bytes:
        """GET `url`. With attempts > 1, transient failures (RemoteDisconnected, connection reset, timeout,
        HTTP 429/5xx) are retried with exponential backoff (2–3 s, then 4–6 s, …, at most 8 s); other HTTP errors
        (403, 404, …) fail at once. `timeout` (seconds, per connect / read) defaults to HTTP_TIMEOUT_S."""
        if self.offline_dir is not None:
            if not offline_name:
                raise SourceUnavailable(f"offline mode: no saved response for {url}")
            p = self.offline_dir / offline_name
            if not p.exists():
                raise SourceUnavailable(f"offline mode: {p} not found")
            return p.read_bytes()
        host = urllib.parse.urlsplit(url).hostname or url
        if host in self.failed_hosts:
            raise SourceUnavailable(f"skipped {url}: {self.failed_hosts[host]} earlier in this run")
        attempts = max(1, attempts)
        for attempt in range(1, attempts + 1):
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
            try:
                with urllib.request.urlopen(req, timeout=timeout or HTTP_TIMEOUT_S) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                # The response body goes to the Actions log only, never into live_status.json.
                body = e.read(300).decode("utf-8", "replace").strip().replace("\n", " ")
                log(f"  HTTP {e.code} from {url}: {body[:200]}")
                if e.code in HTTP_RETRY_STATUS and attempt < attempts:
                    _retry_pause(url, attempt, attempts, f"HTTP {e.code}")
                    continue
                if e.code in (401, 403):
                    # Access refused: no retry and no workaround (no other headers, proxies or user agents). The
                    # diagnostics go to the Actions log; the last valid values stay in live_status.json.
                    log(f"  access refused by {host}: {http_refusal_diagnostics(e)}")
                    self.failed_hosts[host] = f"HTTP {e.code}"
                    raise SourceUnavailable(f"HTTP {e.code} {'Forbidden' if e.code == 403 else 'Unauthorized'} "
                                            f"from {url} (access refused; last values kept)") from e
                raise SourceUnavailable(f"HTTP {e.code} from {url}") from e
            except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError) as e:
                # RemoteDisconnected is both an http.client.HTTPException and a ConnectionResetError (OSError).
                why = _network_reason(e)
                if attempt < attempts:
                    _retry_pause(url, attempt, attempts, why)
                    continue
                self.failed_hosts[host] = f"network error ({why})"
                raise SourceUnavailable(f"network error for {url}: {why}"
                                        + (f" after {attempts} attempts" if attempts > 1 else "")) from e
        raise SourceUnavailable(f"network error for {url}")  # not reached


def _network_reason(e: BaseException) -> str:
    """«URLError (timeout)», «TimeoutError», «RemoteDisconnected»: the class plus the reason class of a URLError, so
    the log tells a timeout from a refused connection or a DNS failure."""
    name = type(e).__name__
    reason = getattr(e, "reason", None) if isinstance(e, urllib.error.URLError) else None
    if isinstance(reason, BaseException):
        return f"{name} ({type(reason).__name__})"
    if isinstance(reason, str) and reason:
        return f"{name} ({clean_text(reason, 40)})"
    return name


def http_refusal_diagnostics(e: urllib.error.HTTPError) -> str:
    """One log line on who refused a request: the server, CDN / WAF markers and Retry-After, never cookies or
    tokens. Helps to tell an expired ECHERHA_X_USER_AGENT (the API itself answers) from an IP / WAF block."""
    h = e.headers or {}
    get = (lambda k: h.get(k)) if hasattr(h, "get") else (lambda k: None)
    parts = []
    for key in ("Server", "Content-Type", "Retry-After", "CF-RAY", "X-Cache", "Via"):
        v = get(key)
        if v:
            parts.append(f"{key}={clean_text(v, 60)}")
    waf = any(get(k) for k in ("CF-RAY", "X-Sucuri-ID", "X-Iinfo")) or "cloudflare" in str(get("Server") or "").lower()
    parts.append("likely CDN/WAF block (runner IP or bot rules)" if waf
                 else "answered by the origin (credentials/headers rejected, or IP block)")
    return "; ".join(parts)


def _sleep(seconds: float) -> None:
    """time.sleep, patched out in tests."""
    time.sleep(seconds)


def _retry_pause(url: str, attempt: int, attempts: int, why: str) -> None:
    delay = min(HTTP_RETRY_MAX_DELAY_S, random.uniform(*HTTP_RETRY_DELAY_S) * 2 ** (attempt - 1))
    log(f"  {why} from {url} (attempt {attempt}/{attempts}), retrying in {delay:.1f} s")
    _sleep(delay)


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


def echerha_lane_id(row: dict) -> str | None:
    v = row.get("id")
    if isinstance(v, bool) or v is None:
        return None
    t = str(v).strip()
    return t if re.fullmatch(r"[A-Za-z0-9_-]{1,40}", t) else None


def _block_text(block: Any) -> str | None:
    if isinstance(block, dict):
        t = " ".join(str(block.get(k) or "") for k in ("label", "text")).strip()
        return t or None
    if isinstance(block, str):
        return block or None
    return None


def echerha_lane_meta(row: dict, title: str) -> dict[str, Any]:
    """Facts of an єЧерга lane that are not numbers: paused lane, the «notice» / «additional» texts of the timing
    block (e.g. «Проїзд за розкладом»), and «empty» for empty tankers (classified as tanker)."""
    meta: dict[str, Any] = {}
    if row.get("is_paused") is True:
        meta["paused"] = True
    timing = row.get("timing") if isinstance(row.get("timing"), dict) else {}
    for key in ("notice", "additional"):
        t = _block_text(timing.get(key))
        if t and "очікування" not in t.lower():
            meta[key] = t
    if _EMPTY_RE.search(title) and _TANKER_RE.search(title):
        meta["empty"] = True
    return lane_meta(meta)


def _echerha_rows(payload: Any) -> list[dict]:
    rows = [d for d in _iter_dicts(payload) if isinstance(_first(d, NAME_KEYS), str)
            and LANE_SPLIT.search(_first(d, NAME_KEYS))]
    return rows


ECHERHA_SAMPLE = "echerha_v5_sample.json"


def _offline_sample(ctx: Context, type_id: int) -> Any:
    """Offline mode only: when echerha_workload_{type_id}.json is not saved, the payload for this type from the
    combined, anonymised scripts/fixtures/echerha_v5_sample.json ({"workload": {"1": …, "2": …, "3": …}})."""
    if ctx.offline_dir is None or (ctx.offline_dir / f"echerha_workload_{type_id}.json").exists():
        return None
    p = ctx.offline_dir / ECHERHA_SAMPLE
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))["workload"][str(type_id)]
    except (KeyError, TypeError, json.JSONDecodeError) as e:
        raise SourceUnavailable(f"offline mode: {p.name} has no payload for type {type_id}") from e


def collect_echerha(ctx: Context) -> list[Observation]:
    xua = os.environ.get("ECHERHA_X_USER_AGENT", "").strip()
    if not xua and ctx.offline_dir is None:
        raise SourceDisabled(
            "ECHERHA_X_USER_AGENT is not set: back.echerha.gov.ua/api/v5/workload answers HTTP 400 without it"
        )
    wait_unit_env = os.environ.get("ECHERHA_WAIT_UNIT", "auto")  # auto | s | min
    out: list[Observation] = []
    errors: list[str] = []
    for type_id, vtype in ECHERHA_TYPES.items():
        try:
            sample = _offline_sample(ctx, type_id)
            if sample is not None:
                payload = sample
            else:
                raw = ctx.http_get(
                    ECHERHA_API.format(type_id=type_id),
                    headers={"X-User-Agent": xua, "X-Client-Locale": "uk", "Accept": "application/json"},
                    offline_name=f"echerha_workload_{type_id}.json",
                )
                payload = json.loads(raw)
        except (SourceUnavailable, json.JSONDecodeError) as e:
            errors.append(f"{vtype}: {e}")
            host = urllib.parse.urlsplit(ECHERHA_API).hostname or ""
            refusal = ctx.failed_hosts.get(host, "")
            if refusal:
                # One refused or unreachable request stands for all three types: no repeated hits on the API.
                skipped = [t for t in ECHERHA_TYPES.values() if t != vtype and not any(x.startswith(f"{t}:") for x in errors)]
                if refusal.startswith("HTTP 40"):
                    errors.append("the API refuses access: check the ECHERHA_X_USER_AGENT secret (README → єЧерга); "
                                  "an IP / WAF block of the runner also answers 403")
                if skipped:
                    log(f"  echerha: {', '.join(skipped)} skipped after {refusal}")
                break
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
            lane = Lane(label=title, vehicles_cnt=_to_int(_first(r, COUNT_KEYS)), wait_min=parse_duration_min(w, unit),
                        category=classify_lane(title, vtype, generic_bus="bus_irregular"),
                        source_lane_id=echerha_lane_id(r), meta=echerha_lane_meta(r, title))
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
        ctx.warnings.append(f"partial failure: {e}")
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
    raise SourceDisabled(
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
# Browser-like request headers: granica.gov.pl sometimes drops bare requests (RemoteDisconnected). The User-Agent
# stays the honest KordonLiveBot one (see docs/DATA_SOURCES_LEGAL_REVIEW.md).
GRANICA_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "pl-PL,pl;q=0.9,uk;q=0.8,en;q=0.7",
    "Upgrade-Insecure-Requests": "1",
    "Cache-Control": "no-cache",
}
GRANICA_ATTEMPTS = 3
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
            # «>7,5T DMC» / «≤7,5T DMC»: clean_text() strips angle brackets, so keep the meaning in words / ≤ ≥.
            lane_label = re.sub(r"\s*>=\s*", " ≥", re.sub(r"\s*<=\s*", " ≤", lane_label))
            lane_label = re.sub(r"\s*>\s*", " понад ", re.sub(r"\s*<\s*", " до ", lane_label)).strip()
            out.append(Observation(
                slug=cp["slug"], vehicle_type=vt, vehicles_cnt=None,
                wait_min=int(h) * 60 + int(mi),
                updated_at=when.astimezone(timezone.utc),
                source_name=GRANICA_SOURCE,
                lanes=[Lane(label=f"{name}{' · ' + lane_label if lane_label else ''}", vehicles_cnt=None,
                            wait_min=int(h) * 60 + int(mi), category=classify_lane(lane_label, vt))],
                direction="entry",  # WYJAZD Z RP: leaving Poland towards Ukraine
            ))
    if unmapped:
        log(f"  granica: unmapped crossings: {unmapped}")
    return out


def collect_granica(ctx: Context) -> list[Observation]:
    raw = ctx.http_get(GRANICA_URL, headers=GRANICA_HEADERS, offline_name="granica_ukraina.html",
                       attempts=GRANICA_ATTEMPTS)
    return parse_granica(raw, ctx.matcher, ctx.now)


# --------------------------------------------------------------------------------------------------
# Neighbour-side helpers (Romania, Hungary)
# --------------------------------------------------------------------------------------------------
#
# Neither source publishes a measurement time, so an observation gets the time this script read the page.
# Both publish two directions, and each becomes its own observation with its own source name: exit from the
# neighbour country (towards Ukraine, EU → UA, as on granica.gov.pl) and entry into it (from Ukraine, UA → EU).

NEIGHBOR_WAIT_RE = re.compile(r"(\d+)\s*(ore|oră|ora|h|óra|min|perc)\b", re.I)


def parse_neighbor_wait(text: str) -> int | None:
    """«Timp de așteptare 45 min.», «2 ore», «1 óra 30 perc», «60 perc» → minutes.
    «Nincs 15 percet meghaladó várakozás» (no wait over 15 min) → 15, the upper bound the police give."""
    t = _clean(text)
    if not t:
        return None
    if re.search(r"nincs\s+\d+\s+percet\s+meghalad", t, re.I):
        return int(re.search(r"\d+", t).group())
    total, found = 0, False
    for n, u in NEIGHBOR_WAIT_RE.findall(t):
        found = True
        total += int(n) * (60 if u.lower() in ("ore", "oră", "ora", "h", "óra") else 1)
    return total if found else None


def _split_directions(per_dir: dict[str, dict[tuple[str, str], list[Lane]]],
                      dir_info: dict[str, tuple[str, str]], when: datetime) -> list[Observation]:
    """per_dir[direction label][(slug, vtype)] = lanes; dir_info[label] = (direction, source name).
    One observation per (slug, vtype, direction): wait = the longest lane of that direction (as for єЧерга).
    Directions are never mixed: each observation carries only its own direction's lanes."""
    out = []
    for label, (direction, source_name) in dir_info.items():
        for key, lanes in per_dir.get(label, {}).items():
            waits = [l.wait_min for l in lanes if l.wait_min is not None]
            if not waits:
                continue
            out.append(Observation(slug=key[0], vehicle_type=key[1], vehicles_cnt=None, wait_min=max(waits),
                                   updated_at=when, source_name=source_name, lanes=list(lanes), direction=direction))
    return out


# --------------------------------------------------------------------------------------------------
# Collector d) Poliția de Frontieră Română (politiadefrontiera.ro)
# --------------------------------------------------------------------------------------------------
#
# Verified 16.12.2026 in a browser and with plain cookie-less GETs: «Trafic Online» is server-rendered
# (Apache, no Cloudflare, no captcha). The page embeds `var markers = [{"title": 'Siret', ..., "description":
# '<span …><i class="fa fa-truck"></i> Timp de așteptare 120 min.</span>…', "marker_color": 'red'}, …]`.
# Query parameters select the view statelessly: vt=1 cars (Autoturisme), vt=2 trucks (Camioane);
# dt=1 entry into Romania (Intrare), dt=2 exit from Romania (Ieșire, towards Ukraine/Moldova).
# Buses are not published. The list also holds RO–MD, RO–HU, RO–RS and RO–BG crossings; only names that
# match one of our UA–RO checkpoints are used. «Sighetu Marmației» and «Sighetu Marmației II» are two
# bridges of the one Solotvyno crossing. The Isaccea ferry is not one of the 43 road checkpoints.

RO_URL = os.environ.get("RO_TRAFIC_URL", "https://www.politiadefrontiera.ro/ro/traficonline/?vt={vt}&dt={dt}")
# The page answers in 0.5–1.5 s when healthy. On 19.12.2026 08:43 UTC every view hung until the 20 s timeout
# (4 × 20 s = 80 s of an 85 s run). Now: 10 s per connect / read, one retry after 2–3 s, and once the host has failed
# after both attempts the remaining views are skipped (Context.failed_hosts): at most ≈ 23 s for an unreachable server.
RO_TIMEOUT_S = 10
RO_ATTEMPTS = 2
RO_SOURCE = "Poliția de Frontieră Română (виїзд з Румунії)"
RO_SOURCE_IN = "Poliția de Frontieră Română (вʼїзд до Румунії)"
RO_VTYPES = {1: "car", 2: "truck"}
RO_DIRS = {2: "виїзд з Румунії", 1: "вʼїзд до Румунії"}  # main direction first
RO_MARKER_RE = re.compile(
    r"\"title\"\s*:\s*'(?P<title>[^']*)'.*?\"description\"\s*:\s*'(?P<desc>.*?)',\s*\"marker_color\"\s*:\s*'(?P<color>\w*)'",
    re.S,
)


def parse_ro_markers(raw: bytes) -> list[tuple[str, int | None, str]]:
    """→ [(crossing name, wait minutes or None, marker colour)]. Raises if the marker list is missing."""
    text = raw.decode("utf-8", "replace")
    if "var markers" not in text:
        raise SourceUnavailable("politiadefrontiera.ro: `var markers` not found (markup changed?)")
    out = []
    for m in RO_MARKER_RE.finditer(text):
        desc = re.sub(r"<[^>]+>", " ", m.group("desc"))
        wm = re.search(r"Timp de a\S*teptare\s+([^.<]*)", desc, re.I)
        out.append((_clean(m.group("title")), parse_neighbor_wait(wm.group(1)) if wm else None, m.group("color")))
    return out


def collect_ro(ctx: Context) -> list[Observation]:
    per_dir: dict[str, dict[tuple[str, str], list[Lane]]] = {}
    errors: list[str] = []
    unmapped: set[str] = set()
    for vt_id, vtype in RO_VTYPES.items():
        for dt_id, dir_label in RO_DIRS.items():
            try:
                raw = ctx.http_get(RO_URL.format(vt=vt_id, dt=dt_id), headers={"Accept": "text/html"},
                                   offline_name=f"ro_traficonline_vt{vt_id}_dt{dt_id}.html",
                                   attempts=RO_ATTEMPTS, timeout=RO_TIMEOUT_S)
                markers = parse_ro_markers(raw)
            except SourceUnavailable as e:
                errors.append(f"vt={vt_id} dt={dt_id}: {e}")
                continue
            for name, wait, _color in markers:
                cp = ctx.matcher.by_neighbor(re.sub(r"\s+II$", "", name), "RO")
                if not cp:
                    unmapped.add(name)
                    continue
                if wait is None:
                    continue  # «trafic suspendat temporar» or no value: no queue figure to show
                per_dir.setdefault(dir_label, {}).setdefault((cp["slug"], vtype), []).append(
                    Lane(label=f"{name} · {dir_label}", vehicles_cnt=None, wait_min=wait,
                         category=classify_lane("", vtype)))
    if not per_dir:
        raise SourceUnavailable("; ".join(errors) or "politiadefrontiera.ro: no UA–RO crossing found")
    for e in errors:
        log(f"  ro: partial failure: {e}")
        ctx.warnings.append(f"partial failure: {e}")
    if unmapped:
        log(f"  ro: {len(unmapped)} crossings outside the UA–RO checkpoints skipped")
    return _split_directions(per_dir, {RO_DIRS[2]: ("entry", RO_SOURCE), RO_DIRS[1]: ("exit", RO_SOURCE_IN)}, ctx.now)


# --------------------------------------------------------------------------------------------------
# Collector e) Rendőrség — Határinfó (police.hu)
# --------------------------------------------------------------------------------------------------
#
# Verified 16.12.2026 in a browser and with plain cookie-less GETs: the Határinfó page is server-rendered
# Drupal (nginx, no Cloudflare, no captcha). ?field_hat_rszakasz_value=ukrán határszakasz lists the 6 UA–HU
# crossings as accordion panels: «Záhony - Čop-» with «Várakozási idő Magyarország felől (ki)» (exit from
# Hungary, towards Ukraine) and «… felé (be)» (entry into Hungary). A value is either one text for the whole
# crossing («Nincs 15 percet meghaladó várakozás», «60 perc») or split by vehicle type in
# <div class="szgk"> (cars), <div class="busz">, <div class="tgk"> (trucks); an empty split div is left out.
# A whole-crossing value is applied to every vehicle type the checkpoint serves (src/data/checkpoints.json).

HU_URL = os.environ.get(
    "HU_HATARINFO_URL",
    "https://www.police.hu/hu/hirek-es-informaciok/hatarinfo?field_hat_rszakasz_value=ukr%C3%A1n%20hat%C3%A1rszakasz",
)
HU_SOURCE = "Rendőrség — Határinfó (виїзд з Угорщини)"
HU_SOURCE_IN = "Rendőrség — Határinfó (вʼїзд до Угорщини)"
HU_DIRS = {"ki": "виїзд з Угорщини", "be": "вʼїзд до Угорщини"}
HU_SPLIT = {"szgk": "car", "busz": "bus", "tgk": "truck"}


class _HuParser(HTMLParser):
    """→ panels: [{"name": str, "waits": {"ki"|"be": {"all"|"szgk"|"busz"|"tgk": text}}}]."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.panels: list[dict] = []
        self.in_title = False
        self.spans: list[str] = []
        self.capture: str | None = None  # "span" | "label" | "value"
        self.buf = ""
        self.dir: str | None = None
        self.value_depth = 0
        self.split: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k: (v or "") for k, v in attrs}
        cls = a.get("class", "")
        if tag == "div" and "panel-primary" in cls.split():
            self.panels.append({"name": "", "waits": {}})
        elif tag == "h5" and "panel-title" in cls:
            self.in_title, self.spans = True, []
        elif tag == "span" and self.in_title:
            self.capture, self.buf = "span", ""
        elif tag == "div" and "label" in cls.split():
            self.capture, self.buf = "label", ""
        elif tag == "div" and self.dir and self.capture is None and self.value_depth == 0:
            self.capture, self.buf, self.value_depth = "value", "", 1
            self.panels[-1]["waits"].setdefault(self.dir, {})
        elif tag == "div" and self.capture == "value":
            self.value_depth += 1
            if cls in HU_SPLIT:
                self.split, self.buf = cls, ""

    def handle_endtag(self, tag: str) -> None:
        if tag == "h5" and self.in_title:
            self.in_title = False
            if self.panels and self.spans:
                self.panels[-1]["name"] = self.spans[0]
        elif tag == "span" and self.capture == "span":
            self.spans.append(_clean(self.buf))
            self.capture = None
        elif tag == "div" and self.capture == "label":
            label = _clean(self.buf).lower()
            self.capture = None
            m = re.search(r"várakozási idő .*\((ki|be)\)", label)
            self.dir = m.group(1) if m and self.panels else None
        elif tag == "div" and self.capture == "value":
            self.value_depth -= 1
            waits = self.panels[-1]["waits"][self.dir]
            if self.split:
                if _clean(self.buf):
                    waits[self.split] = _clean(self.buf)
                self.split, self.buf = None, ""
            if self.value_depth == 0:
                if not waits and _clean(self.buf):
                    waits["all"] = _clean(self.buf)
                self.capture, self.dir = None, None

    def handle_data(self, data: str) -> None:
        if self.capture:
            self.buf += data


def parse_hu(raw: bytes) -> list[dict]:
    p = _HuParser()
    p.feed(raw.decode("utf-8", "replace"))
    panels = [x for x in p.panels if x["name"] and x["waits"]]
    if not panels:
        raise SourceUnavailable("police.hu: no Határinfó panels with waiting times found (markup changed?)")
    return panels


def _served_types(cp: dict) -> list[str]:
    v = cp.get("vehicles") or {}
    types = []
    if v.get("car"):
        types.append("car")
    if v.get("truck_under_7_5t") or v.get("truck_over_7_5t"):
        types.append("truck")
    if v.get("bus"):
        types.append("bus")
    return types


def collect_hu(ctx: Context) -> list[Observation]:
    raw = ctx.http_get(HU_URL, headers={"Accept": "text/html"}, offline_name="police_hu_ukraine.html")
    per_dir: dict[str, dict[tuple[str, str], list[Lane]]] = {}
    unmapped = []
    for panel in parse_hu(raw):
        hu_name = re.split(r"\s*[-–—]\s*", panel["name"].strip(" -–—"), maxsplit=1)[0]
        cp = ctx.matcher.by_neighbor(hu_name, "HU")
        if not cp:
            unmapped.append(panel["name"])
            continue
        for d, values in panel["waits"].items():
            dir_label = HU_DIRS[d]
            if "all" in values:
                pairs = [(vt, values["all"]) for vt in _served_types(cp)]
            else:
                pairs = [(HU_SPLIT[k], txt) for k, txt in values.items()]
            for vt, txt in pairs:
                wait = parse_neighbor_wait(txt)
                if wait is None:
                    continue
                per_dir.setdefault(dir_label, {}).setdefault((cp["slug"], vt), []).append(
                    Lane(label=f"{hu_name} · {dir_label}: {txt}", vehicles_cnt=None, wait_min=wait,
                         category=classify_lane("", vt), meta=lane_meta({"status_raw": txt})))
    if unmapped:
        log(f"  hu: unmapped crossings: {unmapped}")
    return _split_directions(per_dir, {HU_DIRS["ki"]: ("entry", HU_SOURCE), HU_DIRS["be"]: ("exit", HU_SOURCE_IN)},
                             ctx.now)


# --------------------------------------------------------------------------------------------------
# Moldova (border.gov.md) — no adapter
# --------------------------------------------------------------------------------------------------
#
# Checked 16.12.2026: border.gov.md publishes news, daily traffic totals («Situația la frontieră pentru 24 ore»)
# and a static Google My Maps of the crossings, but no waiting times per crossing and no open endpoint.
# There is nothing structured to parse, so no collector is registered. Moldovan checkpoints get data from
# єЧерга (trucks, buses, Reni – Giurgiulești cars) or stay grey.


# Priority order: the first source with an observation for (checkpoint, type) wins.
COLLECTORS: list[tuple[str, str, Callable[[Context], list[Observation]]]] = [
    ("echerha", ECHERHA_SOURCE, collect_echerha),
    ("dpsu", "ДПСУ", collect_dpsu),
    ("granica", "Straż Graniczna RP", collect_granica),
    ("ro", "Poliția de Frontieră Română", collect_ro),
    ("hu", "Rendőrség — Határinfó", collect_hu),
]


# --------------------------------------------------------------------------------------------------
# History and trend
# --------------------------------------------------------------------------------------------------


def load_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
        return default


# --------------------------------------------------------------------------------------------------
# Validation (mirrors liveStatusSchema in src/lib/schemas.ts)
# --------------------------------------------------------------------------------------------------

SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f<>]")


def clean_text(s: Any, limit: int = MAX_TEXT) -> str:
    """One-line plain text: no control characters or angle brackets, collapsed spaces, length-limited."""
    return re.sub(r"\s+", " ", _CTRL_RE.sub(" ", str(s))).strip()[:limit]


def public_error(e: BaseException) -> str:
    """Short message for live_status.json → sources[].error. Never a traceback or a response body."""
    if isinstance(e, SourceUnavailable):
        return clean_text(e, 200) or "source unavailable"
    return f"internal error ({type(e).__name__})"


def _int_or_none(v: Any, hi: int) -> tuple[bool, int | None]:
    if v is None:
        return True, None
    if isinstance(v, bool) or not isinstance(v, int):
        return False, None
    return 0 <= v <= hi, v


def valid_observation(o: Observation, slugs: set[str], now: datetime) -> str | None:
    """None when the observation can be published, else the reason it is anomalous."""
    if o.slug not in slugs:
        return "unknown checkpoint"
    if o.vehicle_type not in VEHICLE_TYPES:
        return f"unknown vehicle type {o.vehicle_type!r}"
    ok_c, cnt = _int_or_none(o.vehicles_cnt, MAX_VEHICLES)
    ok_w, wait = _int_or_none(o.wait_min, MAX_WAIT_MIN)
    if not ok_c or not ok_w:
        return f"value out of range (cnt={o.vehicles_cnt!r}, wait={o.wait_min!r})"
    if cnt is None and wait is None:
        return "no values"
    if not isinstance(o.updated_at, datetime) or o.updated_at.tzinfo is None:
        return "bad timestamp"
    if o.updated_at > now + timedelta(minutes=10):
        return f"timestamp in the future ({iso(o.updated_at)})"
    if o.updated_at < now - timedelta(hours=HISTORY_HOURS):
        return f"timestamp too old ({iso(o.updated_at)})"
    if not clean_text(o.source_name):
        return "no source name"
    return None


def valid_point(p: Any) -> bool:
    """A history point / last known value: {"t", "cnt", "wait", "src"}."""
    if not isinstance(p, dict) or not isinstance(p.get("t"), str) or not ISO_RE.match(p["t"]):
        return False
    ok_c, cnt = _int_or_none(p.get("cnt"), MAX_VEHICLES)
    ok_w, wait = _int_or_none(p.get("wait"), MAX_WAIT_MIN)
    return ok_c and ok_w and (cnt is not None or wait is not None) and bool(clean_text(p.get("src") or ""))


def validate_live(live: dict, checkpoints: list[dict]) -> list[str]:
    """Errors of the whole document against the live_status.json schema; [] when it can be written."""
    errs: list[str] = []
    if live.get("demo") is not False:
        errs.append("demo must be false")
    if not ISO_RE.match(str(live.get("generated_at", ""))):
        errs.append("generated_at")
    if not isinstance(live.get("stale_after_min"), int) or live["stale_after_min"] <= 0:
        errs.append("stale_after_min")
    ids = {c["slug"]: c["id"] for c in checkpoints}
    seen: set[str] = set()
    items = live.get("items")
    if not isinstance(items, list):
        return errs + ["items"]
    for i, it in enumerate(items):
        where = f"items[{i}]"
        direction = it.get("direction", direction_of_source(it.get("source_name")))
        key = f"{it.get('slug')}/{it.get('vehicle_type')}/{direction}"
        if direction not in DIRECTIONS:
            errs.append(f"{where}: direction")
        if "wait_kind" in it and it["wait_kind"] not in WAIT_KINDS:
            errs.append(f"{where}: wait_kind")
        if "stale_after_min" in it and (isinstance(it["stale_after_min"], bool) or not isinstance(it["stale_after_min"], int)
                                        or not 0 < it["stale_after_min"] <= 1440):
            errs.append(f"{where}: stale_after_min")
        if ids.get(it.get("slug")) != it.get("checkpoint_id") or not SLUG_RE.match(str(it.get("slug"))):
            errs.append(f"{where}: unknown checkpoint")
        if it.get("vehicle_type") not in VEHICLE_TYPES:
            errs.append(f"{where}: vehicle_type")
        if key in seen:
            errs.append(f"{where}: duplicate {key}")
        seen.add(key)
        ok_c, cnt = _int_or_none(it.get("official_vehicles_cnt"), MAX_VEHICLES)
        ok_w, wait = _int_or_none(it.get("official_wait_min"), MAX_WAIT_MIN)
        if not ok_c or not ok_w:
            errs.append(f"{where}: values")
        no_data = it.get("status") == "no_data"
        if it.get("status") not in (None, "no_data") or (no_data and (cnt is not None or wait is not None)):
            errs.append(f"{where}: status")
        if not no_data and cnt is None and wait is None:
            errs.append(f"{where}: no values")
        if no_data and it.get("wait_kind", "no_data") != "no_data":
            errs.append(f"{where}: wait_kind of a no_data item")
        if not ISO_RE.match(str(it.get("updated_at", ""))):
            errs.append(f"{where}: updated_at")
        src = it.get("source_name")
        if not isinstance(src, str) or len(src) < 2 or src != clean_text(src):
            errs.append(f"{where}: source_name")
        if it.get("trend") not in ("up", "stable", "down"):
            errs.append(f"{where}: trend")
        if "trend_delta_3h" in it and (not isinstance(it["trend_delta_3h"], int) or it.get("trend_delta_unit") not in ("vehicles", "min")):
            errs.append(f"{where}: trend_delta")
        if "lanes" in it:
            errs.extend(validate_lanes(it["lanes"], where))
    for s in live.get("sources", []):
        where = f"sources.{s.get('id')}"
        err = s.get("error")
        if err is not None and (not isinstance(err, str) or err != clean_text(err, 200) or "Traceback" in err):
            errs.append(f"{where}: error text")
        # ETL metrics (optional: files written before they existed have none).
        if "status" in s and s["status"] not in SOURCE_STATUSES:
            errs.append(f"{where}: status")
        for k in ("items_count", "duration_ms"):
            if k in s and (isinstance(s[k], bool) or not isinstance(s[k], int) or s[k] < 0):
                errs.append(f"{where}: {k}")
        if s.get("last_success_at") is not None and not ISO_RE.match(str(s["last_success_at"])):
            errs.append(f"{where}: last_success_at")
    etl = live.get("etl")
    if etl is not None:
        if not isinstance(etl, dict):
            errs.append("etl")
        else:
            for k in ("duration_ms", "fresh_items"):
                if isinstance(etl.get(k), bool) or not isinstance(etl.get(k), int) or etl[k] < 0:
                    errs.append(f"etl.{k}")
            if etl.get("status") not in ("ok", "alert"):
                errs.append("etl.status")
            probs = etl.get("problems")
            if not isinstance(probs, list) or any(not isinstance(p, str) or p != clean_text(p, 300) for p in probs):
                errs.append("etl.problems")
            if etl.get("last_alert_at") is not None and not ISO_RE.match(str(etl["last_alert_at"])):
                errs.append("etl.last_alert_at")
    return errs


def write_atomic(path: Path, text: str) -> None:
    """Write via a temporary file + rename, so a crash never leaves a half-written JSON behind."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def series_key(slug: str, vehicle_type: str, direction: str) -> str:
    """History / last-known key: "slug/type/direction"."""
    return f"{slug}/{vehicle_type}/{direction}"


def last_known_from_live(prev: Any) -> dict[str, dict]:
    """Last real values per "slug/type/direction" from the previous live_status.json (fallback when the history is
    lost). Files written before `direction` existed get it from the source name."""
    out: dict[str, dict] = {}
    if not isinstance(prev, dict) or prev.get("demo") is not False or not isinstance(prev.get("items"), list):
        return out
    for it in prev["items"]:
        if not isinstance(it, dict) or it.get("status") == "no_data":
            continue
        p = {"t": it.get("updated_at"), "cnt": it.get("official_vehicles_cnt"), "wait": it.get("official_wait_min"),
             "src": it.get("source_name")}
        if valid_point(p):
            d = it.get("direction") if it.get("direction") in DIRECTIONS else direction_of_source(p["src"])
            out[series_key(str(it.get("slug")), str(it.get("vehicle_type")), d)] = p
    return out


def update_history(history: dict, obs: list[Observation], now: datetime) -> dict:
    raw = history.get("series") if isinstance(history, dict) else None
    # A corrupted history file must not break the run: keep only well-formed points, in time order.
    # Keys written before directions were split ("slug/type") are moved to "slug/type/direction", the direction
    # of each point coming from its source name.
    series: dict[str, list[dict]] = {}
    for k, v in (raw.items() if isinstance(raw, dict) else []):
        if not isinstance(k, str) or not isinstance(v, list):
            continue
        parts = k.split("/")
        for p in v:
            if not valid_point(p):
                continue
            if len(parts) == 2:
                nk = series_key(parts[0], parts[1], direction_of_source(p["src"]))
            elif len(parts) == 3 and parts[2] in DIRECTIONS:
                nk = k
            else:
                continue
            series.setdefault(nk, []).append(p)
    series = {k: sorted(v, key=lambda p: p["t"]) for k, v in series.items()}
    for o in obs:
        key = series_key(o.slug, o.vehicle_type, o.direction)
        pts = series.setdefault(key, [])
        point = {"t": iso(o.updated_at), "cnt": o.vehicles_cnt, "wait": o.wait_min, "src": o.source_name}
        if pts and parse_iso(pts[-1]["t"]) >= o.updated_at:
            continue  # the source has not published a newer measurement
        pts.append(point)
    cutoff = now - timedelta(hours=HISTORY_HOURS)
    series = {k: [p for p in v if parse_iso(p["t"]) >= cutoff] for k, v in series.items()}
    series = {k: v for k, v in sorted(series.items()) if v}
    return {"updated_at": iso(now), "window_hours": HISTORY_HOURS, "series": series}


def public_history(history: dict, now: datetime) -> dict:
    """The last HISTORY_HOURS of data/queue_history.json in a compact form for the browser charts:
    {"generated_at", "window_hours", "fields": ["t", "cnt", "wait"], "series": {"slug/type/direction": [[unix_s, cnt, wait], …]}}.
    Facts only (measured points, no forecast). Thinned (every 2nd point) while larger than MAX_PUBLIC_HISTORY_BYTES."""
    cutoff = now - timedelta(hours=HISTORY_HOURS)
    series: dict[str, list[list[int | None]]] = {}
    raw = history.get("series") if isinstance(history, dict) else None
    for key, pts in sorted((raw or {}).items()):
        if not isinstance(key, str) or not re.fullmatch(r"[a-z0-9-]{3,80}/(car|truck|bus)/(exit|entry)", key) or not isinstance(pts, list):
            continue
        rows = []
        for p in pts:
            if not valid_point(p):
                continue
            t = parse_iso(p["t"])
            if t < cutoff or t > now + timedelta(minutes=10):
                continue
            rows.append([int(t.timestamp()), p.get("cnt"), p.get("wait")])
        rows.sort(key=lambda r: r[0])
        if rows:
            series[key] = rows
    doc = {"generated_at": iso(now), "window_hours": HISTORY_HOURS, "fields": ["t", "cnt", "wait"], "series": series}
    while len(json.dumps(doc, separators=(",", ":"))) > MAX_PUBLIC_HISTORY_BYTES and any(len(v) > 2 for v in series.values()):
        series = {k: (v[::2] + ([v[-1]] if len(v) % 2 == 0 else [])) if len(v) > 2 else v for k, v in series.items()}
        doc["series"] = series
    return doc


def validate_public_history(doc: Any) -> list[str]:
    """Errors of public/data/queue_history.json (mirrors publicHistorySchema in src/lib/schemas.ts)."""
    errs: list[str] = []
    if not isinstance(doc, dict) or not ISO_RE.match(str(doc.get("generated_at", ""))):
        return ["generated_at"]
    if doc.get("fields") != ["t", "cnt", "wait"]:
        errs.append("fields")
    series = doc.get("series")
    if not isinstance(series, dict):
        return errs + ["series"]
    for k, rows in series.items():
        if not re.fullmatch(r"[a-z0-9-]{3,80}/(car|truck|bus)/(exit|entry)", str(k)) or not isinstance(rows, list):
            errs.append(f"series.{k}")
            continue
        for r in rows:
            if (not isinstance(r, list) or len(r) != 3 or isinstance(r[0], bool) or not isinstance(r[0], int)
                    or not _int_or_none(r[1], MAX_VEHICLES)[0] or not _int_or_none(r[2], MAX_WAIT_MIN)[0]):
                errs.append(f"series.{k}: point {r!r}")
                break
    if len(json.dumps(doc, separators=(",", ":"))) > MAX_PUBLIC_HISTORY_BYTES:
        errs.append("too large")
    return errs


def write_public_history(history: dict, now: datetime, path: Path | None = None) -> bool:
    """Validated, atomic write of the public history slice; on a validation error the previous file stays."""
    doc = public_history(history, now)
    errs = validate_public_history(doc)
    if errs:
        log(f"  public history NOT written: {errs[:5]}")
        return False
    target = path or PUBLIC_HISTORY
    write_atomic(target, json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n")
    log(f"Wrote {target.name} ({sum(len(v) for v in doc['series'].values())} points)")
    return True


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


def build_live(checkpoints: list[dict], fresh: dict[tuple[str, str, str], Observation], history: dict,
               sources: list[dict], now: datetime, prev_known: dict[str, dict] | None = None) -> dict:
    """One item per (checkpoint, vehicle type, direction) that has a value. Each item carries its direction,
    the meaning of its value (wait_kind) and the freshness threshold of its source (stale_after_min)."""
    items = []
    for cp in checkpoints:
        for vt, direction in ((vt, d) for vt in VEHICLE_TYPES for d in DIRECTIONS):
            key = series_key(cp["slug"], vt, direction)
            pts = history["series"].get(key, [])
            o = fresh.get((cp["slug"], vt, direction))
            no_data = False
            if o:
                cur = {"t": iso(o.updated_at), "cnt": o.vehicles_cnt, "wait": o.wait_min, "src": clean_text(o.source_name)}
            else:
                # No fresh value: never overwrite the last known one with emptiness.
                cands = [p for p in (pts[-1] if pts else None, (prev_known or {}).get(key)) if p and valid_point(p)]
                last = max(cands, key=lambda p: p["t"], default=None)
                if last is None:
                    continue
                age = now - parse_iso(last["t"])
                if age > timedelta(hours=HISTORY_HOURS):
                    continue
                if age <= timedelta(hours=KEEP_LAST_KNOWN_HOURS):
                    cur = last  # last known value with its real timestamp → shown grey once stale
                else:
                    no_data, cur = True, {"t": last["t"], "cnt": None, "wait": None, "src": clean_text(last["src"])}
            trend, delta, unit = ("stable", None, "vehicles") if no_data else compute_trend(pts, cur)
            src = clean_text(cur["src"])
            item = {
                "checkpoint_id": cp["id"],
                "slug": cp["slug"],
                "vehicle_type": vt,
                "direction": direction,
                "official_vehicles_cnt": cur["cnt"],
                "official_wait_min": cur["wait"],
                "wait_kind": "no_data" if no_data else classify_wait(src, cur["cnt"], cur["wait"]),
                "source_name": src,
                "updated_at": cur["t"],
                "stale_after_min": stale_after_for(src),
                "trend": trend,
            }
            if no_data:
                item["status"] = "no_data"
            if delta is not None:
                item["trend_delta_3h"] = int(delta)
                item["trend_delta_unit"] = unit
            if o and o.lanes:
                lanes = public_lanes(o)
                if lanes:
                    item["lanes"] = lanes
            items.append(item)
    return {
        "demo": False,
        "note": "Офіційні дані: єЧерга (back.echerha.gov.ua), Straż Graniczna RP (granica.gov.pl), "
                "Poliția de Frontieră Română (politiadefrontiera.ro), Rendőrség (police.hu). "
                "Оновлюється автоматично кожні 30 хв через GitHub Actions.",
        "generated_at": iso(now),
        "stale_after_min": STALE_AFTER_MIN,
        "sources": sources,
        "items": items,
    }


def public_lanes(o: Observation) -> list[dict]:
    """items[].lanes of one observation: every lane the source published (no top-N cut, only the MAX_LANES sanity cap),
    each with its category, wait meaning and safe raw facts. The old keys (label, vehicles_cnt, wait_min) stay for
    older readers; name = label, vehicles = vehicles_cnt. A single plain lane (one car figure) adds nothing and is
    left out; a single lane with a category or a note (e.g. «≤ 7,5 т» on granica.gov.pl) is kept."""
    out: list[dict] = []
    for l in o.lanes:
        if not (_int_or_none(l.vehicles_cnt, MAX_VEHICLES)[0] and _int_or_none(l.wait_min, MAX_WAIT_MIN)[0]):
            continue
        name = clean_text(l.label)
        if len(name) < 2:
            continue
        cat = l.category if l.category in LANE_CATEGORIES else classify_lane(name, o.vehicle_type)
        lane: dict[str, Any] = {
            "label": name,
            "name": name,
            "lane_category": cat,
            "vehicles_cnt": l.vehicles_cnt,
            "vehicles": l.vehicles_cnt,
            "wait_min": l.wait_min,
            "wait_kind": classify_wait(o.source_name, l.vehicles_cnt, l.wait_min),
        }
        if l.source_lane_id:
            lane["source_lane_id"] = clean_text(l.source_lane_id, 40)
        meta = lane_meta(l.meta or {})
        if meta:
            lane["raw_meta"] = meta
        out.append(lane)
    if len(out) > MAX_LANES:
        log(f"  {o.slug}/{o.vehicle_type}: {len(out)} lanes, more than MAX_LANES={MAX_LANES}; extra lanes dropped")
        out = out[:MAX_LANES]
    if len(out) == 1 and out[0]["lane_category"] in ("passenger", "other") and "raw_meta" not in out[0]:
        return []
    return out


def validate_lanes(lanes: Any, where: str) -> list[str]:
    """Errors of items[].lanes (optional field; mirrors liveLaneSchema in src/lib/schemas.ts)."""
    if not isinstance(lanes, list) or len(lanes) > MAX_LANES:
        return [f"{where}: lanes"]
    errs: list[str] = []
    for j, l in enumerate(lanes):
        w = f"{where}.lanes[{j}]"
        if not isinstance(l, dict):
            errs.append(w)
            continue
        label = l.get("label")
        if not isinstance(label, str) or not 2 <= len(label) <= MAX_TEXT or label != clean_text(label):
            errs.append(f"{w}: label")
        if "name" in l and l["name"] != label:
            errs.append(f"{w}: name")
        if "lane_category" in l and l["lane_category"] not in LANE_CATEGORIES:
            errs.append(f"{w}: lane_category")
        for k, hi in (("vehicles_cnt", MAX_VEHICLES), ("vehicles", MAX_VEHICLES), ("wait_min", MAX_WAIT_MIN)):
            if k in l and not _int_or_none(l[k], hi)[0]:
                errs.append(f"{w}: {k}")
        if "wait_kind" in l and l["wait_kind"] not in WAIT_KINDS:
            errs.append(f"{w}: wait_kind")
        sid = l.get("source_lane_id")
        if sid is not None and (not isinstance(sid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", sid)):
            errs.append(f"{w}: source_lane_id")
        meta = l.get("raw_meta")
        if meta is not None and (not isinstance(meta, dict) or meta != lane_meta(meta)):
            errs.append(f"{w}: raw_meta")
    return errs


# --------------------------------------------------------------------------------------------------
# ETL metrics, degradation detection and alerts
# --------------------------------------------------------------------------------------------------


def previous_sources(prev: Any) -> dict[str, dict]:
    """sources[] of the previous real live_status.json by id, with last_success_at filled in for files written
    before the field existed (a source that was ok then succeeded at that file's generated_at)."""
    if not isinstance(prev, dict) or prev.get("demo") is not False or not isinstance(prev.get("sources"), list):
        return {}
    out: dict[str, dict] = {}
    gen = prev.get("generated_at")
    for s in prev["sources"]:
        if not isinstance(s, dict) or not isinstance(s.get("id"), str):
            continue
        s = dict(s)
        if "last_success_at" not in s and s.get("ok") is True and isinstance(gen, str) and ISO_RE.match(gen):
            s["last_success_at"] = gen
        out[s["id"]] = s
    return out


def _prev_count(prev: dict | None) -> int:
    if not prev:
        return 0
    v = prev.get("items_count", prev.get("items"))
    return v if isinstance(v, int) and not isinstance(v, bool) else 0


def source_status(name: str, label: str, *, obs_count: int, rejected: int, exc: BaseException | None,
                  warnings: list[str], prev: dict | None, duration_ms: int, now: datetime) -> dict:
    """One sources[] entry. Old fields (ok, items, error) are kept for older readers of the file.

    status:  ok        — data, nothing suspicious
             degraded  — no exception, but nothing usable / partial failure / sharp drop / mostly anomalous values
             error     — the collector raised (network, HTTP >= 400, changed markup, bug)
             disabled  — switched off on purpose (SourceDisabled): no public endpoint or required secret not set
    """
    entry: dict[str, Any] = {"id": name, "name": label}
    msg: str | None = None
    if isinstance(exc, SourceDisabled):
        status, msg = "disabled", public_error(exc)
    elif exc is not None:
        status, msg = "error", public_error(exc)
    elif obs_count == 0:
        status, msg = "degraded", "empty or anomalous response"
    else:
        status = "ok"
        prev_n = _prev_count(prev)
        if warnings:
            status, msg = "degraded", clean_text("; ".join(warnings), 200)
        elif prev_n >= DROP_MIN_PREVIOUS and obs_count < prev_n * DROP_RATIO:
            status, msg = "degraded", f"records dropped from {prev_n} to {obs_count}"
        elif rejected and rejected * 2 > obs_count + rejected:
            status, msg = "degraded", f"{rejected} of {obs_count + rejected} records rejected as anomalous"
    ok = obs_count > 0
    last = iso(now) if ok else (prev or {}).get("last_success_at")
    entry.update({
        "ok": ok,
        "items": obs_count,
        "status": status,
        "items_count": obs_count,
        "duration_ms": max(0, int(duration_ms)),
        "last_success_at": last if isinstance(last, str) and ISO_RE.match(last) else None,
    })
    if msg:
        entry["error"] = msg
    return entry


def run_collector(name: str, label: str, fn: Callable[[Context], list[Observation]], ctx: Context,
                  slugs: set[str], prev: dict | None) -> tuple[list[Observation], dict]:
    """Run one collector with timing; never raises. → (valid observations, sources[] entry)."""
    ctx.warnings = []
    exc: BaseException | None = None
    good: list[Observation] = []
    rejected = 0
    t0 = time.monotonic()
    try:
        obs = fn(ctx)
    except SourceUnavailable as e:
        exc = e
        log(f"[{name}] {'disabled' if isinstance(e, SourceDisabled) else 'unavailable'}: {e}")
    except Exception as e:  # noqa: BLE001 — a broken collector must never stop the others
        exc = e
        log(f"[{name}] FAILED: {type(e).__name__}: {e}")  # details stay in the Actions log
    else:
        for o in obs:
            why = valid_observation(o, slugs, ctx.now)
            if why:
                rejected += 1
                log(f"  skip {o.slug}/{o.vehicle_type}: {why}")
            else:
                good.append(o)
    duration_ms = round((time.monotonic() - t0) * 1000)
    status = source_status(name, label, obs_count=len(good), rejected=rejected, exc=exc, warnings=ctx.warnings,
                           prev=prev, duration_ms=duration_ms, now=ctx.now)
    if exc is None:
        if good:
            log(f"[{name}] {status['status']}: {len(good)} observations in {duration_ms} ms"
                + (f" ({status['error']})" if status.get("error") else ""))
        else:
            # Empty or entirely anomalous answer: treated as a failure, the last known values stay.
            log(f"[{name}] empty or anomalous response: last known values are kept")
    return good, status


def is_fresh_item(item: dict, now: datetime) -> bool:
    """Not no_data and younger than its source's freshness threshold."""
    limit = item.get("stale_after_min") or stale_after_for(item.get("source_name"))
    return item.get("status") != "no_data" and parse_iso(item["updated_at"]) >= now - timedelta(minutes=limit)


def count_fresh(live: dict, now: datetime) -> int:
    return sum(1 for i in live["items"] if is_fresh_item(i, now))


def etl_problems(sources: list[dict], fresh_items: int, min_fresh: int = MIN_FRESH_ITEMS) -> list[str]:
    """Human-readable (Ukrainian) problem lines; [] when the run is healthy. Disabled sources are not problems."""
    out = []
    for s in sources:
        st = s.get("status")
        if st not in ("error", "degraded"):
            continue
        last = s.get("last_success_at")
        since = f"останній успішний збір {last}" if last else "успішних зборів ще не було"
        what = "помилка" if st == "error" else "деградація"
        out.append(clean_text(f"{s.get('name') or s.get('id')} ({s.get('id')}): {what} — "
                              f"{s.get('error') or 'немає даних'}; записів: {s.get('items_count', 0)}; {since}", 300))
    if fresh_items < min_fresh:
        out.append(f"Свіжих записів лише {fresh_items} (мінімум {min_fresh}): на сайті багато сірих КПП")
    return out


def alert_signature(sources: list[dict], fresh_items: int, min_fresh: int = MIN_FRESH_ITEMS) -> str | None:
    """Identity of the current problem set (not of its exact numbers): a change re-alerts at once."""
    parts = sorted(f"{s.get('id')}:{s.get('status')}" for s in sources if s.get("status") in ("error", "degraded"))
    if fresh_items < min_fresh:
        parts.append("low_fresh")
    return ",".join(parts) or None


def should_alert(signature: str | None, prev_etl: Any, now: datetime,
                 repeat_hours: float = ALERT_REPEAT_HOURS) -> bool:
    """Alert on a new or changed problem at once; repeat an unchanged one every `repeat_hours`; never when healthy."""
    if not signature:
        return False
    if not isinstance(prev_etl, dict) or prev_etl.get("alert_signature") != signature:
        return True
    last = prev_etl.get("last_alert_at")
    if not isinstance(last, str) or not ISO_RE.match(last):
        return True  # the previous alert was not delivered (or Telegram was not configured then)
    return now - parse_iso(last) >= timedelta(hours=repeat_hours)


def build_alert_text(problems: list[str], *, generated_at: str, fresh_items: int, total_items: int,
                     duration_ms: int, url: str | None = None) -> str:
    lines = ["⚠️ Kordon Live: проблеми зі збором черг", ""]
    lines += [f"• {p}" for p in problems]
    lines += ["", f"Записів: {total_items}, свіжих: {fresh_items}. Тривалість збору: {duration_ms / 1000:.1f} с.",
              f"Запуск: {generated_at} (UTC)"]
    if url:
        lines.append(f"Лог: {url}")
    return "\n".join(lines)


def summary_line(sources: list[dict], live: dict, fresh_items: int, duration_ms: int, result: str) -> str:
    """One grep-able line for the Actions log: `SUMMARY: result=written ok=4 degraded=0 error=0 disabled=1 …`."""
    counts = {st: sum(1 for s in sources if s.get("status") == st) for st in SOURCE_STATUSES}
    problems = ",".join(f"{s.get('id')}:{s.get('status')}" for s in sources if s.get("status") in ("error", "degraded"))
    return (f"SUMMARY: result={result} ok={counts['ok']} degraded={counts['degraded']} error={counts['error']} "
            f"disabled={counts['disabled']} items={len(live.get('items', []))} fresh={fresh_items} "
            f"duration_ms={duration_ms}" + (f" problems={problems}" if problems else ""))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="do not write any file and send no alert")
    ap.add_argument("--only", help="comma-separated collectors to run: " + ",".join(n for n, _, _ in COLLECTORS))
    ap.add_argument("--offline", type=Path, help="read saved responses from this directory (sends no alert)")
    ap.add_argument("--now", help="override current time (ISO, UTC), for tests")
    ap.add_argument("--no-alert", action="store_true", help="never send a Telegram alert")
    ap.add_argument("--export-history", action="store_true",
                    help="only write public/data/queue_history.json from data/queue_history.json, then exit")
    args = ap.parse_args(argv)

    t_start = time.monotonic()
    now = parse_iso(args.now) if args.now else utcnow()
    if args.export_history:
        hist = load_json(HISTORY, {"series": {}})
        ref = parse_iso(hist["updated_at"]) if isinstance(hist, dict) and ISO_RE.match(str(hist.get("updated_at", ""))) and not args.now else now
        return 0 if write_public_history(hist, ref) else 1
    checkpoints = json.loads(CHECKPOINTS.read_text(encoding="utf-8"))
    ctx = Context(checkpoints=checkpoints, now=now, offline_dir=args.offline, matcher=CheckpointMatcher(checkpoints))
    only = set(args.only.split(",")) if args.only else None
    prev_live = load_json(LIVE, None)
    prev_src = previous_sources(prev_live)

    slugs = {c["slug"] for c in checkpoints}
    fresh: dict[tuple[str, str, str], Observation] = {}
    sources: list[dict] = []
    for name, label, fn in COLLECTORS:
        if only and name not in only:
            continue
        log(f"[{name}] collecting…")
        obs, status = run_collector(name, label, fn, ctx, slugs, prev_src.get(name))
        sources.append(status)
        for o in obs:
            fresh.setdefault((o.slug, o.vehicle_type, o.direction), o)

    history = update_history(load_json(HISTORY, {"series": {}}), list(fresh.values()), now)
    live = build_live(checkpoints, fresh, history, sources, now, last_known_from_live(prev_live))

    n_fresh = count_fresh(live, now)
    with_data = {i["slug"] for i in live["items"] if is_fresh_item(i, now)}
    log(f"Result: {len(live['items'])} items, {n_fresh} fresh, "
        f"{len(with_data)}/{len(checkpoints)} checkpoints with fresh data, the rest grey.")

    # ETL summary + alert (only on problems; an unchanged problem is repeated every ALERT_REPEAT_HOURS).
    duration_ms = round((time.monotonic() - t_start) * 1000)
    problems = etl_problems(sources, n_fresh)
    signature = alert_signature(sources, n_fresh)
    prev_etl = prev_live.get("etl") if isinstance(prev_live, dict) and prev_live.get("demo") is False else None
    last_alert_at = prev_etl.get("last_alert_at") if isinstance(prev_etl, dict) and signature \
        and prev_etl.get("alert_signature") == signature else None
    for p in problems:
        log(f"  ETL problem: {p}")
    if should_alert(signature, prev_etl, now):
        text = build_alert_text(problems, generated_at=iso(now), fresh_items=n_fresh, total_items=len(live["items"]),
                                duration_ms=duration_ms, url=run_url())
        if args.dry_run or args.offline is not None or args.no_alert:
            log("Telegram alert not sent (dry-run / offline / --no-alert). Text:\n" + text)
        elif telegram_config() is None:
            log("Telegram alert skipped: TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID are not set.")
        elif send_telegram(text):
            last_alert_at = iso(now)
    live["etl"] = {
        "duration_ms": duration_ms,
        "fresh_items": n_fresh,
        "min_fresh_items": MIN_FRESH_ITEMS,
        "status": "alert" if problems else "ok",
        "problems": problems,
        "alert_signature": signature,
        "last_alert_at": last_alert_at,
    }
    log(f"ETL: {duration_ms} ms, status {live['etl']['status']}, "
        + ", ".join(f"{s['id']}={s['status']}({s['items_count']}, {s['duration_ms']} ms)" for s in sources))

    errs = validate_live(live, checkpoints)
    if errs:
        log("live_status.json does not validate, nothing written (the previous file stays live):\n  " + "\n  ".join(errs[:30]))
        print(summary_line(sources, live, n_fresh, duration_ms, "invalid"), flush=True)
        return 1

    if args.dry_run:
        print(json.dumps(live, ensure_ascii=False, indent=2))
        log(summary_line(sources, live, n_fresh, duration_ms, "dry-run"))
        return 0
    write_atomic(LIVE, json.dumps(live, ensure_ascii=False, indent=2) + "\n")
    write_atomic(HISTORY, json.dumps(history, ensure_ascii=False, separators=(",", ":")) + "\n")
    log(f"Wrote {LIVE.relative_to(ROOT)} and {HISTORY.relative_to(ROOT)}")
    write_public_history(history, now)
    print(summary_line(sources, live, n_fresh, duration_ms, "written"), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
