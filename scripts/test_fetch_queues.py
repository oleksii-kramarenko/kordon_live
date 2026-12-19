"""Offline tests for scripts/fetch_queues.py.  Run: python3 -m unittest scripts/test_fetch_queues.py"""

from __future__ import annotations

import contextlib
import os
import io
import json
import sys
import tempfile
import unittest
import unittest.mock
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_queues as fq  # noqa: E402
import telegram_alert as ta  # noqa: E402

CPS = json.loads(fq.CHECKPOINTS.read_text(encoding="utf-8"))
M = fq.CheckpointMatcher(CPS)
NOW = datetime(2026, 12, 16, 20, 40, tzinfo=timezone.utc)
FIXTURES = Path(__file__).resolve().parent / "fixtures"

# Lane titles exactly as echerha.gov.ua/workload showed them on 16.12.2026.
ECHERHA_TITLES = {
    "Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)": "yahodyn-dorohusk",
    "Краківець – Корчова. Товари 1-24 групи УКТЗЕД (≥ 7,5 тонн)": "krakivets-korczowa",
    "Устилуг - Зосин. Автобуси (за розкладом)": "ustyluh-zosin",
    "Сокиряни - Окниця (для вантажівок ≥ 3,5 тонн)": "sokyriany-ocnita",
    "Малоярославець 1 – Чадир-Лунга.Автобуси (за розкладом)": "maloiaroslavets-pershyi-ceadir-lunga",
    "Нові Трояни – Чадир-Лунга (для вантажівок ≥ 3,5 тонн)": "novi-troiany-ceadir-lunga",
    "Серпневе 1 – Басараб'яска (для вантажівок ≥ 3,5 тонн)": "serpneve-basarabeasca",
    "Росошани – Бричень (для вантажівок ≥ 3,5 тонн)": "rossoshany-briceni",
    "Маяки-Удобне – Паланка. Автобуси": "maiaky-udobne-palanca",
    "Рава-Руська – Хребенне (для вантажівок ≥ 7,5 тонн)": "rava-ruska-hrebenne",
    "Ужгород - Вишнє Нємецьке. Автобуси (за розкладом)": "uzhhorod-vysne-nemecke",
    "Рені – Джурджулешти. Легкові авто": "reni-giurgiulesti",
    "Табаки – Мирне. Автобуси (за розкладом)": "tabaky-mirnoe",
}


class MatcherTest(unittest.TestCase):
    def test_echerha_titles(self):
        for title, slug in ECHERHA_TITLES.items():
            ua, nb = fq.split_lane_title(title)
            cp = M.by_ua_pair(ua, nb)
            self.assertIsNotNone(cp, title)
            self.assertEqual(cp["slug"], slug, title)

    def test_not_in_registry(self):
        # Orlivka – Isaccea is a ferry crossing, not one of the 43 road checkpoints.
        self.assertIsNone(M.by_ua_pair(*fq.split_lane_title("Орлівка – Ісакча (для вантажівок ≥ 3,5 тонн)")))

    def test_granica_names(self):
        for name in ["Dorohusk", "Zosin", "Dołhobyczów", "Hrebenne", "Budomierz", "Korczowa", "Medyka", "Malhowice", "Krościenko"]:
            self.assertIsNotNone(M.by_neighbor(name, "PL"), name)


class DurationTest(unittest.TestCase):
    def test_strings(self):
        self.assertEqual(fq.parse_duration_min("12 год 34 хв", "min"), 754)
        self.assertEqual(fq.parse_duration_min("5 дн 23 год", "min"), 5 * 1440 + 23 * 60)
        self.assertEqual(fq.parse_duration_min("0 хв", "min"), 0)
        self.assertEqual(fq.parse_duration_min("21:00", "min"), 1260)
        self.assertEqual(fq.parse_duration_min(3600, "s"), 60)


class GranicaTest(unittest.TestCase):
    def test_fixture(self):
        obs = fq.parse_granica((FIXTURES / "granica_ukraina.html").read_bytes(), M, NOW)
        by = {(o.slug, o.vehicle_type): o for o in obs}
        self.assertEqual(len(obs), 25)  # 9 crossings × 3 rows − 2 grey cells
        self.assertEqual(by[("krakivets-korczowa", "truck")].wait_min, 21 * 60)
        self.assertEqual(by[("shehyni-medyka", "car")].wait_min, 60)
        self.assertNotIn(("yahodyn-dorohusk", "car"), by)  # grey: no passenger traffic at Dorohusk
        self.assertNotIn(("nyzhankovychi-malhowice", "truck"), by)  # grey
        # 20:15 Warsaw (CET) = 19:15 UTC
        self.assertEqual(fq.iso(by[("yahodyn-dorohusk", "truck")].updated_at), "2026-12-16T19:15:00Z")


class EcherhaTest(unittest.TestCase):
    """First row: the real v5 layout (16.12.2026). The others: a flat layout the parser also accepts."""

    def test_synthetic_payload(self):
        payload = {"data": [
            # v5 layout as returned on 16.12.2026
            {"id": 88, "title": "Грушів – Будомєж (для вантажівок ≤ 7,5 тонн)", "is_paused": True, "for_vehicle_type": 1,
             "timing": {"header": {"text": "12 год 34 хв", "label": "Час очікування"}, "additional": None, "notice": None},
             "vehicle_in_active_queues_counts": 61},
            {"id": 1, "title": "Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)", "vehicles_count": 1214, "wait_time": 8280},
            {"id": 2, "title": "Ягодин – Дорогуськ (для порожніх вантажівок ≥ 7,5 тонн)", "vehicles_count": 1555, "wait_time": 13740},
            {"id": 3, "title": "Орлівка – Ісакча (для вантажівок ≥ 3,5 тонн)", "vehicles_count": 496, "wait_time": 6240},
        ]}
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "echerha_workload_1.json").write_text(json.dumps(payload, ensure_ascii=False))
            ctx = fq.Context(CPS, NOW, Path(d), M)
            obs = fq.collect_echerha(ctx)
        self.assertEqual(len(obs), 2)
        g = next(o for o in obs if o.slug == "hrushiv-budomierz")
        self.assertEqual((g.vehicles_cnt, g.wait_min), (61, 754))
        o = next(o for o in obs if o.slug == "yahodyn-dorohusk")
        self.assertEqual((o.slug, o.vehicle_type), ("yahodyn-dorohusk", "truck"))
        self.assertEqual(o.wait_min, 8280)  # main lane only, minutes (max ≤ 20160 → minutes)
        self.assertEqual(o.vehicles_cnt, 1214)
        self.assertEqual(len(o.lanes), 2)


class WaitSemanticsTest(unittest.TestCase):
    """wait_kind: a missing or unconfirmed value is never «0 min»; granica hours are «< 1 h»."""

    PL = "Straż Graniczna RP (виїзд з Польщі)"
    RO = "Poliția de Frontieră Română (виїзд з Румунії)"
    HU_IN = "Rendőrség — Határinfó (вʼїзд до Угорщини)"

    def test_classify(self):
        c = fq.classify_wait
        self.assertEqual(c(self.PL, None, 0), "under_one_hour")
        self.assertEqual(c(self.PL, None, 120), "measured")
        self.assertEqual(c("єЧерга", 126, 0), "unknown")      # vehicles queue but 0 min
        self.assertEqual(c("єЧерга", 0, 0), "unknown")        # 0 / 0 is not a confirmed empty border
        self.assertEqual(c("єЧерга", 10, 45), "measured")
        self.assertEqual(c(self.RO, None, 0), "confirmed_zero")
        self.assertEqual(c(self.HU_IN, None, 0), "confirmed_zero")
        self.assertEqual(c(self.RO, 5, 0), "unknown")
        self.assertEqual(c("єЧерга", None, None), "no_data")
        self.assertEqual(c("єЧерга", 12, None), "unknown")

    def test_stale_threshold_per_source(self):
        self.assertEqual(fq.stale_after_for(self.PL), 210)
        self.assertEqual(fq.stale_after_for("єЧерга"), 120)
        self.assertEqual(fq.stale_after_for(self.RO), 120)
        # A granica value 3 h old is still fresh, an єЧерга one is not.
        old = fq.iso(NOW - fq.timedelta(hours=3))
        self.assertTrue(fq.is_fresh_item({"updated_at": old, "source_name": self.PL, "stale_after_min": 210}, NOW))
        self.assertFalse(fq.is_fresh_item({"updated_at": old, "source_name": "єЧерга", "stale_after_min": 120}, NOW))
        self.assertTrue(fq.is_fresh_item({"updated_at": old, "source_name": self.PL}, NOW))  # older file: by source

    def test_directions(self):
        self.assertEqual(fq.direction_of_source("єЧерга"), "exit")
        self.assertEqual(fq.direction_of_source(self.PL), "entry")
        self.assertEqual(fq.direction_of_source(self.RO), "entry")
        self.assertEqual(fq.direction_of_source(self.HU_IN), "exit")

    def test_build_live_items_carry_semantics(self):
        fresh = {
            ("shehyni-medyka", "car", "entry"): fq.Observation("shehyni-medyka", "car", None, 0, NOW, self.PL, direction="entry"),
            ("shehyni-medyka", "truck", "exit"): fq.Observation("shehyni-medyka", "truck", 40, 0, NOW, "єЧерга"),
            ("shehyni-medyka", "truck", "entry"): fq.Observation("shehyni-medyka", "truck", None, 180, NOW, self.PL,
                                                                 direction="entry"),
        }
        hist = fq.update_history({"series": {}}, list(fresh.values()), NOW)
        live = fq.build_live(CPS, fresh, hist, [], NOW)
        items = {(i["vehicle_type"], i["direction"]): i for i in live["items"] if i["slug"] == "shehyni-medyka"}
        self.assertEqual(set(items), {("car", "entry"), ("truck", "exit"), ("truck", "entry")})
        self.assertEqual(items[("car", "entry")]["wait_kind"], "under_one_hour")
        self.assertEqual(items[("car", "entry")]["stale_after_min"], 210)
        self.assertEqual(items[("truck", "exit")]["wait_kind"], "unknown")
        self.assertEqual(items[("truck", "entry")]["wait_kind"], "measured")
        self.assertEqual(fq.validate_live(live, CPS), [])
        # Same (checkpoint, type, direction) twice is a duplicate; two directions are not.
        live["items"].append(dict(items[("truck", "exit")]))
        self.assertTrue(any("duplicate" in e for e in fq.validate_live(live, CPS)))

    def test_granica_fixture_semantics(self):
        obs = fq.parse_granica((FIXTURES / "granica_ukraina.html").read_bytes(), M, NOW)
        self.assertTrue(all(o.direction == "entry" for o in obs))
        for o in obs:
            kind = fq.classify_wait(o.source_name, o.vehicles_cnt, o.wait_min)
            self.assertEqual(kind, "under_one_hour" if o.wait_min == 0 else "measured")


class _Resp:
    def __init__(self, body: bytes):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, *a):
        return self.body


class RetryTest(unittest.TestCase):
    """granica.gov.pl: browser-like headers and up to 3 attempts on transient failures."""

    def setUp(self):
        self.ctx = fq.Context(CPS, NOW, None, M)
        self.sleeps: list[float] = []
        p = unittest.mock.patch.object(fq, "_sleep", self.sleeps.append)
        p.start()
        self.addCleanup(p.stop)

    def test_remote_disconnected_is_retried(self):
        import http.client
        calls = []

        def fake(req, timeout):
            calls.append(req)
            if len(calls) < 3:
                raise http.client.RemoteDisconnected("Remote end closed connection without response")
            return _Resp(b"ok")

        with unittest.mock.patch.object(fq.urllib.request, "urlopen", fake), contextlib.redirect_stderr(io.StringIO()):
            body = self.ctx.http_get("https://granica.gov.pl/x", headers=fq.GRANICA_HEADERS, attempts=fq.GRANICA_ATTEMPTS)
        self.assertEqual(body, b"ok")
        self.assertEqual(len(calls), 3)
        self.assertEqual(len(self.sleeps), 2)
        # Exponential backoff with jitter: 2–3 s, then 4–6 s.
        self.assertTrue(2.0 <= self.sleeps[0] <= 3.0)
        self.assertTrue(4.0 <= self.sleeps[1] <= 6.0)
        h = {k.lower(): v for k, v in calls[0].header_items()}
        self.assertIn("text/html", h["accept"])
        self.assertIn("pl", h["accept-language"])
        self.assertEqual(h["upgrade-insecure-requests"], "1")
        self.assertTrue(h["user-agent"].startswith("KordonLiveBot"))

    def test_gives_up_after_three_attempts(self):
        def fake(req, timeout):
            raise ConnectionResetError("reset")

        with unittest.mock.patch.object(fq.urllib.request, "urlopen", fake), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(fq.SourceUnavailable) as cm:
                self.ctx.http_get("https://granica.gov.pl/x", attempts=3)
        self.assertIn("after 3 attempts", str(cm.exception))
        self.assertEqual(len(self.sleeps), 2)

    def test_client_error_is_not_retried(self):
        calls = []

        def fake(req, timeout):
            calls.append(1)
            raise fq.urllib.error.HTTPError(req.full_url, 404, "Not Found", {}, io.BytesIO(b"nope"))

        with unittest.mock.patch.object(fq.urllib.request, "urlopen", fake), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(fq.SourceUnavailable):
                self.ctx.http_get("https://granica.gov.pl/x", attempts=3)
        self.assertEqual((len(calls), self.sleeps), (1, []))

    def test_server_error_is_retried(self):
        calls = []

        def fake(req, timeout):
            calls.append(1)
            if len(calls) == 1:
                raise fq.urllib.error.HTTPError(req.full_url, 503, "Unavailable", {}, io.BytesIO(b""))
            return _Resp(b"ok")

        with unittest.mock.patch.object(fq.urllib.request, "urlopen", fake), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(self.ctx.http_get("https://granica.gov.pl/x", attempts=3), b"ok")
        self.assertEqual(len(calls), 2)


class HostFailureTest(unittest.TestCase):
    """Incidents of 18–19.12.2026: echerha HTTP 403 on every type, politiadefrontiera.ro timing out on every view."""

    def setUp(self):
        self.ctx = fq.Context(CPS, NOW, None, M)
        self.sleeps: list[float] = []
        p = unittest.mock.patch.object(fq, "_sleep", self.sleeps.append)
        p.start()
        self.addCleanup(p.stop)
        self.calls: list[tuple[str, float]] = []

    def _patch(self, fake):
        return unittest.mock.patch.object(fq.urllib.request, "urlopen", fake)

    def test_backoff_is_capped(self):
        with unittest.mock.patch.object(fq.random, "uniform", lambda a, b: b):
            for attempt in range(1, 6):
                fq._retry_pause("https://x", attempt, 9, "t")
        self.assertEqual(self.sleeps, [3.0, 6.0, 8.0, 8.0, 8.0])

    def test_ro_timeouts_skip_the_remaining_views(self):
        def fake(req, timeout):
            self.calls.append((req.full_url, timeout))
            raise fq.urllib.error.URLError(TimeoutError("timed out"))

        with self._patch(fake), contextlib.redirect_stderr(io.StringIO()) as err:
            with self.assertRaises(fq.SourceUnavailable) as cm:
                fq.collect_ro(self.ctx)
        # Two attempts of the first view with the short timeout, then the other three views are skipped.
        self.assertEqual(len(self.calls), fq.RO_ATTEMPTS)
        self.assertTrue(all(t == fq.RO_TIMEOUT_S for _, t in self.calls))
        self.assertEqual(len(self.sleeps), 1)
        msg = str(cm.exception)
        self.assertIn("URLError (TimeoutError) after 2 attempts", msg)
        self.assertEqual(msg.count("skipped"), 3)
        self.assertIn("retrying", err.getvalue())

    def test_ro_transient_timeout_recovers(self):
        ok = (FIXTURES / "ro_traficonline_vt1_dt2.html").read_bytes()

        def fake(req, timeout):
            self.calls.append((req.full_url, timeout))
            if len(self.calls) == 1:
                raise TimeoutError("timed out")
            return _Resp(ok)

        with self._patch(fake), contextlib.redirect_stderr(io.StringIO()):
            obs = fq.collect_ro(self.ctx)
        self.assertEqual(len(self.calls), 5)  # 1 retry + 4 views
        self.assertTrue(obs)
        self.assertEqual(self.ctx.failed_hosts, {})

    def test_echerha_403_stops_after_one_request_and_explains(self):
        def fake(req, timeout):
            self.calls.append((req.full_url, timeout))
            raise fq.urllib.error.HTTPError(req.full_url, 403, "Forbidden", {"Server": "nginx"}, io.BytesIO(b"denied"))

        with unittest.mock.patch.dict(fq.os.environ, {"ECHERHA_X_USER_AGENT": "test"}), self._patch(fake), \
                contextlib.redirect_stderr(io.StringIO()) as err:
            with self.assertRaises(fq.SourceUnavailable) as cm:
                fq.collect_echerha(self.ctx)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.sleeps, [])  # a refusal is never retried
        msg = str(cm.exception)
        self.assertIn("HTTP 403 Forbidden", msg)
        self.assertIn("ECHERHA_X_USER_AGENT", msg)
        self.assertNotIn("denied", fq.public_error(cm.exception))
        log = err.getvalue()
        self.assertIn("Server=nginx", log)
        self.assertIn("answered by the origin", log)
        self.assertNotIn("test", log.replace("test_", ""))  # the secret value never reaches the log

    def test_cloudflare_refusal_is_recognised(self):
        e = fq.urllib.error.HTTPError("https://x", 403, "Forbidden", {"Server": "cloudflare", "CF-RAY": "abc"}, io.BytesIO(b""))
        self.assertIn("CDN/WAF", fq.http_refusal_diagnostics(e))

    def test_403_keeps_last_known_values(self):
        def fake(req, timeout):
            raise fq.urllib.error.HTTPError(req.full_url, 403, "Forbidden", {}, io.BytesIO(b""))

        prev = {"id": "echerha", "status": "ok", "items_count": 31, "last_success_at": "2026-06-10T09:00:00Z"}
        with unittest.mock.patch.dict(fq.os.environ, {"ECHERHA_X_USER_AGENT": "x"}), self._patch(fake), \
                contextlib.redirect_stderr(io.StringIO()):
            good, status = fq.run_collector("echerha", "єЧерга", fq.collect_echerha, self.ctx, {c["slug"] for c in CPS}, prev)
        self.assertEqual(good, [])
        self.assertEqual(status["status"], "error")
        self.assertEqual(status["last_success_at"], "2026-06-10T09:00:00Z")


class NeighborWaitTest(unittest.TestCase):
    def test_strings(self):
        self.assertEqual(fq.parse_neighbor_wait("120 min."), 120)
        self.assertEqual(fq.parse_neighbor_wait("2 ore"), 120)
        self.assertEqual(fq.parse_neighbor_wait("60 perc"), 60)
        self.assertEqual(fq.parse_neighbor_wait("1 óra 30 perc"), 90)
        self.assertEqual(fq.parse_neighbor_wait("Nincs 15 percet meghaladó várakozás"), 15)
        self.assertIsNone(fq.parse_neighbor_wait("Trafic suspendat temporar"))
        self.assertIsNone(fq.parse_neighbor_wait(""))


class RomaniaTest(unittest.TestCase):
    def test_fixture(self):
        obs = fq.collect_ro(fq.Context(CPS, NOW, FIXTURES, M))
        by = {(o.slug, o.vehicle_type): o for o in obs if o.direction == "entry"}
        out = {(o.slug, o.vehicle_type): o for o in obs if o.direction == "exit"}
        # Siret: exit from Romania (towards Ukraine) is the EU → UA item; entry into Romania is a separate
        # UA → EU item. Directions are never mixed in one item.
        siret = by[("porubne-siret", "truck")]
        self.assertEqual(siret.wait_min, 120)
        self.assertEqual(siret.source_name, fq.RO_SOURCE)
        self.assertNotIn("вʼїзд", " ".join(l.label for l in siret.lanes))
        siret_in = out[("porubne-siret", "truck")]
        self.assertEqual((siret_in.wait_min, siret_in.source_name), (30, fq.RO_SOURCE_IN))
        self.assertEqual(fq.direction_of_source(siret_in.source_name), "exit")
        self.assertEqual(fq.direction_of_source(siret.source_name), "entry")
        self.assertEqual(by[("porubne-siret", "car")].wait_min, 20)
        # Sighetu Marmației I and II are one checkpoint (Solotvyno): two lanes per direction.
        self.assertEqual(len(by[("solotvyno-sighetu-marmatiei", "car")].lanes), 2)
        # RO–MD crossings (Albița) and the Isaccea ferry are not among the UA–RO checkpoints.
        self.assertEqual({o.slug for o in obs} - {c["slug"] for c in CPS if c["country_to"] == "RO"}, set())
        # «Trafic suspendat temporar» gives no truck value for Vicovu de Sus.
        self.assertNotIn(("krasnoilsk-vicovu-de-sus", "truck"), by)
        self.assertTrue(all(o.updated_at == NOW and o.vehicles_cnt is None for o in obs))

    def test_missing_markers(self):
        with self.assertRaises(fq.SourceUnavailable):
            fq.parse_ro_markers(b"<html>Just a moment...</html>")


class HungaryTest(unittest.TestCase):
    def test_fixture(self):
        obs = fq.collect_hu(fq.Context(CPS, NOW, FIXTURES, M))
        by = {(o.slug, o.vehicle_type): o for o in obs if o.direction == "entry"}
        self.assertTrue(any(o.direction == "exit" and o.source_name == fq.HU_SOURCE_IN for o in obs))
        self.assertEqual({o.slug for o in obs} | {"chop-zahony"},
                         {c["slug"] for c in CPS if c["country_to"] == "HU"})
        # Záhony: only trucks have a split value in the exit-from-Hungary direction (60 perc); cars/buses have
        # no value in that direction, so they get no EU → UA observation.
        self.assertEqual(by[("chop-zahony", "truck")].wait_min, 60)
        self.assertNotIn(("chop-zahony", "car"), by)
        # Whole-crossing value «Nincs 15 percet…» → 15 min for every type the crossing serves.
        self.assertEqual(by[("luzhanka-beregsurany", "truck")].wait_min, 15)
        self.assertEqual(by[("kosyno-barabas", "bus")].wait_min, 15)
        self.assertNotIn(("kosyno-barabas", "truck"), by)  # Barabás serves no trucks
        self.assertEqual(by[("vylok-tiszabecs", "car")].source_name, fq.HU_SOURCE)

    def test_no_panels(self):
        with self.assertRaises(fq.SourceUnavailable):
            fq.parse_hu(b"<html><body>Access denied</body></html>")


class GracefulFallbackTest(unittest.TestCase):
    def test_offline_without_files(self):
        with tempfile.TemporaryDirectory() as d:
            ctx = fq.Context(CPS, NOW, Path(d), M)
            for fn in (fq.collect_ro, fq.collect_hu):
                with self.assertRaises(fq.SourceUnavailable):
                    fn(ctx)


class TrendTest(unittest.TestCase):
    def test_up_down_stable(self):
        pts = [{"t": "2026-12-16T17:30:00Z", "cnt": 100, "wait": 60, "src": "єЧерга"}]
        cur = {"t": "2026-12-16T20:30:00Z", "cnt": 150, "wait": 90, "src": "єЧерга"}
        self.assertEqual(fq.compute_trend(pts, cur), ("up", 50, "vehicles"))
        cur["cnt"] = 104
        self.assertEqual(fq.compute_trend(pts, cur)[0], "stable")
        cur["cnt"] = 40
        self.assertEqual(fq.compute_trend(pts, cur)[0], "down")

    def test_minutes_when_no_counts(self):
        pts = [{"t": "2026-12-16T17:15:00Z", "cnt": None, "wait": 240, "src": "g"}]
        cur = {"t": "2026-12-16T20:15:00Z", "cnt": None, "wait": 480, "src": "g"}
        self.assertEqual(fq.compute_trend(pts, cur), ("up", 240, "min"))

    def test_no_reference(self):
        cur = {"t": "2026-12-16T20:15:00Z", "cnt": 10, "wait": 5, "src": "g"}
        self.assertEqual(fq.compute_trend([], cur), ("stable", None, "vehicles"))


class LastKnownTest(unittest.TestCase):
    """A source outage must never blank out a checkpoint: last known value for 6 h, then "no_data"."""

    KEY = "krakivets-korczowa/truck/exit"

    def live_with_point(self, hours_ago: float, prev_known=None, history=True):
        t = fq.iso(NOW - fq.timedelta(hours=hours_ago))
        pt = {"t": t, "cnt": 120, "wait": 300, "src": "єЧерга"}
        hist = {"series": {self.KEY: [pt]} if history else {}}
        live = fq.build_live(CPS, {}, hist, [], NOW, prev_known)
        items = {f"{i['slug']}/{i['vehicle_type']}/{i['direction']}": i for i in live["items"]}
        return live, items.get(self.KEY), t

    def test_keeps_last_known_with_real_time(self):
        live, it, t = self.live_with_point(3)
        self.assertEqual((it["official_vehicles_cnt"], it["official_wait_min"], it["updated_at"]), (120, 300, t))
        self.assertNotIn("status", it)
        self.assertEqual(fq.validate_live(live, CPS), [])

    def test_no_data_after_6_hours(self):
        live, it, t = self.live_with_point(7)
        self.assertEqual(it["status"], "no_data")
        self.assertIsNone(it["official_wait_min"])
        self.assertIsNone(it["official_vehicles_cnt"])
        self.assertEqual(it["updated_at"], t)  # last real measurement time, not "now"
        self.assertEqual(fq.validate_live(live, CPS), [])

    def test_dropped_after_history_window(self):
        self.assertIsNone(self.live_with_point(30)[1])

    def test_previous_live_file_as_fallback(self):
        prev = {"demo": False, "items": [{"slug": "krakivets-korczowa", "vehicle_type": "truck", "official_vehicles_cnt": 7,
                                          "official_wait_min": 30, "source_name": "єЧерга",
                                          "updated_at": fq.iso(NOW - fq.timedelta(hours=1))}]}
        _, it, _ = self.live_with_point(5, fq.last_known_from_live(prev), history=False)
        self.assertEqual(it["official_vehicles_cnt"], 7)

    def test_anomalous_observations_rejected(self):
        slugs = {c["slug"] for c in CPS}
        ok = fq.Observation("krakivets-korczowa", "truck", 10, 60, NOW, "єЧерга")
        self.assertIsNone(fq.valid_observation(ok, slugs, NOW))
        for bad in (
            fq.Observation("nowhere", "truck", 10, 60, NOW, "єЧерга"),
            fq.Observation("krakivets-korczowa", "plane", 10, 60, NOW, "єЧерга"),
            fq.Observation("krakivets-korczowa", "truck", -1, 60, NOW, "єЧерга"),
            fq.Observation("krakivets-korczowa", "truck", None, 10**7, NOW, "єЧерга"),
            fq.Observation("krakivets-korczowa", "truck", None, None, NOW, "єЧерга"),
            fq.Observation("krakivets-korczowa", "truck", 10, 60, NOW + fq.timedelta(hours=1), "єЧерга"),
        ):
            self.assertIsNotNone(fq.valid_observation(bad, slugs, NOW), bad)

    def test_old_history_keys_are_migrated(self):
        old = {"series": {"krakivets-korczowa/truck": [{"t": "2026-12-16T19:00:00Z", "cnt": 5, "wait": 60, "src": "єЧерга"}],
                          "krakivets-korczowa/car": [{"t": "2026-12-16T19:00:00Z", "cnt": None, "wait": 0,
                                                      "src": "Straż Graniczna RP (виїзд з Польщі)"}]}}
        h = fq.update_history(old, [], NOW)
        self.assertEqual(set(h["series"]), {"krakivets-korczowa/truck/exit", "krakivets-korczowa/car/entry"})

    def test_corrupted_history_is_ignored(self):
        h = fq.update_history({"series": {self.KEY: [{"t": "garbage"}, {"t": "2026-12-16T20:00:00Z", "cnt": "1<b>", "wait": 5, "src": "x"}]}}, [], NOW)
        self.assertEqual(h["series"], {})


class PublicErrorTest(unittest.TestCase):
    def test_no_body_or_traceback(self):
        self.assertEqual(fq.public_error(ValueError("Traceback (most recent call last): <html>secret</html>")),
                         "internal error (ValueError)")
        msg = fq.public_error(fq.SourceUnavailable("HTTP 503 from https://x.test/\n<script>alert(1)</script>"))
        self.assertNotIn("<", msg)
        self.assertNotIn("\n", msg)

    def test_validate_rejects_html_in_source(self):
        live = {"demo": False, "generated_at": fq.iso(NOW), "stale_after_min": 120, "sources": [],
                "items": [{"checkpoint_id": "ua-pl-06", "slug": "krakivets-korczowa", "vehicle_type": "car",
                           "official_vehicles_cnt": 1, "official_wait_min": 1, "source_name": "<img src=x onerror=alert(1)>",
                           "updated_at": fq.iso(NOW), "trend": "stable"}]}
        self.assertTrue(fq.validate_live(live, CPS))


def _obs(slug="krakivets-korczowa", vt="truck", cnt=10, wait=60, when=NOW, src="єЧерга"):
    return fq.Observation(slug, vt, cnt, wait, when, src)


class EtlMetricsTest(unittest.TestCase):
    """sources[] entries: status, items_count, duration_ms, last_success_at (no network: fake collectors)."""

    SLUGS = {c["slug"] for c in CPS}

    def run_fake(self, fn, prev=None):
        ctx = fq.Context(CPS, NOW, None, M)
        return fq.run_collector("granica", "Straż Graniczna RP", fn, ctx, self.SLUGS, prev)

    def test_ok_source(self):
        obs, s = self.run_fake(lambda ctx: [_obs(), _obs(vt="car")])
        self.assertEqual(len(obs), 2)
        self.assertEqual((s["status"], s["ok"], s["items"], s["items_count"]), ("ok", True, 2, 2))
        self.assertEqual(s["last_success_at"], fq.iso(NOW))
        self.assertIsInstance(s["duration_ms"], int)
        self.assertGreaterEqual(s["duration_ms"], 0)
        self.assertNotIn("error", s)

    def test_duration_is_measured(self):
        clock = iter([100.0, 100.25])
        with unittest.mock.patch.object(fq.time, "monotonic", lambda: next(clock)):
            _, s = self.run_fake(lambda ctx: [_obs()])
        self.assertEqual(s["duration_ms"], 250)

    def test_error_keeps_previous_last_success(self):
        def boom(ctx):
            raise fq.SourceUnavailable("HTTP 503 from https://granica.gov.pl/")
        prev = {"id": "granica", "status": "ok", "items_count": 25, "last_success_at": "2026-12-16T18:00:00Z"}
        obs, s = self.run_fake(boom, prev)
        self.assertEqual(obs, [])
        self.assertEqual((s["status"], s["ok"], s["items_count"]), ("error", False, 0))
        self.assertEqual(s["last_success_at"], "2026-12-16T18:00:00Z")
        self.assertIn("HTTP 503", s["error"])

    def test_crash_in_collector_is_error_without_traceback(self):
        def bug(ctx):
            raise KeyError("secret detail")
        _, s = self.run_fake(bug)
        self.assertEqual(s["status"], "error")
        self.assertEqual(s["error"], "internal error (KeyError)")
        self.assertIsNone(s["last_success_at"])

    def test_zero_records_is_degraded(self):
        prev = {"id": "granica", "items": 25, "ok": True, "last_success_at": "2026-12-16T20:10:00Z"}
        _, s = self.run_fake(lambda ctx: [], prev)
        self.assertEqual((s["status"], s["ok"], s["items_count"]), ("degraded", False, 0))
        self.assertEqual(s["last_success_at"], "2026-12-16T20:10:00Z")

    def test_all_anomalous_is_degraded(self):
        _, s = self.run_fake(lambda ctx: [_obs(cnt=-5), _obs(slug="nowhere")])
        self.assertEqual((s["status"], s["items_count"]), ("degraded", 0))

    def test_sharp_drop_is_degraded(self):
        prev = {"id": "granica", "items_count": 25}
        _, s = self.run_fake(lambda ctx: [_obs()], prev)
        self.assertEqual((s["status"], s["ok"]), ("degraded", True))
        self.assertIn("from 25 to 1", s["error"])
        # A small source (previous run < DROP_MIN_PREVIOUS) is not judged by the ratio.
        _, s = self.run_fake(lambda ctx: [_obs()], {"id": "granica", "items_count": 3})
        self.assertEqual(s["status"], "ok")

    def test_partial_failure_is_degraded(self):
        def partial(ctx):
            ctx.warnings.append("partial failure: bus: HTTP 500")
            return [_obs()]
        _, s = self.run_fake(partial)
        self.assertEqual(s["status"], "degraded")
        self.assertIn("bus: HTTP 500", s["error"])

    def test_disabled_sources(self):
        _, s = self.run_fake(fq.collect_dpsu)
        self.assertEqual((s["status"], s["ok"]), ("disabled", False))
        with unittest.mock.patch.dict(fq.os.environ, {"ECHERHA_X_USER_AGENT": ""}):
            _, s = self.run_fake(fq.collect_echerha)
        self.assertEqual(s["status"], "disabled")
        self.assertTrue(issubclass(fq.SourceDisabled, fq.SourceUnavailable))

    def test_previous_sources_backfill(self):
        prev = {"demo": False, "generated_at": "2026-12-16T20:00:00Z", "sources": [
            {"id": "granica", "name": "g", "ok": True, "items": 25},
            {"id": "dpsu", "name": "d", "ok": False, "items": 0, "error": "x"}]}
        p = fq.previous_sources(prev)
        self.assertEqual(p["granica"]["last_success_at"], "2026-12-16T20:00:00Z")
        self.assertNotIn("last_success_at", p["dpsu"])
        self.assertEqual(fq.previous_sources({"demo": True, "sources": []}), {})

    def test_live_with_metrics_validates(self):
        _, s1 = self.run_fake(lambda ctx: [_obs()])
        live = fq.build_live(CPS, {}, {"series": {}}, [s1], NOW)
        live["etl"] = {"duration_ms": 5, "fresh_items": 0, "min_fresh_items": 15, "status": "alert",
                       "problems": ["x"], "alert_signature": "low_fresh", "last_alert_at": None}
        self.assertEqual(fq.validate_live(live, CPS), [])
        live["sources"][0]["status"] = "broken"
        live["etl"]["duration_ms"] = -1
        errs = fq.validate_live(live, CPS)
        self.assertIn("sources.granica: status", errs)
        self.assertIn("etl.duration_ms", errs)


def _src(id_, status, items=0, last=None, error=None):
    s = {"id": id_, "name": id_.upper(), "ok": items > 0, "items": items, "status": status, "items_count": items,
         "duration_ms": 10, "last_success_at": last}
    if error:
        s["error"] = error
    return s


class AlertTest(unittest.TestCase):
    HEALTHY = [_src("echerha", "ok", 31), _src("dpsu", "disabled", error="no endpoint"), _src("granica", "ok", 25)]

    def test_no_alert_when_healthy(self):
        self.assertEqual(fq.etl_problems(self.HEALTHY, 60), [])
        self.assertIsNone(fq.alert_signature(self.HEALTHY, 60))
        self.assertFalse(fq.should_alert(None, None, NOW))

    def test_disabled_source_is_not_a_problem(self):
        self.assertEqual(fq.etl_problems([_src("dpsu", "disabled", error="x")], 40), [])

    def test_error_and_degraded_and_low_fresh(self):
        srcs = [_src("echerha", "error", last="2026-12-16T19:00:00Z", error="HTTP 503 from https://x.test/"),
                _src("ro", "degraded", error="empty or anomalous response"), _src("granica", "ok", 25)]
        probs = fq.etl_problems(srcs, 9)
        self.assertEqual(len(probs), 3)
        self.assertIn("ECHERHA (echerha): помилка — HTTP 503", probs[0])
        self.assertIn("останній успішний збір 2026-12-16T19:00:00Z", probs[0])
        self.assertIn("RO (ro): деградація — empty or anomalous response", probs[1])
        self.assertIn("успішних зборів ще не було", probs[1])
        self.assertIn("Свіжих записів лише 9 (мінімум 15)", probs[2])
        self.assertEqual(fq.alert_signature(srcs, 9), "echerha:error,ro:degraded,low_fresh")

    def test_low_fresh_alone_alerts(self):
        self.assertEqual(fq.alert_signature(self.HEALTHY, 14), "low_fresh")
        self.assertIsNone(fq.alert_signature(self.HEALTHY, 15))

    def test_repeat_throttling(self):
        sig = "echerha:error"
        self.assertTrue(fq.should_alert(sig, None, NOW))  # first time
        sent = {"alert_signature": sig, "last_alert_at": fq.iso(NOW - fq.timedelta(hours=1))}
        self.assertFalse(fq.should_alert(sig, sent, NOW))  # same problem, sent 1 h ago
        self.assertTrue(fq.should_alert("echerha:error,ro:degraded", sent, NOW))  # changed → at once
        old = {"alert_signature": sig, "last_alert_at": fq.iso(NOW - fq.timedelta(hours=fq.ALERT_REPEAT_HOURS))}
        self.assertTrue(fq.should_alert(sig, old, NOW))  # reminder
        self.assertTrue(fq.should_alert(sig, {"alert_signature": sig, "last_alert_at": None}, NOW))  # not delivered

    def test_alert_text(self):
        text = fq.build_alert_text(["єЧерга (echerha): помилка — HTTP 503"], generated_at="2026-12-16T20:40:00Z",
                                   fresh_items=12, total_items=40, duration_ms=13120,
                                   url="https://github.com/o/r/actions/runs/1")
        self.assertTrue(text.startswith("⚠️ Kordon Live: проблеми зі збором черг"))
        self.assertIn("• єЧерга (echerha): помилка — HTTP 503", text)
        self.assertIn("Записів: 40, свіжих: 12. Тривалість збору: 13.1 с.", text)
        self.assertIn("Лог: https://github.com/o/r/actions/runs/1", text)


class _FakeResponse:
    def __init__(self, body: bytes):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self.body


class TelegramTest(unittest.TestCase):
    ENV = {"TELEGRAM_BOT_TOKEN": "123:SECRET-TOKEN", "TELEGRAM_CHAT_ID": "-100500"}

    def test_skipped_without_secrets(self):
        called = []
        self.assertFalse(ta.send_telegram("x", env={}, opener=lambda *a, **k: called.append(1)))
        self.assertFalse(ta.send_telegram("x", env={"TELEGRAM_BOT_TOKEN": "t"}, opener=lambda *a, **k: called.append(1)))
        self.assertEqual(called, [])

    def test_request_shape(self):
        seen = {}

        def opener(req, timeout):
            seen["url"], seen["data"], seen["method"] = req.full_url, req.data, req.get_method()
            return _FakeResponse(b'{"ok": true, "result": {}}')

        self.assertTrue(ta.send_telegram("Привіт", env=self.ENV, opener=opener))
        self.assertEqual(seen["url"], "https://api.telegram.org/bot123:SECRET-TOKEN/sendMessage")
        self.assertEqual(seen["method"], "POST")
        form = ta.urllib.parse.parse_qs(seen["data"].decode())
        self.assertEqual(form["chat_id"], ["-100500"])
        self.assertEqual(form["text"], ["Привіт"])

    def test_failures_never_raise_or_leak_token(self):
        def http_error(req, timeout):
            raise ta.urllib.error.HTTPError(req.full_url, 401, "Unauthorized", {}, None)

        def net_error(req, timeout):
            raise ta.urllib.error.URLError("dns")

        for opener in (http_error, net_error, lambda req, timeout: _FakeResponse(b'{"ok": false}')):
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                self.assertFalse(ta.send_telegram("x", env=self.ENV, opener=opener))
            self.assertNotIn("SECRET-TOKEN", buf.getvalue())
            self.assertIn("Telegram alert failed", buf.getvalue())

    def test_failure_text(self):
        env = {"GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_ID": "42",
               "GITHUB_EVENT_NAME": "schedule", **self.ENV}
        text = ta.failure_text(env)
        self.assertIn("збій оновлення черг", text)
        self.assertIn("Лог: https://github.com/o/r/actions/runs/42", text)
        self.assertNotIn("SECRET-TOKEN", text)


if __name__ == "__main__":
    unittest.main()


# --------------------------------------------------------------------------------------------------
# Sprint 17.12.2026: єЧерга v5 sample, ambiguous values, partial failures, SUMMARY line, Python ↔ TS contract
# --------------------------------------------------------------------------------------------------

ROOT = Path(__file__).resolve().parent.parent
CONTRACT = ROOT / "tests" / "fixtures" / "live_status_contract.json"
CASES = ROOT / "tests" / "fixtures" / "live_status_cases.json"


class EcherhaV5SampleTest(unittest.TestCase):
    """scripts/fixtures/echerha_v5_sample.json: anonymised v5 payloads for type 1 (trucks), 2 (buses), 3 (cars)."""

    def collect(self):
        ctx = fq.Context(CPS, NOW, FIXTURES, M)
        obs = fq.collect_echerha(ctx)
        return {(o.slug, o.vehicle_type): o for o in obs}, ctx

    def test_sample_parses(self):
        by, ctx = self.collect()
        self.assertEqual(ctx.warnings, [])
        self.assertEqual(set(by), {
            ("yahodyn-dorohusk", "truck"), ("krakivets-korczowa", "truck"), ("sokyriany-ocnita", "truck"),
            ("maiaky-udobne-palanca", "bus"), ("reni-giurgiulesti", "car"),
        })
        y = by[("yahodyn-dorohusk", "truck")]
        # Main lane only (the empty-trucks lane is a special queue), «1 дн 2 год 15 хв» = 1575 min.
        self.assertEqual((y.vehicles_cnt, y.wait_min, len(y.lanes)), (640, 1575, 2))
        k = by[("krakivets-korczowa", "truck")]
        self.assertEqual((k.vehicles_cnt, k.wait_min), (312, 845))  # the УКТЗЕД goods lane is not the main one
        self.assertTrue(all(o.direction == "exit" and o.source_name == "єЧерга" for o in by.values()))

    def test_ambiguous_values(self):
        by, _ = self.collect()
        s = by[("sokyriany-ocnita", "truck")]
        # 12 vehicles but «0 хв»: contradictory → unknown, never a green «0 хв».
        self.assertEqual(fq.classify_wait(s.source_name, s.vehicles_cnt, s.wait_min), "unknown")
        b = by[("maiaky-udobne-palanca", "bus")]
        # єЧерга 0 / 0 means «nothing registered in the e-queue», not «the border is empty».
        self.assertEqual(fq.classify_wait(b.source_name, b.vehicles_cnt, b.wait_min), "unknown")
        # «—» (paused lane) and a scheduled bus lane without a waiting block publish no figure at all.
        self.assertNotIn(("rossoshany-briceni", "truck"), by)
        self.assertNotIn(("uzhhorod-vysne-nemecke", "bus"), by)
        r = by[("reni-giurgiulesti", "car")]
        self.assertEqual(fq.classify_wait(r.source_name, r.vehicles_cnt, r.wait_min), "measured")

    def test_saved_workload_file_wins_over_sample(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "echerha_v5_sample.json").write_text((FIXTURES / "echerha_v5_sample.json").read_text(encoding="utf-8"))
            (Path(d) / "echerha_workload_3.json").write_text(json.dumps({"data": [
                {"title": "Рені – Джурджулешти. Легкові авто",
                 "timing": {"header": {"label": "Час очікування", "text": "2 год"}}, "vehicle_in_active_queues_counts": 30}]},
                ensure_ascii=False))
            obs = fq.collect_echerha(fq.Context(CPS, NOW, Path(d), M))
        car = next(o for o in obs if o.vehicle_type == "car")
        self.assertEqual(car.wait_min, 120)


class AmbiguousValuesTest(unittest.TestCase):
    """«0», «-», «brak danych», empty cells and huge numbers in every adapter."""

    def test_duration_strings(self):
        for v in ("-", "—", "", "brak danych", None, True):
            self.assertIsNone(fq.parse_duration_min(v, "min"), v)
        self.assertEqual(fq.parse_duration_min("0 хв", "min"), 0)

    def test_neighbor_strings(self):
        for v in ("-", "", "trafic suspendat temporar", "nincs adat"):
            self.assertIsNone(fq.parse_neighbor_wait(v), v)
        self.assertEqual(fq.parse_neighbor_wait("0 min"), 0)

    def test_granica_brak_danych_and_empty_cells(self):
        html = """<html><body>Stan na: 2026-12-16<table class="border-table">
        <tr><td>IAS</td><td></td><td></td><td></td><td></td><td></td></tr>
        <tr><td><b>Dorohusk</b></td><td><b>Hrebenne</b></td><td><b>Korczowa</b></td><td><b>Medyka</b></td><td><b>Zosin</b></td></tr>
        <tr><td>OSOBOWE</td><td>brak danych</td><td>-</td><td></td><td>0:00</td><td bgcolor="#CCCCCC">5:00</td></tr>
        <tr><td>CIĘŻAROWE</td><td>99:00</td><td>2:30</td><td>1:00</td><td>3:00</td><td>4:00</td></tr>
        <tr><td>Godzina aktualizacji</td><td>20:00</td><td>20:00</td><td>20:00</td><td>20:00</td><td>20:00</td></tr>
        </table></body></html>""".encode()
        obs = fq.parse_granica(html, M, NOW)
        cars = {o.slug: o.wait_min for o in obs if o.vehicle_type == "car"}
        # «brak danych», «-», empty and grey cells give no observation; «0:00» is «< 1 год», not «0 хв».
        self.assertEqual(cars, {"shehyni-medyka": 0})
        self.assertEqual(fq.classify_wait(fq.GRANICA_SOURCE, None, 0), "under_one_hour")
        trucks = {o.slug: o.wait_min for o in obs if o.vehicle_type == "truck"}
        self.assertEqual(trucks["yahodyn-dorohusk"], 99 * 60)

    def test_huge_values_are_rejected_not_clamped(self):
        slugs = {c["slug"] for c in CPS}
        too_long = fq.Observation("chop-zahony", "truck", 10, fq.MAX_WAIT_MIN + 1, NOW, "єЧерга")
        too_many = fq.Observation("chop-zahony", "truck", fq.MAX_VEHICLES + 1, 60, NOW, "єЧерга")
        edge = fq.Observation("chop-zahony", "truck", fq.MAX_VEHICLES, fq.MAX_WAIT_MIN, NOW, "єЧерга")
        self.assertIsNotNone(fq.valid_observation(too_long, slugs, NOW))
        self.assertIsNotNone(fq.valid_observation(too_many, slugs, NOW))
        self.assertIsNone(fq.valid_observation(edge, slugs, NOW))

    def test_wait_kind_is_always_explicit(self):
        cases = {
            ("єЧерга", 5, 0): "unknown", ("єЧерга", 0, 0): "unknown", ("єЧерга", None, 30): "measured",
            ("єЧерга", 5, None): "unknown", ("єЧерга", None, None): "no_data",
            (fq.GRANICA_SOURCE, None, 0): "under_one_hour", (fq.GRANICA_SOURCE, None, 120): "measured",
            (fq.RO_SOURCE, None, 0): "confirmed_zero", (fq.HU_SOURCE_IN, 3, 0): "unknown",
        }
        for (src, cnt, wait), kind in cases.items():
            self.assertEqual(fq.classify_wait(src, cnt, wait), kind, (src, cnt, wait))
            self.assertIn(kind, fq.WAIT_KINDS)


class PartialFailureTest(unittest.TestCase):
    """One source down must not affect the others: they keep their data and a current last_success_at."""

    def test_only_granica_available(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "granica_ukraina.html").write_bytes((FIXTURES / "granica_ukraina.html").read_bytes())
            ctx = fq.Context(CPS, NOW, Path(d), M)
            slugs = {c["slug"] for c in CPS}
            prev = {"echerha": {"id": "echerha", "status": "ok", "items_count": 31, "last_success_at": "2026-12-16T19:00:00Z"}}
            results = {name: fq.run_collector(name, label, fn, ctx, slugs, prev.get(name)) for name, label, fn in fq.COLLECTORS}
        g_obs, g = results["granica"]
        self.assertEqual(g["status"], "ok")
        self.assertEqual(g["last_success_at"], fq.iso(NOW))
        self.assertGreater(len(g_obs), 0)
        e = results["echerha"][1]
        self.assertEqual(e["status"], "error")
        self.assertEqual(e["last_success_at"], "2026-12-16T19:00:00Z")  # kept from the previous run
        self.assertEqual(results["dpsu"][1]["status"], "disabled")
        self.assertEqual({results["ro"][1]["status"], results["hu"][1]["status"]}, {"error"})
        sources = [results[n][1] for n, _, _ in fq.COLLECTORS]
        fresh = {(o.slug, o.vehicle_type, o.direction): o for o in g_obs}
        live = fq.build_live(CPS, fresh, {"series": {}}, sources, NOW)
        self.assertEqual(fq.validate_live(live, CPS), [])


class SummaryLineTest(unittest.TestCase):
    def test_format(self):
        sources = [_src("echerha", "ok", 31), _src("dpsu", "disabled"), _src("granica", "degraded", 2),
                   _src("ro", "error"), _src("hu", "ok", 20)]
        line = fq.summary_line(sources, {"items": [1, 2, 3]}, 2, 1234, "written")
        self.assertEqual(line, "SUMMARY: result=written ok=2 degraded=1 error=1 disabled=1 items=3 fresh=2 "
                               "duration_ms=1234 problems=granica:degraded,ro:error")

    def test_offline_dry_run_prints_summary_and_writes_nothing(self):
        before = (fq.LIVE.read_bytes(), fq.HISTORY.read_bytes())
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = fq.main(["--offline", str(FIXTURES), "--dry-run", "--now", "2026-12-16T20:40:00Z"])
        self.assertEqual(rc, 0)
        live = json.loads(out.getvalue())  # stdout stays pure JSON in dry-run
        self.assertEqual(fq.validate_live(live, CPS), [])
        self.assertRegex(err.getvalue(), r"SUMMARY: result=dry-run ok=\d+ degraded=\d+ error=0 disabled=1 items=\d+ fresh=\d+ duration_ms=\d+")
        self.assertEqual((fq.LIVE.read_bytes(), fq.HISTORY.read_bytes()), before)


def contract_snapshot() -> dict:
    """What fetch_queues.py writes for the offline fixtures at NOW, with deterministic durations, plus one item kept
    from the past (no_data after 6 h) and one with a 3-hour trend, so every optional field appears."""
    ctx = fq.Context(CPS, NOW, FIXTURES, M)
    slugs = {c["slug"] for c in CPS}
    fresh: dict = {}
    sources = []
    for name, label, fn in fq.COLLECTORS:
        obs, st = fq.run_collector(name, label, fn, ctx, slugs, None)
        st["duration_ms"] = 0
        sources.append(st)
        for o in obs:
            fresh.setdefault((o.slug, o.vehicle_type, o.direction), o)
    t3 = fq.iso(NOW - fq.timedelta(hours=3))
    history = {"series": {"yahodyn-dorohusk/truck/exit": [{"t": t3, "cnt": 500, "wait": 1200, "src": "єЧерга"}]}}
    history = fq.update_history(history, list(fresh.values()), NOW)
    old = {"t": fq.iso(NOW - fq.timedelta(hours=7)), "cnt": 40, "wait": 90, "src": "єЧерга"}
    live = fq.build_live(CPS, fresh, history, sources, NOW, {"shehyni-medyka/truck/exit": old})
    live["etl"] = {"duration_ms": 0, "fresh_items": fq.count_fresh(live, NOW), "min_fresh_items": fq.MIN_FRESH_ITEMS,
                   "status": "ok", "problems": [], "alert_signature": None, "last_alert_at": None}
    return live


class ContractTest(unittest.TestCase):
    """tests/fixtures/live_status_contract.json is exactly what the collector writes for the offline fixtures.
    tests/unit/contract.test.ts checks the same file against Zod (src/lib/schemas.ts) and sanitizeLiveData.
    Regenerate after an intended format change: UPDATE_CONTRACT=1 python3 -m unittest scripts/test_fetch_queues.py"""

    def test_contract_file_matches_collector_output(self):
        live = contract_snapshot()
        self.assertEqual(fq.validate_live(live, CPS), [])
        kinds = {i["wait_kind"] for i in live["items"]}
        self.assertTrue({"measured", "under_one_hour", "unknown", "no_data"} <= kinds, kinds)
        self.assertTrue(any("trend_delta_3h" in i for i in live["items"]))
        self.assertTrue(any("lanes" in i for i in live["items"]))
        text = json.dumps(live, ensure_ascii=False, indent=2) + "\n"
        if os.environ.get("UPDATE_CONTRACT") == "1":
            CONTRACT.write_text(text, encoding="utf-8")
        self.assertEqual(json.loads(CONTRACT.read_text(encoding="utf-8")), live,
                         "the collector's format changed: run UPDATE_CONTRACT=1 and update the TS validators too")

    def test_shared_cases(self):
        """Every case in live_status_cases.json: Python validate_live agrees with the expected verdict."""
        cases = json.loads(CASES.read_text(encoding="utf-8"))["cases"]
        for case in cases:
            doc = {"demo": False, "generated_at": "2026-12-16T20:40:00Z", "stale_after_min": 120, "items": [case["item"]]}
            errs = fq.validate_live(doc, CPS)
            self.assertEqual(errs == [], case.get("python", case["valid"]), f"{case['name']}: {errs}")

    def test_committed_live_status_validates(self):
        live = json.loads(fq.LIVE.read_text(encoding="utf-8"))
        if live.get("demo") is False:
            self.assertEqual(fq.validate_live(live, CPS), [])
