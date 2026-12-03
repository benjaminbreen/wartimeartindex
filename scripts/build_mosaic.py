#!/usr/bin/env python3
"""Build a single compact mosaic bundle (mosaic.bin + mosaic.json) of 480 stratified
archival painting thumbnails from public/data/ for instant homepage rendering.

Filters for crisp, well-proportioned painting photographs across all archives
(German Sales 1933-45, DHM Linz & Göring, ERR & Loss Lists), center-crops to 96x96 WebP,
and packs them into a single ~550 KB binary file for zero-chatter first paint.
"""

from __future__ import annotations

import io
import json
import random
import struct
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

APP_DIR = Path("/Users/benbreen/Code/provenance-visual-index")
DATA_DIR = APP_DIR / "public" / "data"

SEED = 1941
TARGET_COUNTS = {
    0: 300,  # German Sales 1933-45
    1: 90,   # DHM Linz
    2: 30,   # DHM Göring
    3: 60,   # ERR / Wartime Loss
}
TILE_SIZE = 96
WEBP_QUALITY = 62


def main() -> None:
    t0 = time.time()
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    items = meta["items"]
    cats = meta["cats"]
    idx_bytes = (DATA_DIR / "thumb_idx.bin").read_bytes()
    shard_files = [
        (DATA_DIR / f"thumbs_{s:02d}.bin").open("rb")
        for s in range(8)
    ]

    # Group candidate indices by archive bucket with clean aspect ratios (0.60 .. 1.70)
    buckets: dict[int, list[int]] = {0: [], 1: [], 2: [], 3: []}
    seen_gs_pages: set[tuple[int, str]] = set()

    rng = random.Random(SEED)
    all_indices = list(range(len(items)))
    rng.shuffle(all_indices)

    for i in all_indices:
        rec = items[i]
        src = rec[0]
        asp = rec[-1] / 100.0
        if asp < 0.60 or asp > 1.70:
            continue
        if src == 0:
            page_key = (rec[1], rec[2])
            if page_key in seen_gs_pages:
                continue
            seen_gs_pages.add(page_key)
            buckets[0].append(i)
        elif src == 1:
            buckets[1].append(i)
        elif src == 2:
            buckets[2].append(i)
        else:
            buckets[3].append(i)

    selected: list[tuple[int, bytes, int, str]] = []

    for bucket_code, target in TARGET_COUNTS.items():
        got = 0
        for idx in buckets[bucket_code]:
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
                    # Reject washed-out, mostly white/black, or super-low-contrast scraps
                    arr = np.asarray(rgb.convert("L"), dtype=np.float32)
                    mean_l = float(arr.mean())
                    std_l = float(arr.std())
                    if std_l < 30.0 or mean_l < 25.0 or mean_l > 225.0:
                        continue
                    sq = ImageOps.fit(rgb, (TILE_SIZE, TILE_SIZE), method=Image.Resampling.LANCZOS)
                    out = io.BytesIO()
                    sq.save(out, format="WEBP", quality=WEBP_QUALITY, method=4)
                    blob = out.getvalue()
            except Exception:
                continue

            rec = items[idx]
            src = rec[0]
            if src == 0:
                cat = cats[rec[1]]
                short = f"{cat[1] or cat[0]}, {cat[3]}" if cat[3] else (cat[1] or cat[0])
            elif src == 1:
                short = f"Linz · {rec[3][:55]}" if rec[3] else f"Linz · {rec[2]}"
            elif src == 2:
                short = f"Göring · {rec[3][:55]}" if rec[3] else f"Göring · {rec[1]}"
            else:
                short = f"ERR · {rec[2][:55]}" if rec[2] else f"ERR · {rec[1]}"

            selected.append((idx, blob, src, short))
            got += 1

    for sf in shard_files:
        sf.close()

    rng.shuffle(selected)

    bin_path = DATA_DIR / "mosaic.bin"
    json_path = DATA_DIR / "mosaic.json"
    meta_rows = []
    offset = 0
    with bin_path.open("wb") as bf:
        for idx, blob, src, short in selected:
            bf.write(blob)
            meta_rows.append([idx, offset, len(blob), src, short])
            offset += len(blob)

    json_path.write_text(
        json.dumps({"tile_size": TILE_SIZE, "count": len(meta_rows), "tiles": meta_rows}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(
        f"Built mosaic: {len(meta_rows)} tiles | mosaic.bin={bin_path.stat().st_size/1e3:.1f} KB | "
        f"mosaic.json={json_path.stat().st_size/1e3:.1f} KB ({time.time()-t0:.2f}s)"
    )


if __name__ == "__main__":
    main()
