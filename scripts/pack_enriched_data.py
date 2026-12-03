#!/usr/bin/env python3
"""Compile visual_descriptions.jsonl + cats_en.jsonl + items_en.jsonl into:
  1. public/data/enrichment.json  (compact columnar visual + English metadata index)
  2. public/data/mosaic.bin + mosaic.json  (600 clean non-placeholder tiles with English labels & object types)
"""

from __future__ import annotations

import io
import json
import random
import struct
import time
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

APP_DIR = Path("/Users/benbreen/Code/provenance-visual-index")
DATA_DIR = APP_DIR / "public" / "data"
CACHE_DIR = APP_DIR / "scripts" / "cache"

OBJECT_TYPES = [
    "painting",
    "drawing_print",
    "sculpture",
    "furniture",
    "ceramics_porcelain",
    "silver_metalwork",
    "textile_tapestry",
    "coins_medals",
    "jewelry_miniature",
    "decorative_other",
    "no_artwork_placeholder",
]

SUBJECTS = [
    "portrait",
    "landscape",
    "still_life",
    "religious",
    "genre_interior",
    "marine",
    "cityscape",
    "mythology_history",
    "animal",
    "decorative_object",
    "other",
]

STYLE_HINTS = [
    "",
    "Medieval / Gothic",
    "Renaissance",
    "Baroque",
    "Rococo",
    "Neoclassical / Louis XVI",
    "Biedermeier",
    "19th-Century",
    "Modern / Early 20th c.",
    "East Asian",
    "Historicist / Revival",
]

TYPE_TO_ID = {k: i for i, k in enumerate(OBJECT_TYPES)}
SUBJ_TO_ID = {k: i for i, k in enumerate(SUBJECTS)}
STYLE_TO_ID = {k: i for i, k in enumerate(STYLE_HINTS)}
PLACEHOLDER_ID = TYPE_TO_ID["no_artwork_placeholder"]

TILE_SIZE = 96
WEBP_QUALITY = 62


def main() -> None:
    t0 = time.time()
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    items = meta["items"]
    cats = meta["cats"]
    N = len(items)

    # 1. Load visual descriptions
    vis_map: dict[int, dict] = {}
    vis_path = CACHE_DIR / "visual_descriptions.jsonl"
    with vis_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            d = json.loads(line)
            vis_map[int(d["idx"])] = d

    missing_vis = N - len(vis_map)
    print(f"Loaded visual descriptions: {len(vis_map):,}/{N:,} (missing={missing_vis})", flush=True)

    # 2. Load translated GS catalogues
    cats_en_map: dict[int, dict] = {}
    cats_en_path = CACHE_DIR / "cats_en.jsonl"
    if cats_en_path.exists():
        with cats_en_path.open("r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    d = json.loads(line)
                    cats_en_map[int(d["id"])] = d
    print(f"Loaded translated GS catalogues: {len(cats_en_map):,}/{len(cats):,}", flush=True)

    # 3. Load translated DHM/ERR records
    items_en_map: dict[int, dict] = {}
    items_en_path = CACHE_DIR / "items_en.jsonl"
    if items_en_path.exists():
        with items_en_path.open("r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    d = json.loads(line)
                    items_en_map[int(d["idx"])] = d

    non_gs_start = next((i for i, r in enumerate(items) if r[0] != 0), N)
    print(
        f"Loaded translated DHM/ERR items: {len(items_en_map):,}/{N - non_gs_start:,} (offset={non_gs_start})",
        flush=True,
    )

    # Build compact columnar arrays
    cats_en = []
    for cid, c in enumerate(cats):
        tr = cats_en_map.get(cid)
        if tr:
            cats_en.append([tr.get("house_en", c[1]), tr.get("title_en", c[2]), tr.get("sale_date", "")])
        else:
            cats_en.append([c[1], c[2], ""])

    items_en = []
    for idx in range(non_gs_start, N):
        tr = items_en_map.get(idx)
        rec = items[idx]
        if tr:
            items_en.append([tr.get("title_en", ""), tr.get("prov_en", "")])
        else:
            raw_t = rec[3] if rec[0] in (1, 2) else rec[2]
            raw_p = rec[4] if rec[0] in (1, 2) else rec[3]
            items_en.append([raw_t, raw_p])

    vis_rows = []
    type_counts: Counter[str] = Counter()
    style_counts: Counter[str] = Counter()
    for idx in range(N):
        v = vis_map.get(idx)
        if v:
            t_id = TYPE_TO_ID.get(v.get("t", "decorative_other"), TYPE_TO_ID["decorative_other"])
            s_id = SUBJ_TO_ID.get(v.get("s", "other"), SUBJ_TO_ID["other"])
            st_id = STYLE_TO_ID.get(v.get("st", ""), 0)
            ti = str(v.get("ti", "")).strip()
            desc = str(v.get("d", "")).strip()
            tags_str = ", ".join(v.get("tg", [])[:5])
        else:
            t_id = TYPE_TO_ID["decorative_other"]
            s_id = SUBJ_TO_ID["other"]
            st_id = 0
            ti = ""
            desc = ""
            tags_str = ""
        vis_rows.append([t_id, s_id, st_id, ti, desc, tags_str])
        type_counts[OBJECT_TYPES[t_id]] += 1
        if st_id:
            style_counts[STYLE_HINTS[st_id]] += 1

    print("\nObject type breakdown:")
    for k, cnt in type_counts.most_common():
        print(f"  {k:24s}: {cnt:6,}")
    print("\nVisual style hints (top 10):")
    for k, cnt in style_counts.most_common(10):
        print(f"  {k:24s}: {cnt:6,}")

    enrichment = {
        "types": OBJECT_TYPES,
        "subjects": SUBJECTS,
        "styles": STYLE_HINTS,
        "type_counts": dict(type_counts),
        "cats_en": cats_en,
        "items_en_offset": non_gs_start,
        "items_en": items_en,
        "vis": vis_rows,
    }

    enr_path = DATA_DIR / "enrichment.json"
    enr_path.write_text(json.dumps(enrichment, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"\nWrote {enr_path.name}: {enr_path.stat().st_size / 1e6:.2f} MB", flush=True)

    # Rebuild mosaic.bin + mosaic.json (600 clean non-placeholder tiles, English labels, type IDs!)
    idx_bytes = (DATA_DIR / "thumb_idx.bin").read_bytes()
    shard_files = [(DATA_DIR / f"thumbs_{s:02d}.bin").open("rb") for s in range(8)]

    rng = random.Random(1945)
    # Stratified targets by object type so every filter view has a rich wall
    # Paintings (~360 across GS, Linz, Göring, ERR) + 240 across drawings, sculpture, furniture, silver/ceramics, textiles, coins/jewelry
    buckets: dict[str, list[int]] = {
        "painting_gs": [],
        "painting_dhm": [],
        "painting_err": [],
        "drawing_print": [],
        "sculpture": [],
        "furniture": [],
        "ceramics_silver": [],
        "textile": [],
        "coins_jewelry": [],
    }
    targets = {
        "painting_gs": 210,
        "painting_dhm": 100,
        "painting_err": 50,
        "drawing_print": 50,
        "sculpture": 50,
        "furniture": 50,
        "ceramics_silver": 40,
        "textile": 30,
        "coins_jewelry": 20,
    }

    order = list(range(N))
    rng.shuffle(order)
    seen_gs_pages: set[tuple[int, str]] = set()

    for i in order:
        t_id = vis_rows[i][0]
        if t_id == PLACEHOLDER_ID:
            continue
        rec = items[i]
        src = rec[0]
        asp = rec[-1] / 100.0
        if asp < 0.62 or asp > 1.65:
            continue
        if src == 0:
            pk = (rec[1], rec[2])
            if pk in seen_gs_pages:
                continue
            seen_gs_pages.add(pk)

        t_name = OBJECT_TYPES[t_id]
        if t_name == "painting":
            if src == 0:
                buckets["painting_gs"].append(i)
            elif src in (1, 2):
                buckets["painting_dhm"].append(i)
            else:
                buckets["painting_err"].append(i)
        elif t_name == "drawing_print":
            buckets["drawing_print"].append(i)
        elif t_name == "sculpture":
            buckets["sculpture"].append(i)
        elif t_name == "furniture":
            buckets["furniture"].append(i)
        elif t_name in ("ceramics_porcelain", "silver_metalwork"):
            buckets["ceramics_silver"].append(i)
        elif t_name == "textile_tapestry":
            buckets["textile"].append(i)
        elif t_name in ("coins_medals", "jewelry_miniature"):
            buckets["coins_jewelry"].append(i)

    selected: list[tuple[int, bytes, int, int, str]] = []
    for b_key, target in targets.items():
        got = 0
        for idx in buckets[b_key]:
            if got >= target:
                break
            shard, blen, off = struct.unpack_from("<HHI", idx_bytes, idx * 8)
            if blen == 0:
                continue
            sf = shard_files[shard]
            sf.seek(off)
            raw = sf.read(blen)
            try:
                with Image.open(io.BytesIO(raw)) as im:
                    rgb = im.convert("RGB")
                    arr = np.asarray(rgb.convert("L"), dtype=np.float32)
                    if float(arr.std()) < 30.0 or float(arr.mean()) < 24.0 or float(arr.mean()) > 226.0:
                        continue
                    sq = ImageOps.fit(rgb, (TILE_SIZE, TILE_SIZE), method=Image.Resampling.LANCZOS)
                    out = io.BytesIO()
                    sq.save(out, format="WEBP", quality=WEBP_QUALITY, method=4)
                    blob = out.getvalue()
            except Exception:
                continue

            rec = items[idx]
            src = rec[0]
            t_id = vis_rows[idx][0]
            v_title = vis_rows[idx][3]
            if src == 0:
                ce = cats_en[rec[1]]
                yr = cats[rec[1]][3]
                house_yr = f"{ce[0]}, {yr}" if yr else ce[0]
                short = f"{v_title} · {house_yr}" if v_title else house_yr
            else:
                ie = items_en[idx - non_gs_start]
                prefix = "Linz" if src == 1 else ("Göring" if src == 2 else "ERR")
                label_t = (ie[0] or v_title)[:65]
                short = f"{prefix} · {label_t}" if label_t else prefix

            selected.append((idx, blob, src, t_id, short))
            got += 1

    for sf in shard_files:
        sf.close()

    rng.shuffle(selected)

    bin_path = DATA_DIR / "mosaic.bin"
    json_path = DATA_DIR / "mosaic.json"
    meta_rows = []
    offset = 0
    with bin_path.open("wb") as bf:
        for idx, blob, src, t_id, short in selected:
            bf.write(blob)
            meta_rows.append([idx, offset, len(blob), src, t_id, short])
            offset += len(blob)

    json_path.write_text(
        json.dumps(
            {"tile_size": TILE_SIZE, "count": len(meta_rows), "types": OBJECT_TYPES, "tiles": meta_rows},
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    print(
        f"Rebuilt mosaic: {len(meta_rows)} clean tiles | mosaic.bin={bin_path.stat().st_size/1e3:.1f} KB | "
        f"mosaic.json={json_path.stat().st_size/1e3:.1f} KB ({time.time()-t0:.2f}s)",
        flush=True,
    )


if __name__ == "__main__":
    main()
