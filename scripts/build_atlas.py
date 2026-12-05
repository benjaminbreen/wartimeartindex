#!/usr/bin/env python3
"""Build the data for the all-images page (atlas.html) and the endless homepage wall.

Outputs in public/data/:
  atlas16.webp          every item as a 16 px square, 192 per row (one sheet)
  atlas32_N.webp        every item as a 32 px square, 128 x 128 per sheet (3 sheets)
  atlas_keys.bin        per-item sort keys (see KEY_FIELDS below), little-endian
  atlas.json            vocabularies, sheet layout, group order, similarity grid size
  atlas_titles.json     short title and artist per item, for hover captions

The similarity layout puts the DINOv2 embeddings (the same ones visual search uses)
through UMAP into 2D, then assigns each item to one cell of a fixed grid by recursive
bisection, so neighbouring cells hold visually similar photographs.

Needs umap-learn, which the system Python does not have:
  uv venv --python 3.12 scripts/cache/.venv-atlas
  uv pip install --python scripts/cache/.venv-atlas/bin/python umap-learn pillow numpy
  scripts/cache/.venv-atlas/bin/python scripts/build_atlas.py
Add --skip-umap to reuse the cached 2D layout (scripts/cache/atlas_umap.npy).
"""

from __future__ import annotations

import argparse
import colorsys
import io
import json
import re
import struct
import sys
import time
import unicodedata
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

APP_DIR = Path(__file__).resolve().parent.parent
DATA = APP_DIR / "public" / "data"
CACHE = APP_DIR / "scripts" / "cache"

SMALL = 16
SMALL_COLS = 192
LARGE = 32
LARGE_PER_SIDE = 128  # 4096 px sheets
SIM_COLS = 240  # similarity grid width; rows follow from the item count

# Per-item record in atlas_keys.bin (16 bytes):
#   u32 sim_cell     cell in the similarity grid (row * SIM_COLS + col)
#   u16 archive_rank position when sorted by archive, sale date, catalogue, page
#   u16 artist_rank  position when sorted by artist surname (unknown last)
#   u16 colour_rank  position when sorted by tone (black-and-white by brightness, then colour by hue)
#   u8  status       index into labels.status_codes
#   u8  type         index into atlas.json types (255 = no photograph of the object)
#   u8  subject      index into atlas.json subjects
#   u8  src          0 auction, 1 Linz, 2 Göring, 3 ERR, 4 Wikimedia
#   u8  year         sale year - 1900 for auction lots, 0 otherwise
#   u8  initial      first letter of the artist's surname (ASCII A-Z), 0 when unknown
#   u8  r, g, b      mean colour of the square crop
#   u8  hidden       1 when the item is withdrawn from the index (labels flag 16)
KEY_FMT = "<IHHHBBBBBBBBBB"
KEY_SIZE = struct.calcsize(KEY_FMT)

SUBJECT_ORDER = [
    "portrait", "religious", "mythology_history", "genre_interior", "landscape",
    "cityscape", "marine", "animal", "still_life", "decorative_object", "other",
]


def load_thumb(idx_bytes: bytes, shards: list, i: int) -> Image.Image | None:
    shard, length, offset = struct.unpack_from("<HHI", idx_bytes, i * 8)
    if length == 0:
        return None
    f = shards[shard]
    f.seek(offset)
    return Image.open(io.BytesIO(f.read(length))).convert("RGB")


def square(img: Image.Image, size: int) -> Image.Image:
    w, h = img.size
    s = min(w, h)
    box = ((w - s) // 2, (h - s) // 2, (w - s) // 2 + s, (h - s) // 2 + s)
    return img.crop(box).resize((size, size), Image.LANCZOS)


def fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    return "".join(c for c in s if not unicodedata.combining(c)).lower().strip()


GENERIC = re.compile(
    r"^(unbekannt|anonym|keine|unknown|anonymous|meister|nach|after|schule|school|deutsch|französisch|"
    r"italienisch|niederländisch|flämisch|nr\b|no\b|n\b|tafel|abb|plate|lot\b|kat\b|\d)",
    re.I,
)


def artist_of(rec: dict) -> str:
    """Best-effort artist name as displayed, '' when unknown."""
    src = rec.get("src")
    name = ""
    if src in (1, 2):
        name = rec.get("artist") or ""
    elif src == 3:
        name = rec.get("artist_en") or rec.get("artist") or ""
    elif src == 4:
        name = rec.get("artist") or ""
    if not name:
        t = ((rec.get("ai") or {}).get("title_en") or "")
        if " — " in t:
            name = t.split(" — ", 1)[0]
        elif src == 0 and rec.get("caption") and ". " in rec["caption"]:
            name = rec["caption"].split(". ", 1)[0]
    name = re.sub(r"\s*\(.*?\)\s*", " ", name).strip(" ,.;")
    if not name or len(name) < 3 or GENERIC.match(name) or len(name) > 60 or re.search(r"\bNr\b", name):
        return ""
    return name


def surname_key(name: str) -> str:
    if "," in name:
        return fold(name.split(",", 1)[0])
    parts = name.split()
    # keep particles with the surname ("van Dyck" sorts under d, as is usual)
    return fold(parts[-1]) if parts else ""


def grid_assign(xy: np.ndarray, cols: int, rows: int) -> np.ndarray:
    """Assign points to grid cells by recursive bisection. Returns cell index per point."""
    n = len(xy)
    cells = np.full(n, -1, dtype=np.int64)
    stack = [(np.arange(n), 0, 0, cols, rows)]
    while stack:
        ids, c0, r0, w, h = stack.pop()
        if len(ids) == 0:
            continue
        if w * h == 1 or len(ids) == 1:
            # one cell (or one point): place in the first cell of the block
            cells[ids[0]] = r0 * cols + c0
            if len(ids) > 1:  # should not happen; capacity is respected below
                raise RuntimeError("grid overflow")
            continue
        if w >= h:
            wl = w // 2
            cap_l = wl * h
            axis, a, b = 0, (c0, r0, wl, h), (c0 + wl, r0, w - wl, h)
        else:
            hl = h // 2
            cap_l = w * hl
            axis, a, b = 1, (c0, r0, w, hl), (c0, r0 + hl, w, h - hl)
        cap_r = w * h - cap_l
        # split in proportion to capacity so empty cells spread evenly
        k = int(round(len(ids) * cap_l / (w * h)))
        k = max(len(ids) - cap_r, min(cap_l, k))
        order = ids[np.argsort(xy[ids, axis], kind="stable")]
        stack.append((order[:k], *a))
        stack.append((order[k:], *b))
    return cells


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-umap", action="store_true")
    args = ap.parse_args()
    t0 = time.time()

    manifest = json.loads((DATA / "manifest.json").read_text())
    meta = json.loads((DATA / "meta.json").read_text())
    labels = json.loads((DATA / "labels.json").read_text())
    items = meta["items"]
    n = len(items)
    rows_l = labels["items"]
    types = labels["types"]

    records: list[dict] = [None] * n  # type: ignore
    for f in sorted((DATA / "records").glob("r*.json")):
        for r in json.loads(f.read_text()):
            records[r["idx"]] = r
    print(f"{n:,} items, records loaded ({time.time() - t0:.0f}s)")

    # ---------- sheets and mean colours ----------
    idx_bytes = (DATA / "thumb_idx.bin").read_bytes()
    shards = [(DATA / f"thumbs_{s:02d}.bin").open("rb") for s in range(manifest["thumb_shards"])]
    small_rows = (n + SMALL_COLS - 1) // SMALL_COLS
    sheet_s = Image.new("RGB", (SMALL_COLS * SMALL, small_rows * SMALL), (128, 128, 128))
    per_sheet = LARGE_PER_SIDE * LARGE_PER_SIDE
    n_large = (n + per_sheet - 1) // per_sheet
    sheets_l = []
    for k in range(n_large):
        cnt = min(per_sheet, n - k * per_sheet)
        h = ((cnt + LARGE_PER_SIDE - 1) // LARGE_PER_SIDE) * LARGE
        sheets_l.append(Image.new("RGB", (LARGE_PER_SIDE * LARGE, h), (128, 128, 128)))
    mean_rgb = np.zeros((n, 3), dtype=np.float32)
    sat = np.zeros(n, dtype=np.float32)
    blank = Image.new("RGB", (LARGE, LARGE), (205, 199, 187))
    ImageDraw.Draw(blank).line([(5, LARGE - 6), (LARGE - 6, 5)], fill=(160, 152, 140), width=2)
    for i in range(n):
        if rows_l[i][3] & 8:
            # no photograph of the object (black "no picture" frames, file slips): a plain marked tile
            t32 = blank
        else:
            img = load_thumb(idx_bytes, shards, i)
            if img is None:
                continue
            t32 = square(img, LARGE)
        t16 = t32.resize((SMALL, SMALL), Image.LANCZOS)
        sheet_s.paste(t16, ((i % SMALL_COLS) * SMALL, (i // SMALL_COLS) * SMALL))
        k, j = divmod(i, per_sheet)
        sheets_l[k].paste(t32, ((j % LARGE_PER_SIDE) * LARGE, (j // LARGE_PER_SIDE) * LARGE))
        a = np.asarray(t32, dtype=np.float32) / 255.0
        mean_rgb[i] = a.reshape(-1, 3).mean(0)
        mx, mn = a.max(2), a.min(2)
        sat[i] = float(np.mean((mx - mn)))
        if i % 5000 == 0:
            print(f"  sheets {i:,}/{n:,}")
    sheet_s.save(DATA / "atlas16.webp", quality=74, method=6)
    for k, s in enumerate(sheets_l):
        s.save(DATA / f"atlas32_{k}.webp", quality=72, method=6)
    sizes = [(DATA / "atlas16.webp").stat().st_size] + [
        (DATA / f"atlas32_{k}.webp").stat().st_size for k in range(n_large)
    ]
    print(f"sheets written: 16px {sizes[0] / 1e6:.2f} MB, 32px {sum(sizes[1:]) / 1e6:.2f} MB ({time.time() - t0:.0f}s)")

    # ---------- similarity layout ----------
    umap_cache = CACHE / "atlas_umap.npy"
    if args.skip_umap and umap_cache.exists():
        xy = np.load(umap_cache)
    else:
        import umap  # noqa: PLC0415

        scales = np.fromfile(DATA / "scales.f32", dtype="<f4")
        embs = []
        for sh in manifest["emb_shards"]:
            q = np.fromfile(DATA / sh["file"], dtype=np.int8).reshape(sh["rows"], manifest["dim"])
            embs.append(q.astype(np.float32))
        x = (np.concatenate(embs) / 127.0 * scales[:, None]).astype(np.float64)
        x /= np.linalg.norm(x, axis=1, keepdims=True) + 1e-8
        # PCA to 64 dims first; UMAP is much faster and the layout is the same in practice
        x -= x.mean(0)
        _, _, vt = np.linalg.svd(x[np.random.default_rng(0).choice(n, 8000, replace=False)], full_matrices=False)
        x = x @ vt[:64].T
        assert np.isfinite(x).all(), "non-finite values after PCA"
        print(f"UMAP on {x.shape} ...")
        xy = umap.UMAP(n_neighbors=30, min_dist=0.05, metric="cosine", random_state=1941).fit_transform(x)
        np.save(umap_cache, xy)
        print(f"UMAP done ({time.time() - t0:.0f}s)")
    sim_rows = (n + SIM_COLS - 1) // SIM_COLS
    sim_cell = grid_assign(np.asarray(xy, dtype=np.float64), SIM_COLS, sim_rows)
    assert len(set(sim_cell.tolist())) == n

    # ---------- other sort keys ----------
    cats = meta["cats"]

    def archive_key(i: int):
        it = items[i]
        src = it[0]
        if src == 0:
            rec = records[i] or {}
            year = (rec.get("sale") or {}).get("year") or cats[it[1]][3] or 9999
            return (0, year, cats[it[1]][0], str(it[2]), i)
        return (src, 0, "", "", i)

    archive_rank = np.empty(n, dtype=np.int64)
    archive_rank[sorted(range(n), key=archive_key)] = np.arange(n)

    artists = [artist_of(r or {}) for r in records]
    akeys = [surname_key(a) if a else "￿" for a in artists]
    artist_rank = np.empty(n, dtype=np.int64)
    artist_rank[sorted(range(n), key=lambda i: (akeys[i], fold(artists[i]), i))] = np.arange(n)

    def tone_key(i: int):
        r, g, b = (float(v) for v in mean_rgb[i])
        h, l, s = colorsys.rgb_to_hls(r, g, b)
        if sat[i] < 0.06:  # black-and-white or sepia photographs: dark to light
            return (0, 0.0, l)
        return (1, round(h * 24) / 24, l)

    colour_rank = np.empty(n, dtype=np.int64)
    colour_rank[sorted(range(n), key=tone_key)] = np.arange(n)

    subjects = SUBJECT_ORDER
    keys = bytearray()
    titles = []
    for i in range(n):
        row = rows_l[i]
        rec = records[i] or {}
        tidx = 255 if row[3] & 8 else row[5]
        subj = (rec.get("ai") or {}).get("subject") or "other"
        sidx = subjects.index(subj) if subj in subjects else subjects.index("other")
        r8, g8, b8 = (int(round(v * 255)) for v in mean_rgb[i])
        year = 0
        if items[i][0] == 0:
            y = (rec.get("sale") or {}).get("year") or cats[items[i][1]][3]
            year = (int(y) - 1900) if y else 0
        ini = akeys[i][:1].upper() if akeys[i] != "\uffff" else ""
        ini = ord(ini) if ini and "A" <= ini <= "Z" else 0
        keys += struct.pack(
            KEY_FMT, int(sim_cell[i]), int(archive_rank[i]), int(artist_rank[i]), int(colour_rank[i]),
            row[2], tidx, sidx, items[i][0], year, ini, r8, g8, b8, 1 if row[3] & 16 else 0,
        )
        titles.append([row[0], artists[i]])
    (DATA / "atlas_keys.bin").write_bytes(bytes(keys))
    (DATA / "atlas_titles.json").write_text(json.dumps(titles, ensure_ascii=False, separators=(",", ":")))

    out = {
        "count": n,
        "small": {"file": "atlas16.webp", "tile": SMALL, "cols": SMALL_COLS},
        "large": {"files": [f"atlas32_{k}.webp" for k in range(n_large)], "tile": LARGE,
                  "cols": LARGE_PER_SIDE, "per_sheet": per_sheet},
        "sim": {"cols": SIM_COLS, "rows": sim_rows},
        "key_size": KEY_SIZE,
        "status_codes": labels["status_codes"],
        "types": types,
        "subjects": subjects,
        "sources": ["German auction catalogues", "Linz (Sonderauftrag Linz)", "Göring collection",
                    "ERR Jeu de Paume", "Wikimedia Commons: paintings lost in the war"],
    }
    (DATA / "atlas.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"done in {time.time() - t0:.0f}s; titles {(DATA / 'atlas_titles.json').stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    sys.exit(main())
