"""Offline tests for scripts/discover_osm_data.py (no network).  Run: python3 -m unittest scripts/test_osm_discovery.py"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import discover_osm_data as osm  # noqa: E402

FIX = Path(__file__).resolve().parent / "fixtures" / "osm"
CPS = json.loads(osm.CHECKPOINTS.read_text(encoding="utf-8"))
BY = {c["slug"]: c for c in CPS}
UA_DOC = json.loads((FIX / "overpass_ua_sample.json").read_text(encoding="utf-8"))


def quiet():
    return contextlib.redirect_stderr(io.StringIO())


class ResponseCheckTest(unittest.TestCase):
    def test_valid_json(self):
        self.assertEqual(osm.check_response(b' {"elements": []}', "application/json; charset=utf-8"), {"elements": []})

    def test_html_with_200_is_rejected(self):
        with self.assertRaises(osm.OverpassError) as e:
            osm.check_response(b"<html><body>Too busy</body></html>", "text/html")
        self.assertIn("HTML", str(e.exception))
        self.assertTrue(e.exception.retryable)

    def test_json_content_type_but_html_body(self):
        with self.assertRaises(osm.OverpassError):
            osm.check_response(b"<!DOCTYPE html>", "application/json")

    def test_fatal_remark_without_elements(self):
        with self.assertRaises(osm.OverpassError):
            osm.check_response(b'{"elements": [], "remark": "runtime error: Query timed out in \\"query\\" at line 3"}', "application/json")
        # a remark with data is a warning, the data is used
        self.assertEqual(len(osm.check_response(b'{"elements": [{"type":"node"}], "remark": "runtime error: x"}', "application/json")["elements"]), 1)

    def test_broken_json(self):
        with self.assertRaises(osm.OverpassError):
            osm.check_response(b'{"elements": [', "application/json")

    def test_user_agent_is_ascii(self):
        osm.USER_AGENT.encode("ascii")


class QueryTest(unittest.TestCase):
    def test_query_has_all_tags_geometry_and_country(self):
        q = osm.ua_query([(48.0, 22.0), (48.1, 22.1)])
        for t in ('"barrier"="border_control"', '"amenity"="customs"', '"office"="customs"', '"shop"="duty_free"', 'duty.?free'):
            self.assertIn(t, q)
        self.assertIn("out tags center geom;", q)
        self.assertIn("is_in", q)
        # One spatial set per checkpoint; tag filters (and the name regex) only on that set, never on the global index.
        self.assertEqual(q.count("around:3500,48.000000,22.000000"), 1)
        self.assertEqual(q.count("nwr(around:"), 2)
        self.assertNotRegex(q, r'nwr\(around:[^)]*\)\[')
        self.assertIn('nwr.a0["name"~"duty.?free",i];', q)

    def test_batches_are_at_most_three(self):
        self.assertEqual([len(b) for b in osm.batches(list(range(43)), 8)], [3] * 14 + [1])
        self.assertEqual([len(b) for b in osm.batches(list(range(5)), 2)], [2, 2, 1])


class FakeFetch:
    """Answers queries from a script: a list of (bytes, content-type) or exceptions per call."""

    def __init__(self, script):
        self.script = list(script)
        self.calls = 0

    def __call__(self, url, query):
        self.calls += 1
        r = self.script.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


class RunnerTest(unittest.TestCase):
    OK = (b'{"elements": []}', "application/json")
    HTML = (b"<html>busy</html>", "text/html; charset=utf-8")

    def test_backoff_then_success_and_cache(self):
        with tempfile.TemporaryDirectory() as d, quiet():
            sleeps = []
            r = osm.Runner(fetch=FakeFetch([self.HTML, osm.OverpassError("HTTP 429"), self.OK]), sleep=sleeps.append, cache_dir=Path(d))
            self.assertEqual(r.run("ua00", "Q1"), {"elements": []})
            self.assertEqual(len(sleeps), 2)
            self.assertLess(sleeps[0], sleeps[1])  # exponential
            self.assertEqual(len(list(Path(d).glob("ua00_*.json"))), 1)
            # second run: served from the cache, no request
            r2 = osm.Runner(fetch=FakeFetch([]), sleep=sleeps.append, cache_dir=Path(d))
            self.assertEqual(r2.run("ua00", "Q1"), {"elements": []})
            self.assertEqual(r2.requests, 0)

    def test_failed_batch_does_not_lose_the_others(self):
        with tempfile.TemporaryDirectory() as d, quiet():
            script = [self.OK] + [self.HTML] * osm.MAX_ATTEMPTS
            r = osm.Runner(fetch=FakeFetch(script), sleep=lambda s: None, cache_dir=Path(d))
            self.assertIsNotNone(r.run("ua00", "Q1"))
            self.assertIsNone(r.run("ua01", "Q2"))
            self.assertEqual(len(r.failed), 1)
            # the rerun fetches only the missing batch
            fetch = FakeFetch([self.OK])
            r2 = osm.Runner(fetch=fetch, sleep=lambda s: None, cache_dir=Path(d))
            self.assertIsNotNone(r2.run("ua00", "Q1"))
            self.assertIsNotNone(r2.run("ua01", "Q2"))
            self.assertEqual(fetch.calls, 1)

    def test_non_retryable_http_error_stops(self):
        with quiet():
            fetch = FakeFetch([osm.OverpassError("HTTP 400", retryable=False)])
            r = osm.Runner(fetch=fetch, sleep=lambda s: None, cache_dir=None)
            self.assertIsNone(r.run("x", "Q"))
            self.assertEqual(fetch.calls, 1)

    def test_pause_between_requests(self):
        with quiet():
            sleeps = []
            r = osm.Runner(fetch=FakeFetch([self.OK, self.OK]), sleep=sleeps.append, cache_dir=None)
            r.run("a", "Q1")
            r.run("b", "Q2")
            self.assertEqual(len(sleeps), 1)
            self.assertTrue(osm.PAUSE_S[0] <= sleeps[0] <= osm.PAUSE_S[1])


class MatchingTest(unittest.TestCase):
    def setUp(self):
        self.cands = osm.parse_elements(UA_DOC)

    def test_countries_from_is_in_areas(self):
        c = next(x for x in self.cands if x.osm_id == "node/900000001")
        self.assertEqual(c.countries, {"UA"})
        self.assertEqual(osm.side_country(c, "UA", "HU"), ("UA", "osm_area"))

    def test_kosyno_barabas_pair(self):
        pair, review = osm.match_checkpoint(BY["kosyno-barabas"], self.cands)
        self.assertIsNone(review)
        self.assertEqual(pair["side_a"]["osm_id"], "node/900000001")
        self.assertEqual(pair["side_b"]["osm_id"], "node/900000002")  # border_control preferred over customs
        self.assertEqual(pair["side_a"]["name"], "Косино")
        self.assertEqual(pair["side_b"]["local_name"], "Barabás határátkelőhely")
        self.assertEqual(pair["side_a"]["coord_precision"], "exact_osm")
        self.assertFalse(pair["side_a"]["side_verified"])
        self.assertTrue(osm.PAIR_MIN_M <= pair["side_pair_distance_m"] <= osm.PAIR_REVIEW_M)
        self.assertEqual(osm.validate_side(pair["side_a"]), [])

    def test_ambiguous_and_one_sided_go_to_review(self):
        for slug, words in (("luzhanka-beregsurany", "certain country UA"), ("vylok-tiszabecs", "certain country UA")):
            pair, review = osm.match_checkpoint(BY[slug], self.cands)
            self.assertIsNone(pair, slug)
            self.assertIn(words, review["reason"])
            self.assertTrue(review["candidates"], slug)

    def test_distance_checks(self):
        cp = BY["kosyno-barabas"]

        def mk(oid, lat, lon, code):
            c = osm.Candidate(oid, "post", {"barrier": "border_control"}, lat, lon, "exact_osm")
            c.countries = {code}
            return c

        same = [mk("node/1", cp["lat"], cp["lon"], "UA"), mk("node/2", cp["lat"] + 0.00005, cp["lon"], "HU")]
        self.assertIn("one point twice", osm.match_checkpoint(cp, same)[1]["reason"])
        far = [mk("node/1", cp["lat"] + 0.03, cp["lon"], "UA"), mk("node/2", cp["lat"] - 0.03, cp["lon"], "HU")]
        self.assertIn("more than 6000 m", osm.match_checkpoint(cp, far)[1]["reason"])

    def test_no_elements_review(self):
        pair, review = osm.match_checkpoint(BY["yahodyn-dorohusk"], self.cands)
        self.assertIsNone(pair)
        self.assertIn("no border_control", review["reason"])

    def test_name_script_fallback(self):
        c = osm.Candidate("node/5", "post", {"name": "Пункт пропуску Вилок"}, 0, 0, "exact_osm")
        self.assertEqual(osm.side_country(c, "UA", "HU")[0], "UA")
        c2 = osm.Candidate("node/6", "post", {"addr:country": "HU"}, 0, 0, "exact_osm")
        self.assertEqual(osm.side_country(c2, "UA", "HU"), ("HU", "tag addr:country"))


def mkpost(oid, lat, lon, tags=None, countries=()):
    c = osm.Candidate(oid, "post", dict({"barrier": "border_control"}, **(tags or {})), lat, lon, "exact_osm")
    c.countries = set(countries)
    return c


class HeuristicsTest(unittest.TestCase):
    """Sprint 17.12.2026: language letters / words, place names, railway posts, nearest dominant cluster."""

    def test_neighbour_letters_and_words(self):
        cases = [("Przejście graniczne Korczowa", "UA", "PL", "PL"), ("Hraničný priechod Vyšné Nemecké", "UA", "SK", "SK"),
                 ("Határátkelő", "UA", "HU", "HU"), ("Vama Siret", "UA", "RO", "RO"),
                 ("Punctul de trecere Ocnița", "UA", "MD", "MD"), ("Митний пост Мамалига", "UA", "MD", "UA"),
                 ("Пункт пропуска Паланка", "UA", "MD", None)]  # Russian, near Moldova: unknown on purpose
        for name, home, nb, want in cases:
            c = osm.Candidate("node/1", "post", {"name": name}, 0, 0, "exact_osm")
            self.assertEqual(osm.side_country(c, home, nb)[0], want, name)

    def test_conflicting_letters_give_no_answer(self):
        c = osm.Candidate("node/1", "post", {"name": "Пункт пропуску / Przejście graniczne"}, 0, 0, "exact_osm")
        self.assertEqual(osm.side_country(c, "UA", "PL"), (None, "conflicting name evidence"))

    def test_place_name_with_transliteration(self):
        cp = BY["krakivets-korczowa"]
        places = osm.checkpoint_places(cp)
        ua = osm.Candidate("node/1", "post", {"name": "Krakovets border crossing"}, 0, 0, "exact_osm")
        pl = osm.Candidate("node/2", "post", {"name": "Korczowa"}, 0, 0, "exact_osm")
        self.assertEqual(osm.side_country(ua, "UA", "PL", places), ("UA", "place name"))
        self.assertEqual(osm.side_country(pl, "UA", "PL", places), ("PL", "place name"))
        self.assertEqual(osm.fold("Рава-Руська"), "ravaruska")
        self.assertEqual(osm.fold("Dołhobyczów"), "dolhobyczow")

    def test_railway_post_is_not_the_road_post(self):
        self.assertFalse(osm.is_road_post(mkpost("node/1", 0, 0, {"name": "Пункт пропуску Чоп-залізничний"})))
        self.assertFalse(osm.is_road_post(mkpost("node/1", 0, 0, {"railway": "station"})))
        self.assertTrue(osm.is_road_post(mkpost("node/1", 0, 0, {"name": "Пункт пропуску Чоп (Тиса)"})))

    def test_chop_pairs_with_the_road_post_and_lists_the_railway_one(self):
        pair, review = osm.match_checkpoint(BY["chop-zahony"], osm.parse_elements(UA_DOC))
        self.assertIsNone(review)
        self.assertEqual(pair["side_a"]["osm_id"], "node/900000011")
        self.assertEqual(pair["side_b"]["osm_id"], "node/900000013")
        self.assertEqual(pair["evidence"], {"side_a": "osm_area", "side_b": "osm_area"})

    def test_dominant_cluster_wins_and_close_clusters_go_to_review(self):
        cp = BY["kosyno-barabas"]
        lat, lon = cp["lat"], cp["lon"]
        hu = mkpost("node/3", lat - 0.002, lon - 0.01, countries=["HU"])
        near = mkpost("node/1", lat + 0.001, lon, countries=["UA"])          # ≈ 110 m
        far = mkpost("node/2", lat + 0.025, lon, countries=["UA"])           # ≈ 2.8 km
        pair, review = osm.match_checkpoint(cp, [near, far, hu])
        self.assertIsNone(review)
        self.assertEqual(pair["side_a"]["osm_id"], "node/1")
        twin = mkpost("node/4", lat - 0.006, lon, countries=["UA"])          # 1.4 km from node/5, about as near
        pair, review = osm.match_checkpoint(cp, [mkpost("node/5", lat + 0.007, lon, countries=["UA"]), twin, hu])
        self.assertIsNone(pair)
        self.assertIn("possibly two crossings", review["reason"])

    def test_midpoint_far_from_checkpoint_goes_to_review(self):
        cp = BY["kosyno-barabas"]
        a = mkpost("node/1", cp["lat"] + 0.031, cp["lon"], countries=["UA"])
        b = mkpost("node/2", cp["lat"] + 0.030, cp["lon"] + 0.002, countries=["HU"])
        pair, review = osm.match_checkpoint(cp, [a, b], radius=5000)
        self.assertIsNone(pair)
        self.assertIn("midpoint", review["reason"])

    def test_duty_free_side_from_nearest_post_is_labelled(self):
        cp = BY["kosyno-barabas"]
        cands = osm.parse_elements(UA_DOC)
        pair, _ = osm.match_checkpoint(cp, cands)
        df = osm.Candidate("node/77", "duty_free", {"shop": "duty_free"}, pair["side_b"]["lat"] + 0.001,
                           pair["side_b"]["lon"], "exact_osm")
        [item] = osm.duty_free_for(cp, [df], pair)
        self.assertEqual(item["side"], "neighbor")
        self.assertTrue(item["side_evidence"].startswith("nearest post"))
        self.assertLessEqual(item["distance_m"], 200)
        self.assertEqual(osm.validate_amenity(item), [])
        lone = osm.Candidate("node/78", "duty_free", {"shop": "duty_free"}, cp["lat"] + 0.012, cp["lon"], "exact_osm")
        self.assertEqual(osm.duty_free_for(cp, [lone], pair)[0]["side"], "unknown")
        too_far = osm.Candidate("node/79", "duty_free", {"shop": "duty_free"}, cp["lat"] + 0.05, cp["lon"], "exact_osm")
        self.assertEqual(osm.duty_free_for(cp, [too_far], pair), [])


class RunnerBudgetTest(unittest.TestCase):
    OK = (b'{"elements": []}', "application/json")

    def test_mirrors_rotate_between_attempts(self):
        urls = []

        def fetch(url, q):
            urls.append(url)
            if len(urls) < 3:
                raise osm.OverpassError("HTTP 502")
            return self.OK

        with quiet():
            r = osm.Runner(fetch=fetch, sleep=lambda s: None, cache_dir=None)
            self.assertIsNotNone(r.run("x", "Q"))
        self.assertEqual(len(set(urls)), min(3, len(osm.OVERPASS_URLS)))

    def test_time_budget_skips_the_rest_without_requests(self):
        t = [0.0]
        calls = []

        def fetch(url, q):
            calls.append(q)
            t[0] += 100
            return self.OK

        with quiet():
            r = osm.Runner(fetch=fetch, sleep=lambda s: None, cache_dir=None, budget_s=150, clock=lambda: t[0])
            self.assertIsNotNone(r.run("a", "Q1"))
            self.assertIsNotNone(r.run("b", "Q2"))
            self.assertIsNone(r.run("c", "Q3"))
        self.assertEqual(len(calls), 2)
        self.assertTrue(r.over_budget)
        self.assertIn("time budget", r.failed[0])


class DutyFreeTest(unittest.TestCase):
    def setUp(self):
        self.res = osm.discover_ua(CPS, None, UA_DOC, 3)
        self.items = {a["osm_id"]: a for a in self.res["amenities"]}

    def test_points_and_polygons(self):
        self.assertEqual(set(self.items), {"way/900000101", "node/900000102", "relation/900000201"})
        way = self.items["way/900000101"]
        self.assertEqual(way["geometry"]["type"], "Polygon")
        ring = way["geometry"]["coordinates"][0]
        self.assertEqual(ring[0], ring[-1])
        self.assertEqual(way["side"], "neighbor")
        self.assertEqual(way["hours"], "Mo-Su 08:00-20:00")
        self.assertNotIn("geometry", self.items["node/900000102"])
        self.assertEqual(self.items["node/900000102"]["side"], "ua")

    def test_multipolygon_relation_is_stitched_with_its_hole(self):
        rel = self.items["relation/900000201"]
        self.assertEqual(rel["geometry"]["type"], "Polygon")
        self.assertEqual(len(rel["geometry"]["coordinates"]), 2)  # outer + inner
        self.assertEqual(rel["checkpoint_slug"], "chop-zahony")

    def test_text_is_cleaned_and_valid(self):
        self.assertNotIn("<", self.items["node/900000102"]["name"])
        for a in self.items.values():
            self.assertEqual(osm.validate_amenity(a), [])
            self.assertFalse(a["verified"])
            self.assertEqual(a["source"], "osm_odbl")

    def test_dedupe_keeps_nearest_checkpoint(self):
        a = dict(self.items["way/900000101"])
        b = dict(a, checkpoint_slug="luzhanka-beregsurany")
        b.pop("distance_m")
        self.assertEqual([x["checkpoint_slug"] for x in osm.dedupe_amenities([b, a], CPS)], ["kosyno-barabas"])

    def test_stitch_rings(self):
        rings = osm.stitch_rings([[[0, 0], [1, 0], [1, 1]], [[0, 0], [0, 1], [1, 1]]])
        self.assertEqual(len(rings), 1)
        self.assertEqual(rings[0][0], rings[0][-1])


class ApplyTest(unittest.TestCase):
    def test_apply_respects_verified_and_backs_up(self):
        res = osm.discover_ua(CPS, None, UA_DOC, 3)
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "checkpoints.json"
            cps = json.loads(json.dumps(CPS))
            path.write_text(json.dumps(cps, ensure_ascii=False), encoding="utf-8")
            updated, applied, skipped = osm.apply_pairs(cps, res["pairs"])
            self.assertEqual(applied, ["chop-zahony", "kosyno-barabas"])
            osm.write_checkpoints(path, updated, Path(d) / "backup.json")
            self.assertTrue((Path(d) / "backup.json").exists())
            k = next(c for c in json.loads(path.read_text()) if c["slug"] == "kosyno-barabas")
            self.assertEqual(k["side_a"]["source"], "osm_odbl")
            self.assertIn("side_pair_distance_m", k)
            # a hand-verified side is never overwritten
            for c in cps:
                if c["slug"] == "kosyno-barabas":
                    c["side_a"] = dict(res["pairs"][1]["side_a"], source="verified", side_verified=True)
            _, applied2, skipped2 = osm.apply_pairs(cps, res["pairs"])
            self.assertEqual(applied2, ["chop-zahony"])
            self.assertIn("verified", skipped2[0])

    def test_cli_offline_with_apply(self):
        with tempfile.TemporaryDirectory() as d, quiet(), contextlib.redirect_stdout(io.StringIO()) as out:
            cp_path = Path(d) / "checkpoints.json"
            cp_path.write_text(osm.CHECKPOINTS.read_text(encoding="utf-8"), encoding="utf-8")
            rc = osm.main(["--offline", str(FIX / "overpass_ua_sample.json"), "--apply-ua", "--checkpoints", str(cp_path),
                           "--amenities-out", str(Path(d) / "am.json"), "--review-out", str(Path(d) / "rev.json"),
                           "--backup", str(Path(d) / "bk.json")])
            self.assertEqual(rc, 0)
            self.assertIn("exact side_a / side_b pairs | 2", out.getvalue())
            am = json.loads((Path(d) / "am.json").read_text())
            self.assertEqual(len(am["items"]), 3)
            rev = json.loads((Path(d) / "rev.json").read_text())
            self.assertEqual(len(rev["pairs_proposed"]), 2)
            self.assertEqual(len(json.loads(cp_path.read_text())), 43)

    def test_partial_run_keeps_other_review_entries(self):
        with tempfile.TemporaryDirectory() as d, quiet(), contextlib.redirect_stdout(io.StringIO()):
            cp_path = Path(d) / "checkpoints.json"
            cp_path.write_text(osm.CHECKPOINTS.read_text(encoding="utf-8"), encoding="utf-8")
            args = ["--offline", str(FIX / "overpass_ua_sample.json"), "--checkpoints", str(cp_path),
                    "--amenities-out", str(Path(d) / "am.json"), "--review-out", str(Path(d) / "rev.json")]
            osm.main(args)
            full = json.loads((Path(d) / "rev.json").read_text())
            osm.main(args + ["--only", "kosyno-barabas"])
            part = json.loads((Path(d) / "rev.json").read_text())
            self.assertEqual(len(part["review"]) + len(part["pairs_proposed"]), 43)
            self.assertEqual({x["slug"] for x in part["review"]}, {x["slug"] for x in full["review"]})

    def test_committed_production_files_have_no_invented_data(self):
        am = json.loads(osm.AMENITIES.read_text(encoding="utf-8"))
        for a in am["items"]:
            self.assertEqual(a["source"], "osm_odbl")
            self.assertFalse(a["osm_id"].endswith("/9000001"))
            self.assertFalse(str(a["osm_id"]).split("/")[1].startswith("9000000"))
        for c in CPS:
            for k in ("side_a", "side_b"):
                if k in c:
                    self.assertIn(c[k]["source"], ("osm_odbl", "verified"))
                    self.assertFalse(str(c[k].get("osm_id", "x/1")).split("/")[1].startswith("9000000"))


class GlobalTest(unittest.TestCase):
    def test_offline_global_pairs(self):
        doc = json.loads((FIX / "overpass_global_sample.json").read_text(encoding="utf-8"))
        res = osm.discover_global(None, doc, {"RO-MD"})
        self.assertEqual(len(res["crossings"]), 1)
        c = res["crossings"][0]
        self.assertEqual((c["side_a"]["country"], c["side_b"]["country"]), ("RO", "MD"))
        self.assertEqual(len(res["reviews"]), 1)  # the post without any country evidence


if __name__ == "__main__":
    unittest.main()


BOTH_DOC = json.loads((FIX / "overpass_both_areas_sample.json").read_text(encoding="utf-8"))


class BothCountryAreasTest(unittest.TestCase):
    """Posts inside both admin areas (overlapping polygons along the line): decided only by strong name evidence."""

    def setUp(self):
        self.cands = osm.parse_elements(BOTH_DOC)
        self.by = {c.osm_id: c for c in self.cands}

    def test_romanian_wording_decides_a_post_inside_both_areas(self):
        c = self.by["relation/900000502"]
        self.assertEqual(c.countries, {"UA", "MD"})
        side, why = osm.side_country(c, "UA", "MD", osm.checkpoint_places(BY["kelmentsi-larga"]))
        self.assertEqual(side, "MD")
        self.assertTrue(why.startswith("inside both country areas; name"), why)

    def test_kelmentsi_larga_pairs_with_the_moldovan_relation(self):
        pair, review = osm.match_checkpoint(BY["kelmentsi-larga"], self.cands)
        self.assertIsNone(review)
        self.assertEqual(pair["side_a"]["osm_id"], "node/900000501")
        self.assertEqual(pair["side_b"]["osm_id"], "relation/900000502")
        self.assertEqual(pair["side_b"]["coord_precision"], "terminal_center")
        self.assertIn("inside both country areas", pair["evidence"]["side_b"])

    def test_unnamed_post_inside_both_areas_stays_unknown(self):
        self.assertEqual(osm.side_country(self.by["node/900000503"], "UA", "PL"), (None, "inside both country areas"))
        pair, review = osm.match_checkpoint(BY["hrushiv-budomierz"], self.cands)
        self.assertIsNone(pair)
        self.assertIn("certain country UA (1 without country evidence)", review["reason"])

    def test_weak_hints_never_decide_inside_both_areas(self):
        # Cyrillic alone (MD side: Russian names occur) and the neighbour's place name in Cyrillic: the place name
        # is strong evidence and decides; script alone would not.
        c = self.by["node/900000506"]
        places = osm.checkpoint_places(BY["starokozache-tudora"])
        self.assertEqual(osm.side_country(c, "UA", "MD", places)[0], "MD")
        self.assertEqual(osm.side_country(c, "UA", "MD", None), (None, "inside both country areas"))

    def test_outside_areas_keep_the_old_order(self):
        # No area: Cyrillic script still means UA next to a Latin-script neighbour, Latin script the neighbour.
        cyr = osm.Candidate("node/1", "post", {"name": "Медика"}, 0, 0, "exact_osm")
        self.assertEqual(osm.side_country(cyr, "UA", "PL"), ("UA", "name script (Cyrillic)"))
        lat = osm.Candidate("node/2", "post", {"name": "Hrebenne"}, 0, 0, "exact_osm")
        self.assertEqual(osm.side_country(lat, "UA", "PL"), ("PL", "name script (Latin)"))
        both = osm.Candidate("node/3", "post", {"name": "Hrebenne"}, 0, 0, "exact_osm", countries={"UA", "PL"})
        self.assertEqual(osm.side_country(both, "UA", "PL"), (None, "inside both country areas"))


class RecheckReviewTest(unittest.TestCase):
    """--recheck-review: the review file through today's matcher, offline, as a projection (nothing is applied)."""

    REVIEW = {
        "review": [
            {"slug": "kelmentsi-larga", "reason": "no post with certain country MD (1 without country evidence)", "candidates": [
                {"osm_id": "node/900000601", "kind": "post", "name": "Ларга", "country": "UA", "evidence": "osm_area",
                 "lat": BY["kelmentsi-larga"]["lat"] + 0.0001, "lon": BY["kelmentsi-larga"]["lon"]},
                {"osm_id": "relation/900000602", "kind": "post", "name": "Punctul de trecere a frontierei „Larga - Kelmențî“",
                 "country": None, "evidence": "inside both country areas",
                 "lat": BY["kelmentsi-larga"]["lat"] - 0.0014, "lon": BY["kelmentsi-larga"]["lon"] + 0.0007}]},
            {"slug": "chop-zahony", "reason": "Overpass batch failed; run again", "candidates": []},
            {"slug": "zelena-medveja", "reason": "no border_control / customs element in OSM near the checkpoint", "candidates": []},
            {"slug": "rava-ruska-hrebenne", "reason": "no post with certain country UA", "candidates": [
                {"osm_id": "node/900000603", "kind": "post", "name": None, "country": "PL", "evidence": "osm_area",
                 "lat": BY["rava-ruska-hrebenne"]["lat"] + 0.001, "lon": BY["rava-ruska-hrebenne"]["lon"]}]},
        ],
        "missing": ["chop-zahony"],
    }

    def test_outcomes(self):
        rows = {r["slug"]: r for r in osm.recheck_review(self.REVIEW, CPS)}
        self.assertEqual(rows["kelmentsi-larga"]["outcome"], "would_pair")
        self.assertEqual(rows["kelmentsi-larga"]["side_b"], "relation/900000602")
        self.assertIn("--only kelmentsi-larga", rows["kelmentsi-larga"]["next_step"])
        self.assertEqual(rows["chop-zahony"]["outcome"], "refetch")
        self.assertEqual(rows["zelena-medveja"]["outcome"], "no_posts")
        self.assertEqual(rows["rava-ruska-hrebenne"]["outcome"], "one_side")
        self.assertIn("UA post", rows["rava-ruska-hrebenne"]["next_step"])

    def test_cli_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            rev = Path(d) / "review.json"
            rev.write_text(json.dumps(self.REVIEW, ensure_ascii=False), encoding="utf-8")
            before = osm.CHECKPOINTS.read_bytes()
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(osm.main(["--recheck-review", "--review-out", str(rev)]), 0)
            self.assertTrue(json.loads(out.getvalue())["projection_only"])
            self.assertEqual(osm.CHECKPOINTS.read_bytes(), before)
            self.assertEqual(json.loads(rev.read_text(encoding="utf-8")), self.REVIEW)
