"""Tests for scripts/build_global_catalog.py (offline).  Run: python3 -m unittest scripts/test_global_catalog.py"""

from __future__ import annotations

import contextlib
import copy
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_global_catalog as gc  # noqa: E402
from validate_global_v2 import validate_crossing  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = json.loads(gc.REGISTRY.read_text(encoding="utf-8"))
REGIONS = json.loads(gc.REGIONS.read_text(encoding="utf-8"))
KNOWN = {s["id"] for s in REGISTRY["sources"]}
PAIRS = ("RO-MD", "RO-BG", "HU-RS", "HR-BA", "HR-RS", "BG-TR", "US-MX", "US-CA")


def drafts():
    d, errors = gc.load_drafts(gc.DRAFTS, KNOWN, set(REGIONS["regions"]))
    assert not errors, errors
    return d


def osm_pair(pair, oid_a, name_a, oid_b, name_b, lat=45.0, lon=28.0):
    a, b = pair.split("-")
    side = lambda oid, name, c, dlat: {"name": name, "local_name": name, "lat": lat + dlat, "lon": lon, "osm_id": oid,
                                       "coord_precision": "exact_osm", "side_verified": False, "source": "osm_odbl",
                                       "country": c}
    return {"pair": pair, "id": f"{pair.lower()}-{oid_a.replace('/', '')}", "side_a": side(oid_a, name_a, a, 0),
            "side_b": side(oid_b, name_b, b, 0.004), "side_pair_distance_m": 445, "verified": False}


class DraftValidationTest(unittest.TestCase):
    def test_all_priority_pairs_are_present_and_valid(self):
        d = drafts()
        self.assertEqual(set(d), set(PAIRS))
        for pair, doc in d.items():
            self.assertNotIn("UA", (doc["country_a"], doc["country_b"]))
            self.assertIn(doc["region"], ("eu_external", "na"))

    def test_drafts_never_carry_coordinates_or_queues(self):
        for f in gc.DRAFTS.glob("*.json"):
            text = f.read_text(encoding="utf-8")
            for key in ('"lat"', '"lon"', '"anchor"', '"wait', '"queue_vehicles"', '"observations"'):
                self.assertNotIn(key, text, f"{f.name} must not contain {key}")

    def test_rejections(self):
        good = json.loads((gc.DRAFTS / "RO-MD.json").read_text(encoding="utf-8"))
        regions = set(REGIONS["regions"])
        cases = {
            "coordinates": lambda d: d["crossings"][0].update(lat=46.7, lon=28.1),
            "type": lambda d: d["crossings"][0].update(type="hovercraft"),
            "source": lambda d: d["crossings"][0].update(queue_source_ids=["tomtom_traffic"]),
            "duplicate": lambda d: d["crossings"].append(copy.deepcopy(d["crossings"][0])),
            "ukraine": lambda d: d.update(pair="UA-MD", country_a="UA"),
            "region": lambda d: d.update(region="mars"),
            "html": lambda d: d["crossings"][0].update(name_a="<b>Albița</b>"),
        }
        for name, mutate in cases.items():
            doc = copy.deepcopy(good)
            mutate(doc)
            fname = f"{doc['pair']}.json"
            self.assertTrue(gc.validate_draft(doc, fname, KNOWN, regions), name)
        self.assertEqual(gc.validate_draft(good, "RO-MD.json", KNOWN, regions), [])


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.d = drafts()

    def build(self, osm=None, adapters=()):
        return gc.build(self.d, REGISTRY, REGIONS, osm, list(adapters), "2026-12-17T00:00:00Z")

    def test_every_crossing_is_valid_v2_and_stats_add_up(self):
        doc = self.build()
        for c in doc["crossings"]:
            self.assertEqual(validate_crossing({k: v for k, v in c.items() if k != "catalog"}), [], c["id"])
            self.assertIsNone(c["anchor"])  # no source of coordinates given → none
            self.assertFalse(c["catalog"]["live_queue"])
        s = doc["stats"]
        self.assertEqual(s["crossings"], len(doc["crossings"]))
        self.assertEqual(sum(s["by_pair"].values()), s["crossings"])
        self.assertEqual(sum(s["by_type"].values()), s["crossings"])
        self.assertEqual(sum(s["by_region"].values()), s["crossings"])
        self.assertEqual(s["with_coordinates"], 0)
        self.assertEqual(doc["observations"], [])
        self.assertEqual(set(doc["regions"]), {"eu_external", "na"})
        self.assertFalse(any(r["enabled"] for r in doc["regions"].values()))
        self.assertTrue({"road", "bridge", "ferry"} <= set(s["by_type"]))

    def test_open_queue_sources_follow_the_registry(self):
        doc = self.build()
        us = next(c for c in doc["crossings"] if c["id"] == "us-mx-san-ysidro-tijuana")
        q = {x["id"]: x for x in us["catalog"]["queue_sources"]}
        self.assertTrue(q["us_cbp_bwt"]["open"])
        self.assertEqual(q["us_cbp_bwt"]["match_name"], "San Ysidro")
        hu = next(c for c in doc["crossings"] if c["id"] == "hu-rs-roszke-horgos")
        self.assertEqual(hu["catalog"]["queue_sources"], [])

    def test_osm_sides_only_when_both_names_match(self):
        osm = {"crossings": [osm_pair("RO-MD", "node/11", "Vama Albița", "node/12", "Leușeni"),
                             osm_pair("RO-MD", "node/21", "Sculeni", "node/22", "Unrelated place")]}
        doc = self.build(osm)
        albita = next(c for c in doc["crossings"] if c["id"] == "ro-md-albita-leuseni")
        self.assertEqual(albita["side_a"]["osm_id"], "node/11")
        self.assertEqual(albita["side_b"]["country"], "MD")
        self.assertFalse(albita["side_a"]["side_verified"])
        self.assertEqual(albita["catalog"]["verification"]["status"], "osm_sides")
        self.assertEqual(validate_crossing({k: v for k, v in albita.items() if k != "catalog"}), [])
        sculeni = next(c for c in doc["crossings"] if c["id"] == "ro-md-sculeni-sculeni")
        self.assertNotIn("side_a", sculeni)
        self.assertEqual(doc["stats"]["with_both_sides"], 1)

    def test_ambiguous_osm_match_is_not_used(self):
        osm = {"crossings": [osm_pair("RO-MD", "node/11", "Albița", "node/12", "Leușeni"),
                             osm_pair("RO-MD", "node/31", "Albița II", "node/32", "Leușeni 2")]}
        albita = next(c for c in self.build(osm)["crossings"] if c["id"] == "ro-md-albita-leuseni")
        self.assertNotIn("side_a", albita)

    def test_anchor_from_a_live_adapter_document(self):
        live = {"crossings": [{"id": "ro-md-albita", "country_a": "RO", "country_b": "MD", "name": "Albița",
                               "source_ids": ["ro_traficonline_ext"],
                               "anchor": {"lat": 46.78, "lon": 28.13, "precision": "source_feed"}}]}
        albita = next(c for c in self.build(adapters=[live])["crossings"] if c["id"] == "ro-md-albita-leuseni")
        self.assertEqual(albita["anchor"], {"lat": 46.78, "lon": 28.13, "precision": "source_feed"})
        self.assertEqual(albita["catalog"]["verification"]["coordinates"], "source_feed")

    def test_one_named_side_is_enough_when_unique(self):
        osm = {"crossings": [osm_pair("RO-MD", "node/11", "Vama Albița", "node/12", "MD"),
                             osm_pair("HU-RS", "node/41", "HU", "node/42", "Келебија")]}
        doc = self.build(osm)
        albita = next(c for c in doc["crossings"] if c["id"] == "ro-md-albita-leuseni")
        self.assertEqual(albita["side_a"]["osm_id"], "node/11")
        self.assertIn("one name", " ".join(albita["catalog"]["verification"]["evidence"]))
        tompa = next(c for c in doc["crossings"] if c["id"] == "hu-rs-tompa-kelebija")
        self.assertEqual(tompa["side_b"]["osm_id"], "node/42")  # Serbian Cyrillic matched

    def test_unnamed_pairs_and_conflicting_names_are_not_used(self):
        osm = {"crossings": [osm_pair("RO-MD", "node/11", "RO", "node/12", "MD"),
                             osm_pair("RO-MD", "node/21", "Sculeni", "node/22", "Cahul")]}
        doc = self.build(osm)
        self.assertEqual(doc["stats"]["with_both_sides"], 0)

    def test_fold_and_same_place(self):
        self.assertEqual(gc.fold("Rădăuți-Prut"), "radautiprut")
        self.assertEqual(gc.fold("Đala"), "dala")
        self.assertEqual(gc.fold("Келебија"), "kelebija")
        self.assertTrue(gc.same_place("Đala", "Ђала (само за држављане ЕУ)"))
        self.assertTrue(gc.same_place("Kapıkule", "Kapikule Gümrük Kapısı"))
        self.assertTrue(gc.same_place("Bajakovo", "GP Bajakovo"))
        self.assertFalse(gc.same_place("Tompa", "Röszke"))


class CliTest(unittest.TestCase):
    def test_committed_catalog_is_up_to_date(self):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(gc.main(["--check"]), 0, "run: python3 scripts/build_global_catalog.py")

    def test_refuses_synthetic_fixtures_as_coordinate_source(self):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            rc = gc.main(["--adapter-doc", str(ROOT / "scripts" / "fixtures" / "global" / "x.json"),
                          "--out", "/dev/null"])
        self.assertEqual(rc, 1)

    def test_broken_draft_fails_the_build(self):
        with tempfile.TemporaryDirectory() as d:
            for f in gc.DRAFTS.glob("*.json"):
                (Path(d) / f.name).write_text(f.read_text(encoding="utf-8"), encoding="utf-8")
            (Path(d) / "HU-RS.json").write_text("{", encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as err:
                rc = gc.main(["--drafts", d, "--out", str(Path(d) / "out.json")])
            self.assertEqual(rc, 1)
            self.assertIn("HU-RS", err.getvalue())

    def test_catalog_stays_out_of_production(self):
        cps = json.loads((ROOT / "src" / "data" / "checkpoints.json").read_text(encoding="utf-8"))
        self.assertEqual(len(cps), 43)
        live = (ROOT / "public" / "data" / "live_status.json").read_text(encoding="utf-8")
        cat = json.loads(gc.OUT.read_text(encoding="utf-8"))
        for c in cat["crossings"]:
            self.assertNotIn(c["id"], live)
            self.assertNotIn("UA", (c["country_a"], c["country_b"]))


if __name__ == "__main__":
    unittest.main()


class RegionReportTest(unittest.TestCase):
    """--report: per region / pair, which launch criteria are met (no network, writes nothing)."""

    def setUp(self):
        self.registry = json.loads(gc.REGISTRY.read_text(encoding="utf-8"))
        self.regions = json.loads(gc.REGIONS.read_text(encoding="utf-8"))
        self.doc = json.loads(gc.OUT.read_text(encoding="utf-8"))
        self.rep = gc.region_report(self.doc, self.registry, self.regions)

    def test_every_planned_pair_is_reported_and_none_is_ready(self):
        self.assertEqual(set(self.rep["regions"]), {"eu_external", "na"})
        for rid, r in self.rep["regions"].items():
            self.assertEqual([p["pair"] for p in r["pairs"]], self.regions["regions"][rid]["pairs"])
            self.assertFalse(r["ready"], rid)  # adapters are only offline-tested: nothing may switch on yet
            for p in r["pairs"]:
                self.assertEqual(p["crossings"], self.doc["pairs"][p["pair"]]["crossings"])
                self.assertEqual(p["with_both_sides"], self.doc["pairs"][p["pair"]]["with_both_sides"])

    def test_adapters_and_gaps(self):
        pairs = {p["pair"]: p for r in self.rep["regions"].values() for p in r["pairs"]}
        self.assertEqual(pairs["US-CA"]["adapters"], ["cbp_bwt", "cbsa_bwt"])
        self.assertEqual(pairs["RO-MD"]["adapters"], ["ro_extended"])
        self.assertIn("немає відкритого джерела черг", pairs["BG-TR"]["gaps"])
        self.assertTrue(pairs["US-MX"]["criteria"]["licence_clear"])        # public domain
        self.assertFalse(pairs["RO-BG"]["criteria"]["licence_clear"])       # public_page → legal review
        self.assertFalse(pairs["US-MX"]["criteria"]["adapter_scheduled"])   # offline_tested only

    def test_a_pair_meets_every_criterion_only_with_sides_a_scheduled_adapter_and_a_clear_licence(self):
        doc = json.loads(json.dumps(self.doc))
        reg = json.loads(json.dumps(self.registry))
        side = {"country": "US", "name": "x", "lat": 1.0, "lon": 1.0, "coord_precision": "exact_osm",
                "side_verified": False, "source": "osm_odbl"}
        for c in doc["crossings"]:
            if c["catalog"]["pair"] == "US-MX":
                c["side_a"], c["side_b"] = dict(side), dict(side, country="MX")
        next(s for s in reg["sources"] if s["id"] == "us_cbp_bwt")["adapter_status"] = "production"
        rep = gc.region_report(doc, reg, self.regions)
        usmx = next(p for p in rep["regions"]["na"]["pairs"] if p["pair"] == "US-MX")
        self.assertTrue(usmx["ready"], usmx)
        self.assertFalse(rep["regions"]["na"]["ready"])  # US-CA still lacks sides

    def test_cli_report_writes_nothing(self):
        before = gc.OUT.read_bytes()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(gc.main(["--report"]), 0)
        self.assertIn("| US-MX |", out.getvalue())
        self.assertEqual(gc.OUT.read_bytes(), before)
