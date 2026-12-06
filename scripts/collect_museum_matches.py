"""Collect the museum matches found in the pilot workspace into scripts/museum_candidates.json.

Between v4 and v8 the pilot (run by Gemini, November–December 2026) compared this index's photographs with
about 37,600 paintings from museum and state collections. Each candidate pair was found by image similarity
(DINOv2) and then checked point by point (LoFTR keypoint matching with a perspective fit, then normalised
cross-correlation of the aligned images). This script keeps the pairs that passed the pilot's own bar for a
strong match (at least 95 matching points and a correlation of at least 0.65), maps each side onto this
index's record numbers, and fills in museum details from the pilot's download manifests.

The candidates are then checked by eye (scripts/museum_review.tsv) before build_museum_matches.py shows them.

Run:
  scripts/cache/.venv-atlas/bin/python scripts/collect_museum_matches.py
"""

import glob
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PILOT = Path("/Users/benbreen/Code/Historical Mysteries/lost-art-photographs-pilot-2026-11-30")
OUT = ROOT / "scripts" / "museum_candidates.json"

MANIFESTS = [
    "data_v3/nga/manifest.jsonl",
    "data_v4/aic_full/manifest.jsonl",
    "data_v4/museum_digital_full.jsonl",
    "data_v5/museums_v5/manifest_v5_museums.jsonl",
    "data_v6/manifest_v6_targets.jsonl",
    "data_v6/fast_eu/manifest_v6_fast_eu.jsonl",
    "data_v6/met_ep/manifest_met_ep_full.jsonl",
    "data_v6/met_ep/manifest_met_ep.jsonl",
    "data_v7/us_big3/manifest_v7_us_big3.jsonl",
    "data_v7/fast_apis/manifest_v7_fast_apis.jsonl",
    "data_v7/harvard/manifest_v7_harvard.jsonl",
    "data_v8/us_museums/manifest_v8_us_museums.jsonl",
]

INSTITUTIONS = {
    "nga_museum": "National Gallery of Art (Washington)",
    "aic_museum": "Art Institute of Chicago",
    "cleveland_museum": "Cleveland Museum of Art",
}


def jsonl(path):
    p = PILOT / path
    if not p.exists():
        return []
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()]


def main():
    order = (
        json.load(open(PILOT / "results_v5/v5_gs_lots_ids.json"))
        + json.load(open(PILOT / "results_v8/v8_dhm_ids.json"))
        + json.load(open(PILOT / "results_v5/v5_lost_ids.json"))
    )
    idx = {k: i for i, k in enumerate(order)}
    man = {}
    for m in MANIFESTS:
        for r in jsonl(m):
            man.setdefault(r["id"], r)

    out, internal = {}, {}
    for f in sorted(glob.glob(str(PILOT / "results_v[4-8]/*geo_verified.jsonl"))):
        sweep = Path(f).name.replace("_geo_verified.jsonl", "")
        rnd = Path(f).parent.name
        for line in open(f):
            if not line.strip():
                continue
            r = json.loads(line)
            inl, ncc = int(float(r.get("inliers_25") or 0)), float(r.get("ncc") or 0)
            if inl < 95 or ncc < 0.65:
                continue
            q = r.get("query_id") or r.get("lost_id") or r.get("crop_id")
            t = r.get("target_id") or r.get("mus_id")
            if r.get("query_id") and r.get("crop_id"):
                t = r["crop_id"]
            if q not in idx or not t:
                continue
            if t in idx:
                # Both photographs are in this index (for example a Linz record and an auction plate):
                # these belong on the Matches page, not the museum page.
                a, b = sorted((idx[q], idx[t]))
                if (a, b) not in internal or internal[(a, b)]["inliers"] < inl:
                    internal[(a, b)] = {"a": a, "b": b, "inliers": inl, "ncc": round(ncc, 3), "sweep": f"{rnd}/{sweep}",
                                         "paths": [r.get("query_path") or r.get("lost_path") or "", r.get("crop_path") or r.get("target_path") or ""]}
                continue
            m = man.get(t, {})
            g = lambda *ks: next((r.get(k) or m.get(k) for k in ks if r.get(k) or m.get(k)), "")
            inst = g("target_institution", "mus_institution", "institution")
            inst = INSTITUTIONS.get(inst, inst) or INSTITUTIONS.get(m.get("source"), "")
            inv = str(g("target_inv", "mus_inv", "accession_number", "inventory_no"))
            page = g("target_page_url", "mus_page_url", "page_url")
            if not inv and "clevelandart.org/art/" in page:
                inv = page.rsplit("/", 1)[1]
            key = f"{idx[q]}|{t}"
            e = {
                "idx": idx[q],
                "museum_id": t,
                "institution": inst,
                "inv": inv,
                "title": g("target_title", "mus_title", "title"),
                "artist": m.get("artist") or "",
                "date": m.get("date") or "",
                "dims": m.get("dimensions") or "",
                "provenance": g("target_provenance", "mus_provenance", "provenance"),
                "page_url": page,
                "image_url": m.get("url") or "",
                "image_path": g("target_path", "mus_path", "local_path"),
                "inliers": inl,
                "ncc": round(ncc, 3),
                "dino": round(float(r.get("dino_cos") or 0), 3),
                "sweep": f"{rnd}/{sweep}",
                "record_image_path": r.get("crop_path") or r.get("query_path") or r.get("lost_path") or "",
            }
            if key not in out or out[key]["inliers"] < inl:
                out[key] = e
    rows = sorted(out.values(), key=lambda e: (-e["inliers"], e["idx"]))
    pairs = sorted(internal.values(), key=lambda e: -e["inliers"])
    OUT.write_text(json.dumps({"museum": rows, "internal": pairs}, ensure_ascii=False, indent=1) + "\n")
    print(f"{len(rows)} museum pairs on {len({e['idx'] for e in rows})} records, {len(pairs)} pairs within the index -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
