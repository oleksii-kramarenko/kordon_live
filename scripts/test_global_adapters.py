"""Offline tests for the global adapters and the v2 validator (Block 4).

python3 -m unittest scripts/test_global_adapters.py
"""
from __future__ import annotations

import io
import json
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "scripts" / "adapters_global"))

import cbp_bwt  # noqa: E402
import cbsa_bwt  # noqa: E402
import ro_extended  # noqa: E402
import validate_global_v2 as v2  # noqa: E402
from v2common import document, parse_now  # noqa: E402

FX = ROOT / "scripts" / "fixtures" / "global"
NOW = parse_now("2026-12-17T11:30:00Z")


def by(obs, **kw):
    return [o for o in obs if all(o.get(k) == v for k, v in kw.items())]


class CbpTest(unittest.TestCase):
    def setUp(self):
        self.doc = cbp_bwt.run((FX / "cbp_bwt_sample.xml").read_bytes(), NOW, as_json=False)
        self.obs = self.doc["observations"]

    def test_valid_and_all_lane_types(self):
        self.assertEqual(v2.validate_document(self.doc), [])
        cats = {o["lane_category"] for o in self.obs}
        self.assertEqual(cats, {"loaded_truck", "fast_commercial", "passenger", "trusted_traveller", "ready_lane", "pedestrian"})

    def test_lanes_open_and_direction(self):
        o = by(self.obs, crossing_id="us-mx-250401-san-ysidro", lane_category="passenger")[0]
        self.assertEqual((o["wait_min"], o["lanes_open"], o["from_country"], o["to_country"]), (95, 18, "MX", "US"))

    def test_not_offered_lanes_are_skipped_and_closed_has_no_number(self):
        self.assertFalse(by(self.obs, crossing_id="us-ca-070801-thousand-islands-bridge", lane_category="ready_lane"))
        closed = by(self.obs, lane_category="trusted_traveller", crossing_id="us-ca-070801-thousand-islands-bridge")[0]
        self.assertEqual((closed["metric_type"], closed["wait_min"], closed["status_raw"]), ("status_only", None, "Lanes Closed"))

    def test_bad_number_is_not_zero(self):
        o = by(self.obs, crossing_id="us-ca-380001-ambassador-bridge", lane_category="passenger")[0]
        self.assertEqual((o["metric_type"], o["wait_min"]), ("status_only", None))

    def test_time_zones(self):
        self.assertEqual(cbp_bwt.observed_at("12/17/2026", "At 6:00 am EST"), "2026-12-17T11:00:00Z")
        self.assertEqual(cbp_bwt.observed_at("12/17/2026", "At 3:00 pm PDT"), "2026-12-17T22:00:00Z")
        self.assertEqual(cbp_bwt.observed_at("12/17/2026", "At 12:30 am CST"), "2026-12-17T06:30:00Z")
        self.assertIsNone(cbp_bwt.observed_at("", "At 6:00 am EST"))
        self.assertIsNone(cbp_bwt.observed_at("12/17/2026", "At 6:00 am XYZ"))

    def test_no_invented_coordinates(self):
        self.assertTrue(all(c["anchor"] is None for c in self.doc["crossings"]))

    def test_json_variant_matches_xml(self):
        j = cbp_bwt.run((FX / "cbp_bwtnew_sample.json").read_bytes(), NOW, as_json=True)
        self.assertEqual(v2.validate_document(j), [])
        x = by(self.obs, crossing_id="us-ca-070801-thousand-islands-bridge")
        self.assertEqual(j["observations"], x)

    def test_wrong_root_fails_loudly(self):
        with self.assertRaises(ValueError):
            cbp_bwt.run(b"<html></html>", NOW, as_json=False)


class CbsaTest(unittest.TestCase):
    def setUp(self):
        self.crossings, self.obs = cbsa_bwt.parse((FX / "cbsa_bwt_sample.csv").read_bytes(), NOW)

    def test_valid(self):
        self.assertEqual(v2.validate_document(document(self.crossings, self.obs, NOW)), [])

    def test_text_statuses(self):
        self.assertEqual(cbsa_bwt.parse_wait("1 hour 5 minutes"), 65)
        self.assertEqual(cbsa_bwt.parse_wait("10 minutes"), 10)
        self.assertIsNone(cbsa_bwt.parse_wait("No delay"))
        nd = by(self.obs, crossing_id="ca-us-lansdowne-thousand-islands-bridge", vehicle_class="truck")[0]
        self.assertEqual((nd["metric_type"], nd["wait_min"], nd["status_raw"]), ("status_only", None, "No delay"))

    def test_not_applicable_is_not_an_observation(self):
        self.assertFalse(by(self.obs, crossing_id="ca-us-douglas-pacific-highway", vehicle_class="truck"))

    def test_direction_and_time(self):
        o = by(self.obs, crossing_id="ca-us-windsor-ambassador-bridge", vehicle_class="passenger")[0]
        self.assertEqual((o["from_country"], o["to_country"], o["wait_min"], o["observed_at"]),
                         ("US", "CA", 65, "2026-12-17T11:05:00Z"))
        self.assertIsNone(cbsa_bwt.parse_updated("2026-12-17 06:05"))  # no zone → ambiguous → null

    def test_html_is_stripped(self):
        names = [c["name"] for c in self.crossings]
        self.assertTrue(all("<" not in n for n in names))

    def test_columns_by_keyword_and_missing_column(self):
        raw = "Location,Travellers Flow,Commercial Flow,Office of CBSA\nX,5 minutes,No delay,Y\n".encode()
        _, obs = cbsa_bwt.parse(raw, NOW)
        self.assertEqual(by(obs, vehicle_class="passenger")[0]["wait_min"], 5)
        with self.assertRaises(ValueError):
            cbsa_bwt.parse(b"Office,Location\nA,B\n", NOW)


class RoExtendedTest(unittest.TestCase):
    def setUp(self):
        pages = {(vt, dt): (FX / f"ro_traficonline_vt{vt}_dt{dt}.html").read_bytes() for vt in (1, 2) for dt in (1, 2)}
        self.logs = []
        self.crossings, self.obs = ro_extended.parse(pages, NOW, log=self.logs.append)

    def test_valid_and_countries(self):
        self.assertEqual(v2.validate_document(document(self.crossings, self.obs, NOW)), [])
        self.assertEqual({c["country_b"] for c in self.crossings}, {"MD", "BG", "RS", "HU"})

    def test_ukraine_is_left_to_production_and_unknown_logged(self):
        self.assertFalse([c for c in self.crossings if c["country_b"] == "UA"])
        self.assertIn("Localitate Necunoscută", self.logs[0])

    def test_directions_and_suspended(self):
        exit_ = by(self.obs, crossing_id="ro-bg-giurgiu", vehicle_class="truck", from_country="RO")[0]
        self.assertEqual((exit_["to_country"], exit_["wait_min"]), ("BG", 180))
        s = by(self.obs, crossing_id="ro-md-sculeni")
        self.assertTrue(s and all(o["metric_type"] == "status_only" and o["status_raw"] == "Trafic suspendat temporar" for o in s))

    def test_only_source_coordinates(self):
        anchors = {c["id"]: c["anchor"] for c in self.crossings}
        self.assertEqual(anchors["ro-md-albita"]["precision"], "source_feed")
        self.assertIsNone(anchors["ro-bg-giurgiu"])  # the synthetic marker has no position: nothing is invented
        self.assertTrue(all(o["observed_at"] is None for o in self.obs))


class RoExtendedSeparationTest(unittest.TestCase):
    """ro_extended reads the same page as the production RO–UA collector: it must never produce a Ukrainian crossing,
    a UA direction or an id of the 43 checkpoints, and its region / names must line up with the global catalog."""

    @classmethod
    def setUpClass(cls):
        pages = {(vt, dt): (FX / f"ro_traficonline_vt{vt}_dt{dt}.html").read_bytes() for vt in (1, 2) for dt in (1, 2)}
        cls.crossings, cls.obs = ro_extended.parse(pages, NOW, log=lambda _s: None)
        cls.cps = json.loads((ROOT / "src" / "data" / "checkpoints.json").read_text(encoding="utf-8"))

    def test_every_ua_ro_checkpoint_is_in_the_skip_list(self):
        ua_ro = [c for c in self.cps if c["corridor_slug"] == "ua-ro"]
        self.assertEqual(len(ua_ro), 5)
        for c in ua_ro:
            self.assertIn(ro_extended.key_of(c["name_neighbor"]), ro_extended.UKRAINE, c["slug"])
        self.assertEqual(set(ro_extended.NEIGHBOUR) & ro_extended.UKRAINE, set())
        self.assertNotIn("UA", set(ro_extended.NEIGHBOUR.values()))

    def test_fixture_has_ukrainian_markers_and_none_comes_out(self):
        raw = (FX / "ro_traficonline_vt1_dt1.html").read_text(encoding="utf-8")
        self.assertTrue("Siret" in raw or "Halmeu" in raw)  # the skip is really exercised
        ids = {c["id"] for c in self.cps} | {c["slug"] for c in self.cps}
        for c in self.crossings:
            self.assertTrue(c["id"].startswith("ro-") and c["id"] not in ids, c["id"])
            self.assertEqual(c["region"], "eu_external")  # same id as src/data/regions.json
            self.assertNotEqual(c["country_b"], "UA")
        self.assertFalse([o for o in self.obs if "UA" in (o["from_country"], o["to_country"])])

    def test_catalog_match_names_are_known_to_the_adapter(self):
        catalog = json.loads((ROOT / "data" / "global" / "crossings_catalog.json").read_text(encoding="utf-8"))
        for c in catalog["crossings"]:
            for q in c["catalog"]["queue_sources"]:
                if q["id"] != ro_extended.SOURCE_ID:
                    continue
                self.assertEqual(ro_extended.NEIGHBOUR.get(ro_extended.key_of(q["match_name"])), c["country_b"], c["id"])


class ValidatorTest(unittest.TestCase):
    def test_shared_cases(self):
        cases = json.loads((ROOT / "tests" / "fixtures" / "global_v2_cases.json").read_text(encoding="utf-8"))
        for c in cases["accept"]:
            with self.subTest(accept=c["name"]):
                self.assertEqual(v2.validate_observation(c["observation"]), [])
        for c in cases["reject"]:
            with self.subTest(reject=c["name"]):
                self.assertNotEqual(v2.validate_observation(c["observation"]), [])

    def test_document_rules(self):
        doc = {"schema_version": 2, "generated_at": "2026-12-17T11:30:00Z", "crossings": [], "observations": []}
        self.assertEqual(v2.validate_document(doc), [])
        cases = json.loads((ROOT / "tests" / "fixtures" / "global_v2_cases.json").read_text(encoding="utf-8"))
        doc["observations"] = [cases["accept"][0]["observation"]]
        self.assertTrue(any("unknown crossing" in e for e in v2.validate_document(doc)))
        doc["crossings"] = [cases["base_crossing"], cases["base_crossing"]]
        self.assertTrue(any("duplicate" in e for e in v2.validate_document(doc)))

    def test_contract_is_up_to_date(self):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            self.assertEqual(v2.main(["--contract"]), 0, "run: python3 scripts/validate_global_v2.py --write-contract")

    def test_registry_covers_adapters(self):
        reg = json.loads((ROOT / "data" / "global" / "sources_registry.json").read_text(encoding="utf-8"))
        ids = {s["id"]: s for s in reg["sources"]}
        for sid in ("us_cbp_bwt", "ca_cbsa_bwt", "ro_traficonline_ext"):
            self.assertEqual(ids[sid]["adapter_status"], "offline_tested")
        for s in reg["sources"]:
            self.assertIn(s["license_status"], ("open_licence", "public_domain", "public_page", "review_required"))
            self.assertNotIn("tomtom", json.dumps(s).lower())

    def test_global_data_stays_out_of_production(self):
        cp = json.loads((ROOT / "src" / "data" / "checkpoints.json").read_text(encoding="utf-8"))
        self.assertEqual(len(cp), 43)
        live = (ROOT / "public" / "data" / "live_status.json").read_text(encoding="utf-8")
        self.assertNotIn("us_cbp_bwt", live)
        self.assertNotIn("ro-md-", live)


if __name__ == "__main__":
    unittest.main()
