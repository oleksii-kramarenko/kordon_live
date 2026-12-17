"""Offline tests for lane categories (narrow sub-queues), the sub-category audit of every UA source and the public
24-hour history slice.  Run: python3 -m unittest scripts/test_lanes_history.py"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_queues as fq  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
CPS = json.loads(fq.CHECKPOINTS.read_text(encoding="utf-8"))
NOW = datetime(2026, 12, 16, 20, 40, tzinfo=timezone.utc)


class LaneCategoryTest(unittest.TestCase):
    CASES = [
        # єЧерга titles as published (16–17.12.2026)
        ("Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)", "truck", "loaded_truck"),
        ("Ягодин – Дорогуськ (для порожніх вантажівок ≥ 7,5 тонн)", "truck", "empty_truck"),
        ("Шегині – Медика (для порожніх вантажівок ≥ 3,5 тонн)", "truck", "empty_truck"),
        ("Ягодин – Дорогуськ (для порожніх паливовозів ≥ 7,5 тонн)", "truck", "tanker"),
        ("Краківець – Корчова. Товари 1-24 групи УКТЗЕД (≥ 7,5 тонн)", "truck", "priority_cargo"),
        ("Угринів – Долгобичув (для вантажівок ≥ 3,5 тонн до ≤ 7,5 тонн)", "truck", "light_cargo"),
        ("Устилуг – Зосин (для вантажівок ≤ 7,5 тонн)", "truck", "light_cargo"),
        ("Сокиряни - Окниця (для вантажівок ≥ 3,5 тонн)", "truck", "loaded_truck"),
        ("Ужгород - Вишнє Нємецьке. Автобуси (за розкладом)", "bus", "bus_regular"),
        ("Рені – Джурджулешти. Легкові авто", "car", "passenger"),
        # other wordings the classifier must understand
        ("Порубне – Сірет (для цистерн з наливними вантажами)", "truck", "tanker"),
        ("Смуга для швидкопсувних вантажів", "truck", "priority_cargo"),
        ("Перевезення живих тварин", "truck", "priority_cargo"),
        ("Гуманітарні вантажі", "truck", "priority_cargo"),
        ("Небезпечні вантажі (ADR)", "truck", "priority_cargo"),
        ("Туристичні автобуси", "bus", "bus_irregular"),
        ("Нерегулярні перевезення. Автобуси", "bus", "bus_irregular"),
        ("Вантажівки < 3,5 т", "truck", "light_cargo"),
        ("Вантажівки 3,5–7,5 т", "truck", "light_cargo"),
        ("Завантажені вантажівки", "truck", "loaded_truck"),
        ("Dorohusk · понад 7,5T DMC", "truck", "loaded_truck"),
        ("Zosin · ≤7,5T DMC", "truck", "light_cargo"),
    ]

    def test_categories(self):
        for label, vt, want in self.CASES:
            with self.subTest(label=label):
                self.assertEqual(fq.classify_lane(label, vt), want)

    def test_unknown_lane_is_other_and_kept(self):
        self.assertEqual(fq.classify_lane("Дипломатична смуга", None), "other")
        self.assertEqual(fq.classify_lane("Смуга №7", None), "other")
        o = fq.Observation(slug="yahodyn-dorohusk", vehicle_type="truck", vehicles_cnt=3, wait_min=60,
                           updated_at=NOW, source_name="єЧерга",
                           lanes=[fq.Lane("Дипломатична смуга", 1, 10), fq.Lane("Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)", 2, 60)])
        lanes = fq.public_lanes(o)
        self.assertEqual([l["name"] for l in lanes], ["Дипломатична смуга", "Ягодин – Дорогуськ (для вантажівок ≥ 7,5 тонн)"])
        self.assertEqual(lanes[0]["lane_category"], "other")

    def test_generic_bus_of_echerha_is_irregular(self):
        self.assertEqual(fq.classify_lane("Маяки-Удобне – Паланка. Автобуси", "bus", generic_bus="bus_irregular"), "bus_irregular")
        self.assertEqual(fq.classify_lane("Medyka", "bus"), "other")

    def test_every_category_is_known_to_the_schema(self):
        ts = (fq.ROOT / "src" / "lib" / "schemas.ts").read_text(encoding="utf-8")
        for c in fq.LANE_CATEGORIES:
            self.assertIn(f"'{c}'", ts)


class LanesOutputTest(unittest.TestCase):
    def _obs(self, n: int) -> fq.Observation:
        return fq.Observation(slug="yahodyn-dorohusk", vehicle_type="truck", vehicles_cnt=1, wait_min=1, updated_at=NOW,
                              source_name="єЧерга", lanes=[fq.Lane(f"Смуга {i} (для вантажівок ≥ 7,5 тонн)", i, i) for i in range(n)])

    def test_no_top_8_cut(self):
        self.assertEqual(len(fq.public_lanes(self._obs(12))), 12)
        self.assertEqual(len(fq.public_lanes(self._obs(fq.MAX_LANES + 5))), fq.MAX_LANES)

    def test_lane_fields_and_backward_compatible_keys(self):
        lane = fq.public_lanes(self._obs(2))[1]
        for k in ("label", "name", "lane_category", "vehicles_cnt", "vehicles", "wait_min", "wait_kind"):
            self.assertIn(k, lane)
        self.assertEqual(lane["label"], lane["name"])
        self.assertEqual(lane["vehicles"], lane["vehicles_cnt"])

    def test_html_and_long_text_are_cleaned(self):
        o = self._obs(0)
        o.lanes = [fq.Lane("<script>alert(1)</script> смуга " + "x" * 300, 1, 5, meta={"notice": "<b>Проїзд</b> за розкладом",
                                                                                         "BadKey": "x", "paused": True})]
        lane = fq.public_lanes(o)[0]
        self.assertNotIn("<", lane["name"])
        self.assertLessEqual(len(lane["name"]), fq.MAX_TEXT)
        self.assertEqual(lane["raw_meta"], {"notice": "Проїзд за розкладом", "paused": True})
        self.assertEqual(fq.validate_lanes([lane], "x"), [])

    def test_validator_rejects_bad_lanes(self):
        good = fq.public_lanes(self._obs(2))
        self.assertEqual(fq.validate_lanes(good, "x"), [])
        for bad in ({**good[0], "lane_category": "spaceship"}, {**good[0], "wait_min": -1},
                    {**good[0], "label": "<b>"}, {**good[0], "raw_meta": {"notice": "<i>x</i>"}},
                    {**good[0], "source_lane_id": "id with spaces"}):
            self.assertTrue(fq.validate_lanes([bad], "x"), bad)

    def test_single_plain_car_lane_is_left_out(self):
        o = fq.Observation(slug="shehyni-medyka", vehicle_type="car", vehicles_cnt=None, wait_min=60, updated_at=NOW,
                           source_name="Straż Graniczna RP (виїзд з Польщі)", lanes=[fq.Lane("Medyka", None, 60, category="passenger")])
        self.assertEqual(fq.public_lanes(o), [])


class SourceAuditTest(unittest.TestCase):
    """What each UA source really publishes per lane (docs/GLOBAL_DATA_SOURCES_AUDIT.md → «Аудит UA-джерел»)."""

    def ctx(self) -> fq.Context:
        return fq.Context(checkpoints=CPS, now=NOW, offline_dir=FIXTURES, matcher=fq.CheckpointMatcher(CPS))

    def test_echerha_keeps_every_lane_with_id_category_and_notes(self):
        obs = fq.collect_echerha(self.ctx())
        lanes = [l for o in obs for l in o.lanes]
        self.assertTrue(all(l.source_lane_id for l in lanes))
        cats = {l.category for l in lanes}
        self.assertTrue({"loaded_truck", "empty_truck", "priority_cargo"} <= cats, cats)
        y = next(o for o in obs if o.slug == "yahodyn-dorohusk" and o.vehicle_type == "truck")
        self.assertEqual(len(y.lanes), 2)  # main + empty, nothing dropped

    def test_echerha_paused_lane_is_flagged_not_dropped(self):
        obs = fq.collect_echerha(self.ctx())
        meta = [l.meta for o in obs for l in o.lanes if l.meta.get("paused")]
        # Rossoshany (paused, no wait) has no observation at all — its lane cannot be published without a value.
        self.assertEqual(meta, [])
        row = {"id": 9, "is_paused": True, "timing": {"notice": {"text": "Тимчасово закрито"}}}
        self.assertEqual(fq.echerha_lane_meta(row, "X – Y (для вантажівок)"), {"paused": True, "notice": "Тимчасово закрито"})

    def test_granica_publishes_tonnage_split_for_trucks_only(self):
        obs = fq.parse_granica((FIXTURES / "granica_ukraina.html").read_bytes(), fq.CheckpointMatcher(CPS), NOW)
        trucks = {o.slug: o.lanes[0].category for o in obs if o.vehicle_type == "truck"}
        self.assertEqual(trucks["yahodyn-dorohusk"], "loaded_truck")  # «>7,5T DMC»
        self.assertEqual(trucks["ustyluh-zosin"], "light_cargo")      # «≤7,5T DMC»
        self.assertIn("понад 7,5T", next(o for o in obs if o.slug == "yahodyn-dorohusk" and o.vehicle_type == "truck").lanes[0].label)
        self.assertTrue(all(len(o.lanes) == 1 for o in obs))  # no empty/loaded or ADR split is published

    def test_hu_keeps_the_raw_text_of_the_police(self):
        obs = fq.collect_hu(self.ctx())
        raw = {l.meta.get("status_raw") for o in obs for l in o.lanes}
        self.assertIn("Nincs 15 percet meghaladó várakozás", raw)

    def test_ro_publishes_only_cars_and_trucks(self):
        obs = fq.collect_ro(self.ctx())
        self.assertEqual({o.vehicle_type for o in obs}, {"car", "truck"})
        self.assertTrue(all(l.category in ("passenger", "loaded_truck") for o in obs for l in o.lanes))


class PublicHistoryTest(unittest.TestCase):
    def history(self) -> dict:
        pts = [{"t": fq.iso(NOW - timedelta(minutes=30 * i)), "cnt": 10 + i, "wait": 60 + i, "src": "єЧерга"} for i in range(60)]
        return {"series": {"yahodyn-dorohusk/truck/exit": pts, "bad key": pts, "shehyni-medyka/car/entry": [{"t": "x"}]}}

    def test_24h_slice_and_format(self):
        doc = fq.public_history(self.history(), NOW)
        self.assertEqual(doc["fields"], ["t", "cnt", "wait"])
        self.assertEqual(list(doc["series"]), ["yahodyn-dorohusk/truck/exit"])
        rows = doc["series"]["yahodyn-dorohusk/truck/exit"]
        self.assertEqual(len(rows), 49)  # 0…24 h inclusive, every 30 min
        self.assertEqual(rows, sorted(rows))
        self.assertEqual(fq.validate_public_history(doc), [])

    def test_size_control_thins_points(self):
        big = {"series": {f"cp{i:03d}-x/truck/exit": self.history()["series"]["yahodyn-dorohusk/truck/exit"] for i in range(400)}}
        doc = fq.public_history(big, NOW)
        self.assertLessEqual(len(json.dumps(doc, separators=(",", ":"))), fq.MAX_PUBLIC_HISTORY_BYTES)
        self.assertEqual(fq.validate_public_history(doc), [])

    def test_atomic_write_and_validation(self):
        with tempfile.TemporaryDirectory() as d:
            target = Path(d) / "queue_history.json"
            self.assertTrue(fq.write_public_history(self.history(), NOW, target))
            self.assertEqual(fq.validate_public_history(json.loads(target.read_text())), [])
        self.assertTrue(fq.validate_public_history({"generated_at": "2026-12-16T20:40:00Z", "fields": ["t", "cnt", "wait"],
                                                     "series": {"a-b/car/exit": [[1, -5, 3]]}}))

    def test_committed_public_history_is_valid(self):
        doc = json.loads(fq.PUBLIC_HISTORY.read_text(encoding="utf-8"))
        self.assertEqual(fq.validate_public_history(doc), [])


if __name__ == "__main__":
    unittest.main()
