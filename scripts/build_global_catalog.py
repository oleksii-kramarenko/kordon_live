#!/usr/bin/env python3
"""Validate the international crossing drafts and build data/global/crossings_catalog.json (schema v2 + statistics).

    python3 scripts/build_global_catalog.py            # validate drafts, write the catalog
    python3 scripts/build_global_catalog.py --check    # validate and fail if the committed catalog is out of date
    python3 scripts/build_global_catalog.py --adapter-doc out/ro.json   # + anchors from a LIVE adapter run
    python3 scripts/build_global_catalog.py --report   # Markdown report per region / pair, writes nothing

Inputs (nothing else, nothing «from memory»):
  * data/global/drafts/<PAIR>.json — one file per border pair (RO-MD, RO-BG, HU-RS, HR-BA, HR-RS, BG-TR, US-MX,
    US-CA): names of both sides, crossing type (road / bridge / tunnel / ferry), which queue sources could cover it.
    Drafts carry NO coordinates.
  * data/global/osm_crossings_draft.json — optional, written by scripts/discover_osm_data.py --fetch-global (GitHub
    Actions → «Discover OSM border posts», mode global): pairs of real OSM posts. A draft crossing takes side_a /
    side_b from it only when the OSM post names match the draft names of both sides (transliteration-tolerant).
  * --adapter-doc FILE — optional v2 document from a live run of an adapter in scripts/adapters_global/ (never the
    synthetic fixtures): a crossing whose name matches takes the source's own marker position as anchor
    (precision «source_feed»).
  * data/global/sources_registry.json — which queue sources are open, and in what state their adapter is.

Output: data/global/crossings_catalog.json — {schema_version: 2, generated_at, status, regions, pairs, stats,
crossings[], observations: []}. Every crossing is a valid v2 crossing (scripts/validate_global_v2.py rules) with an
extra «catalog» block (type, verification, queue sources). No queue values: observations stay empty until a region is
switched on (src/data/regions.json → enabled). The 43 Ukrainian checkpoints are never part of it.

Python standard library only.
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from validate_global_v2 import validate_crossing  # noqa: E402

GLOBAL = ROOT / "data" / "global"
DRAFTS = GLOBAL / "drafts"
OSM_DRAFT = GLOBAL / "osm_crossings_draft.json"
REGISTRY = GLOBAL / "sources_registry.json"
REGIONS = ROOT / "src" / "data" / "regions.json"
OUT = GLOBAL / "crossings_catalog.json"

DRAFT_SCHEMA = "kordon-global-draft/1"
CROSSING_TYPES = ("road", "bridge", "tunnel", "ferry")
PAIR_RE = re.compile(r"^[A-Z]{2}-[A-Z]{2}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SOURCE_RE = re.compile(r"^[a-z0-9_]{2,40}$")
NAME_RE = re.compile(r"^[^<>\x00-\x1f]{2,80}$")
# A queue source counts as «open» when its licence allows public use without a review and an adapter exists.
OPEN_LICENCES = ("open_licence", "public_domain", "public_page")
ADAPTER_READY = ("production", "offline_tested")
NAME_MATCH = 0.82  # SequenceMatcher ratio of folded names for an OSM post / adapter crossing to count as the same place


# Serbian / Bulgarian Cyrillic → Latin skeleton (OSM names on the RS, BA and BG side are often Cyrillic only).
_CYR = {"а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "ђ": "dj", "е": "e", "ж": "z", "з": "z", "и": "i", "й": "i",
        "ј": "j", "к": "k", "л": "l", "љ": "lj", "м": "m", "н": "n", "њ": "nj", "о": "o", "п": "p", "р": "r", "с": "s",
        "т": "t", "ћ": "c", "у": "u", "ф": "f", "х": "h", "ц": "c", "ч": "c", "џ": "dz", "ш": "s", "щ": "st", "ъ": "a",
        "ь": "", "ю": "yu", "я": "ya"}


def fold(text: str) -> str:
    """ASCII skeleton for name matching: «Rădăuți-Prut» → «radautiprut», «Đala» → «dala», «Келебија» → «kelebija»."""
    t = "".join(_CYR.get(ch, ch) for ch in text.lower()).replace("đ", "d").replace("ı", "i").replace("ł", "l")
    t = unicodedata.normalize("NFKD", t)
    return re.sub(r"[^a-z]", "", "".join(ch for ch in t if not unicodedata.combining(ch)))


def words(text: str) -> list[str]:
    return [w for w in (fold(x) for x in re.split(r"[\s\-–—/(),.]+", text)) if len(w) >= 3]


def same_place(draft_name: str, other: str | None) -> bool:
    """True when the main word(s) of the draft name occur in the other name (or nearly so)."""
    if not other:
        return False
    a, b = fold(draft_name.split("(")[0]), fold(other)
    if not a or not b:
        return False
    if a in b:
        return True
    return any(difflib.SequenceMatcher(None, w, x).ratio() >= NAME_MATCH
               for w in words(draft_name.split("(")[0]) for x in words(other))


# --------------------------------------------------------------------------------------------------
# Drafts
# --------------------------------------------------------------------------------------------------


def validate_draft(doc: object, fname: str, known_sources: set[str], region_ids: set[str]) -> list[str]:
    e: list[str] = []
    if not isinstance(doc, dict):
        return [f"{fname}: not an object"]
    if doc.get("schema") != DRAFT_SCHEMA:
        e.append(f"{fname}: schema must be {DRAFT_SCHEMA}")
    pair = doc.get("pair")
    if not (isinstance(pair, str) and PAIR_RE.match(pair)) or f"{pair}.json" != fname:
        e.append(f"{fname}: pair must be XX-YY and match the file name")
        return e
    a, b = pair.split("-")
    if doc.get("country_a") != a or doc.get("country_b") != b or a == b:
        e.append(f"{fname}: country_a / country_b must be {a} / {b}")
    if "UA" in (a, b):
        e.append(f"{fname}: Ukrainian crossings belong to src/data/checkpoints.json, not to data/global/")
    if doc.get("region") not in region_ids:
        e.append(f"{fname}: region {doc.get('region')!r} is not in src/data/regions.json")
    if doc.get("status") != "draft":
        e.append(f"{fname}: status must be «draft»")
    items = doc.get("crossings")
    if not isinstance(items, list) or not items:
        return e + [f"{fname}: crossings must be a non-empty list"]
    seen: set[str] = set()
    for i, c in enumerate(items):
        w = f"{fname} #{i}"
        if not isinstance(c, dict):
            e.append(f"{w}: not an object")
            continue
        extra = set(c) - {"slug", "name_a", "name_b", "type", "queue_source_ids", "source_match"}
        if extra:
            e.append(f"{w}: unknown keys {sorted(extra)} (coordinates are never written into drafts)")
        slug = c.get("slug")
        if not (isinstance(slug, str) and SLUG_RE.match(slug) and len(slug) <= 70):
            e.append(f"{w}: slug")
        elif slug in seen:
            e.append(f"{w}: duplicate slug {slug}")
        else:
            seen.add(slug)
        for k in ("name_a", "name_b"):
            if not (isinstance(c.get(k), str) and NAME_RE.match(c[k])):
                e.append(f"{w}: {k}")
        if c.get("type") not in CROSSING_TYPES:
            e.append(f"{w}: type must be one of {CROSSING_TYPES}")
        qs = c.get("queue_source_ids")
        if not (isinstance(qs, list) and all(isinstance(s, str) and SOURCE_RE.match(s) for s in qs)):
            e.append(f"{w}: queue_source_ids")
        else:
            for s in qs:
                if s not in known_sources:
                    e.append(f"{w}: queue source {s} is not in sources_registry.json")
        sm = c.get("source_match", {})
        if not isinstance(sm, dict) or any(k not in (qs or []) or not (isinstance(v, str) and 2 <= len(v) <= 80)
                                           for k, v in sm.items()):
            e.append(f"{w}: source_match keys must be among queue_source_ids, values 2–80 characters")
    return e


# --------------------------------------------------------------------------------------------------
# Real coordinates: OSM pairs and live adapter documents
# --------------------------------------------------------------------------------------------------


def osm_pairs_for(pair: str, osm_doc: dict | None) -> list[dict]:
    if not osm_doc:
        return []
    return [x for x in osm_doc.get("crossings", []) if isinstance(x, dict) and x.get("pair") == pair]


GENERIC = re.compile(r"^[A-Z]{2}$")  # discover_osm_data.py names an unnamed post by its country code


def match_osm(item: dict, candidates: list[dict], used: set[str]) -> tuple[dict | None, str]:
    """(OSM pair, how) for a draft crossing; (None, '') when zero or several candidates fit.

    «both names» — each post's names match its side of the draft (strongest);
    «one name» — one post matches its side and the other post is unnamed or carries a name of this same crossing
    (e.g. both Croatian and Bosnian posts called «Svilaj»). The OSM pair itself was formed from posts of the two
    countries 15 m – 6 km apart, so one named side is enough to know which crossing it is. Only a unique fit counts."""
    strong, weak = [], []
    for x in candidates:
        if x.get("id") in used:
            continue
        sa, sb = x.get("side_a") or {}, x.get("side_b") or {}
        names_a = " ".join(str(v) for v in (sa.get("name"), sa.get("local_name")) if v)
        names_b = " ".join(str(v) for v in (sb.get("name"), sb.get("local_name")) if v)
        ma, mb = same_place(item["name_a"], names_a), same_place(item["name_b"], names_b)
        if ma and mb:
            strong.append(x)
            continue

        def ok_other(side: dict, names: str) -> bool:
            return (bool(GENERIC.match(str(side.get("name") or "").strip()))
                    or same_place(item["name_a"], names) or same_place(item["name_b"], names))

        if (ma and ok_other(sb, names_b)) or (mb and ok_other(sa, names_a)):
            weak.append(x)
    if len(strong) == 1:
        return strong[0], "both names"
    if not strong and len(weak) == 1:
        return weak[0], "one name"
    return None, ""


def side_from_osm(s: dict, country: str) -> dict:
    out = {"country": country, "name": str(s.get("name") or country)[:120], "lat": s["lat"], "lon": s["lon"],
           "coord_precision": s.get("coord_precision", "unverified"), "side_verified": False, "source": "osm_odbl"}
    if s.get("osm_id"):
        out["osm_id"] = s["osm_id"]
    if s.get("local_name") and s["local_name"] != out["name"]:
        out["local_name"] = str(s["local_name"])[:120]
    if out["coord_precision"] not in ("exact_osm", "terminal_center", "unverified"):
        out["coord_precision"] = "unverified"
    return out


def adapter_anchor(item: dict, a: str, b: str, docs: list[dict]) -> tuple[dict | None, str | None]:
    """Anchor published by a live source feed for this crossing (its own marker), with the source id."""
    for doc in docs:
        for c in doc.get("crossings", []):
            if {c.get("country_a"), c.get("country_b")} != {a, b} or not c.get("anchor"):
                continue
            for sid in c.get("source_ids", []):
                want = item.get("source_match", {}).get(sid)
                if want and same_place(want, c.get("name")):
                    an = c["anchor"]
                    return {"lat": an["lat"], "lon": an["lon"], "precision": "source_feed"}, sid
    return None, None


# --------------------------------------------------------------------------------------------------
# Build
# --------------------------------------------------------------------------------------------------


def build(drafts: dict[str, dict], registry: dict, regions: dict, osm_doc: dict | None, adapter_docs: list[dict],
          generated_at: str) -> dict:
    sources = {s["id"]: s for s in registry["sources"]}
    open_sources = {sid for sid, s in sources.items()
                    if s.get("license_status") in OPEN_LICENCES and s.get("adapter_status") in ADAPTER_READY}
    crossings: list[dict] = []
    pairs: dict[str, dict] = {}
    for pair in sorted(drafts):
        d = drafts[pair]
        a, b = d["country_a"], d["country_b"]
        candidates = osm_pairs_for(pair, osm_doc)
        used: set[str] = set()
        pstats = {"region": d["region"], "crossings": 0, "with_coordinates": 0, "with_both_sides": 0,
                  "with_open_queue_source": 0, "types": {}}
        for item in d["crossings"]:
            cid = f"{a.lower()}-{b.lower()}-{item['slug']}"
            osm, how = match_osm(item, candidates, used)
            anchor, anchor_src = adapter_anchor(item, a, b, adapter_docs)
            c: dict = {
                "id": cid, "region": d["region"], "country_a": a, "country_b": b,
                "name": f"{item['name_a']} – {item['name_b']}", "local_names": {a: item["name_a"], b: item["name_b"]},
                "anchor": anchor, "vehicle_classes": [], "source_ids": ["global_catalog_draft"],
                "amenities": {"duty_free": []},
            }
            evidence = ["names: draft (reference lists, not checked on site)"]
            if osm:
                used.add(osm["id"])
                c["side_a"] = side_from_osm(osm["side_a"], a)
                c["side_b"] = side_from_osm(osm["side_b"], b)
                if isinstance(osm.get("side_pair_distance_m"), int):
                    c["side_pair_distance_m"] = osm["side_pair_distance_m"]
                evidence.append(f"sides: OpenStreetMap {osm['side_a'].get('osm_id')} / {osm['side_b'].get('osm_id')} "
                                f"(matched by {how})")
            if anchor_src:
                evidence.append(f"anchor: marker of {anchor_src}")
            qs = item["queue_source_ids"]
            open_qs = [s for s in qs if s in open_sources]
            has_coords = bool(anchor or osm)
            c["catalog"] = {
                "pair": pair,
                "type": item["type"],
                "type_verified": False,
                "verification": {
                    "status": "osm_sides" if osm else "source_anchor" if anchor else "unverified",
                    "coordinates": "osm" if osm else "source_feed" if anchor else "none",
                    "evidence": evidence,
                },
                "queue_sources": [{"id": s, "adapter_status": sources[s]["adapter_status"],
                                   "license_status": sources[s]["license_status"], "open": s in open_sources,
                                   **({"match_name": item["source_match"][s]} if s in item.get("source_match", {}) else {})}
                                  for s in qs],
                "live_queue": False,
            }
            errs = validate_crossing({k: v for k, v in c.items() if k != "catalog"})
            if errs:
                raise SystemExit(f"invalid v2 crossing {cid}: {errs}")
            crossings.append(c)
            pstats["crossings"] += 1
            pstats["with_coordinates"] += has_coords
            pstats["with_both_sides"] += bool(osm)
            pstats["with_open_queue_source"] += bool(open_qs)
            pstats["types"][item["type"]] = pstats["types"].get(item["type"], 0) + 1
        pairs[pair] = pstats

    def count(key) -> dict:
        out: dict[str, int] = {}
        for c in crossings:
            for k in key(c):
                out[k] = out.get(k, 0) + 1
        return dict(sorted(out.items()))

    stats = {
        "crossings": len(crossings),
        "pairs": len(pairs),
        "by_region": count(lambda c: [c["region"]]),
        "by_country": count(lambda c: [c["country_a"], c["country_b"]]),
        "by_pair": {p: s["crossings"] for p, s in pairs.items()},
        "by_type": count(lambda c: [c["catalog"]["type"]]),
        "by_verification": count(lambda c: [c["catalog"]["verification"]["status"]]),
        "with_coordinates": sum(1 for c in crossings if c["catalog"]["verification"]["coordinates"] != "none"),
        "with_both_sides": sum(1 for c in crossings if "side_a" in c),
        "with_open_queue_source": sum(1 for c in crossings if any(q["open"] for q in c["catalog"]["queue_sources"])),
        "queue_sources": count(lambda c: [q["id"] for q in c["catalog"]["queue_sources"]]),
    }
    region_info = {rid: {"enabled": bool(r.get("enabled")), "status": r.get("status"), "pairs": r.get("pairs", [])}
                   for rid, r in regions["regions"].items() if not r.get("enabled")}
    return {
        "schema_version": 2,
        "generated_at": generated_at,
        "status": "draft — not used by the site; regions stay enabled: false until verified",
        "note": ("Built by scripts/build_global_catalog.py from data/global/drafts/*.json. Coordinates only from "
                 "OpenStreetMap (osm_crossings_draft.json) or a live source feed; none are invented. No queue values."),
        "attribution": "Sides: © OpenStreetMap contributors, ODbL 1.0 (where present)",
        "regions": region_info,
        "pairs": pairs,
        "stats": stats,
        "crossings": crossings,
        "observations": [],
    }


# --------------------------------------------------------------------------------------------------
# Report per region / pair (what is missing before a region may be switched on)
# --------------------------------------------------------------------------------------------------

# Launch thresholds, the same as docs/GLOBAL_DATA_SOURCES_AUDIT.md → «Критерії вмикання регіонів».
LAUNCH_MIN_BOTH_SIDES = 1.0     # every crossing of a pair has both sides from OSM or verified by hand
LAUNCH_SOURCE_STATUS = "production"  # the queue adapter runs on the schedule (offline tests alone are not enough)


def adapter_name(source: dict) -> str | None:
    """«scripts/adapters_global/cbp_bwt.py» → «cbp_bwt»; None for sources without an adapter."""
    path = source.get("adapter") or ""
    m = re.search(r"adapters_global/([a-z0-9_]+)\.py", path)
    return m.group(1) if m else None


def region_report(doc: dict, registry: dict, regions: dict) -> dict:
    """Per planned region and pair: crossings, coordinates, both sides, queue sources with a ready adapter, gaps, and
    which launch criteria are met. Built from the catalog only (no network)."""
    sources = {s["id"]: s for s in registry["sources"]}
    out: dict = {"regions": {}}
    for rid, r in regions["regions"].items():
        if r.get("enabled"):
            continue
        rows = []
        for pair in r.get("pairs", []):
            cs = [c for c in doc["crossings"] if c["catalog"]["pair"] == pair]
            src_ids = sorted({q["id"] for c in cs for q in c["catalog"]["queue_sources"]})
            adapters = sorted({adapter_name(sources[s]) for s in src_ids if s in sources and adapter_name(sources[s])})
            ready = [s for s in src_ids if sources.get(s, {}).get("adapter_status") in ADAPTER_READY
                     and sources[s].get("license_status") in OPEN_LICENCES]
            n = len(cs)
            both = sum(1 for c in cs if c.get("side_a") and c.get("side_b"))
            coords = sum(1 for c in cs if c["catalog"]["verification"]["coordinates"] != "none")
            with_src = sum(1 for c in cs if any(q["open"] for q in c["catalog"]["queue_sources"]))
            criteria = {
                "both_sides": bool(n) and both / n >= LAUNCH_MIN_BOTH_SIDES,
                "open_source": bool(ready) and with_src == n,
                "adapter_scheduled": bool(ready) and all(sources[s]["adapter_status"] == LAUNCH_SOURCE_STATUS for s in ready),
                "licence_clear": bool(ready) and all(sources[s]["license_status"] in ("open_licence", "public_domain") for s in ready),
            }
            gaps = []
            if n - both:
                gaps.append(f"{n - both} без координат обох сторін")
            if not src_ids:
                gaps.append("немає відкритого джерела черг")
            elif n - with_src:
                gaps.append(f"{n - with_src} без джерела черг")
            if ready and not criteria["adapter_scheduled"]:
                gaps.append("адаптер лише офлайн-перевірений")
            if ready and not criteria["licence_clear"]:
                gaps.append("потрібна юридична перевірка public_page")
            rows.append({"pair": pair, "crossings": n, "with_coordinates": coords, "with_both_sides": both,
                         "with_open_queue_source": with_src, "sources": src_ids, "adapters": adapters,
                         "criteria": criteria, "gaps": gaps, "ready": all(criteria.values())})
        out["regions"][rid] = {"label_ua": r.get("label_ua"), "status": r.get("status"), "enabled": False,
                               "pairs": rows, "ready": bool(rows) and all(x["ready"] for x in rows)}
    return out


def report_markdown(rep: dict) -> str:
    yes = lambda v: "так" if v else "ні"  # noqa: E731
    lines = []
    for rid, r in rep["regions"].items():
        lines += [f"### `{rid}` — {r['label_ua']} ({r['status']}, enabled: false)", "",
                  "| Пара | Переходів | З координатами | Обидві сторони | З відкритим джерелом | Адаптери | "
                  "Обидві сторони ✓ | Джерело ✓ | За розкладом ✓ | Ліцензія ✓ | Чого бракує |",
                  "| --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |"]
        for p in r["pairs"]:
            c = p["criteria"]
            lines.append(f"| {p['pair']} | {p['crossings']} | {p['with_coordinates']} | {p['with_both_sides']} | "
                         f"{p['with_open_queue_source']} | {', '.join(f'`{a}`' for a in p['adapters']) or '—'} | "
                         f"{yes(c['both_sides'])} | {yes(c['open_source'])} | {yes(c['adapter_scheduled'])} | "
                         f"{yes(c['licence_clear'])} | {'; '.join(p['gaps']) or '—'} |")
        lines += ["", f"Готовий до вмикання: **{yes(r['ready'])}**", ""]
    return "\n".join(lines)


def load_drafts(folder: Path, known_sources: set[str], region_ids: set[str]) -> tuple[dict[str, dict], list[str]]:
    drafts: dict[str, dict] = {}
    errors: list[str] = []
    for f in sorted(folder.glob("*.json")):
        try:
            doc = json.loads(f.read_text(encoding="utf-8"))
        except json.JSONDecodeError as ex:
            errors.append(f"{f.name}: broken JSON: {ex}")
            continue
        errs = validate_draft(doc, f.name, known_sources, region_ids)
        errors += errs
        if not errs:
            drafts[doc["pair"]] = doc
    return drafts, errors


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--drafts", type=Path, default=DRAFTS)
    ap.add_argument("--osm", type=Path, default=OSM_DRAFT)
    ap.add_argument("--adapter-doc", type=Path, action="append", default=[],
                    help="v2 document from a LIVE adapter run (anchors «source_feed»); never a synthetic fixture")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--now", help="generated_at (default: the newest «updated» date of the drafts, for stable output)")
    ap.add_argument("--check", action="store_true", help="fail if --out differs from what would be written")
    ap.add_argument("--report", action="store_true", help="print a Markdown report per region / pair; writes nothing")
    a = ap.parse_args(argv)

    registry = json.loads(REGISTRY.read_text(encoding="utf-8"))
    regions = json.loads(REGIONS.read_text(encoding="utf-8"))
    known = {s["id"] for s in registry["sources"]}
    drafts, errors = load_drafts(a.drafts, known, set(regions["regions"]))
    for rid, r in regions["regions"].items():
        if not r.get("enabled"):
            for p in r.get("pairs", []):
                if p not in drafts:
                    errors.append(f"regions.json: {rid} lists {p}, but data/global/drafts/{p}.json is missing or invalid")
    if errors:
        print("Draft errors:\n  " + "\n  ".join(errors), file=sys.stderr)
        return 1
    for p in a.adapter_doc:
        if "fixtures" in p.parts:
            print(f"refusing {p}: synthetic fixtures are not a source of coordinates", file=sys.stderr)
            return 1
    osm_doc = json.loads(a.osm.read_text(encoding="utf-8")) if a.osm.exists() else None
    adapter_docs = [json.loads(p.read_text(encoding="utf-8")) for p in a.adapter_doc]
    generated = a.now or (max(d["updated"] for d in drafts.values()) + "T00:00:00Z")
    doc = build(drafts, registry, regions, osm_doc, adapter_docs, generated)
    text = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    if a.report:
        print(report_markdown(region_report(doc, registry, regions)))
        return 0
    s = doc["stats"]
    summary = (f"catalog: {s['crossings']} crossings in {s['pairs']} pairs; coordinates {s['with_coordinates']}, "
               f"both sides {s['with_both_sides']}, open queue source {s['with_open_queue_source']}; "
               f"types {s['by_type']}")
    if a.check:
        current = a.out.read_text(encoding="utf-8") if a.out.exists() else ""
        if current != text:
            print(f"{a.out.relative_to(ROOT) if a.out.is_relative_to(ROOT) else a.out} is out of date: "
                  "run python3 scripts/build_global_catalog.py", file=sys.stderr)
            return 1
        print(summary)
        return 0
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(text, encoding="utf-8")
    print(summary)
    return 0


if __name__ == "__main__":
    sys.exit(main())
