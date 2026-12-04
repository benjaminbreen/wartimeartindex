#!/usr/bin/env python3
"""Build the two files the browser loads for keyword search and result cards.

Reads public/data/meta.json, labels.json and enrichment.json (which stay the source of truth for
the other build scripts) and writes:

  public/data/items.json   what a result card needs: source fields, record title and subtitle,
                           status, flags and object type per item. Loaded on the first search,
                           record lookup or filtered wall.
  public/data/search.json  one lower-case search string per item: record text, then a \\u0001,
                           then the image-only AI description and catalogue words. Loaded only
                           for keyword search.

Run after build_records.py or pack_enriched_data.py:  python3 scripts/build_search_files.py
"""

import gzip
import json
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "public" / "data"


def main():
    meta = json.loads((DATA / "meta.json").read_text(encoding="utf-8"))
    labels = json.loads((DATA / "labels.json").read_text(encoding="utf-8"))
    enr = json.loads((DATA / "enrichment.json").read_text(encoding="utf-8"))

    n = len(meta["items"])
    vis = enr.get("vis") or [None] * n
    cats_en = enr.get("cats_en") or [None] * len(meta["cats"])

    # cats: [slug, house, title, year, annotated, house_en, date_en]
    cats = []
    for c, ce in zip(meta["cats"], cats_en):
        ce = ce or ["", "", ""]
        cats.append([c[0], c[1], c[2], c[3], c[4], ce[0] or "", ce[2] or ""])

    # lab: [title, subtitle, status, flags, record type, image-only type, image-only title]
    lab = []
    search = []
    for i in range(n):
        lb = labels["items"][i] if i < len(labels["items"]) else None
        v = vis[i] if i < len(vis) else None
        rec_type = lb[5] if lb and len(lb) > 5 else -1
        lab.append(
            [
                lb[0] if lb else "",
                lb[1] if lb else "",
                lb[2] if lb else 0,
                lb[3] if lb else 0,
                rec_type,
                v[0] if v else -1,
                (v[3] or "") if v else "",
            ]
        )

        rec_text = (lb[4] if lb else "") or ""
        extra = []
        if v:
            extra += [v[3], v[4], v[5]]
        row = meta["items"][i]
        src = row[0]
        if src == 0:
            c = meta["cats"][row[1]]
            extra += [c[1], c[2], str(c[3] or ""), "auction"]
        elif src == 1:
            extra.append("linz")
        elif src == 2:
            extra.append("goering göring")
        elif src == 3:
            extra.append("err jeu de paume")
        search.append((rec_text + "\u0001" + " ".join(x for x in extra if x)).lower())

    items = {
        "count": n,
        "cats": cats,
        "status_codes": labels["status_codes"],
        "types": labels["types"],
        "vis_types": enr["types"],
        "type_counts": enr.get("type_counts"),
        "items": meta["items"],
        "lab": lab,
    }
    for name, obj in (("items.json", items), ("search.json", search)):
        raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (DATA / name).write_bytes(raw)
        print(f"{name}: {len(raw) / 1e6:.2f} MB raw, {len(gzip.compress(raw, 6)) / 1e6:.2f} MB gzip")


if __name__ == "__main__":
    main()
