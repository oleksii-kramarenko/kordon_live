"""Offline tests for scripts/fetch_queues.py.  Run: python3 -m unittest scripts/test_fetch_queues.py"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_queues as fq  # noqa: E402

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
        by = {(o.slug, o.vehicle_type): o for o in obs}
        # Siret: exit from Romania (towards Ukraine) is the main value; entry is kept as a lane.
        siret = by[("porubne-siret", "truck")]
        self.assertEqual(siret.wait_min, 120)
        self.assertEqual(siret.source_name, fq.RO_SOURCE)
        self.assertIn(("Siret · вʼїзд до Румунії", 30), [(l.label, l.wait_min) for l in siret.lanes])
        self.assertEqual(by[("porubne-siret", "car")].wait_min, 20)
        # Sighetu Marmației I and II are one checkpoint (Solotvyno).
        self.assertEqual(len(by[("solotvyno-sighetu-marmatiei", "car")].lanes), 4)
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
        by = {(o.slug, o.vehicle_type): o for o in obs}
        self.assertEqual({o.slug for o in obs} | {"chop-zahony"},
                         {c["slug"] for c in CPS if c["country_to"] == "HU"})
        # Záhony: only trucks have a split value in the exit direction (60 perc); cars/buses have no
        # exit value, so they get no observation (the entry value alone is not shown as the main one).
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


if __name__ == "__main__":
    unittest.main()
