#!/usr/bin/env python3
"""Replace file-slip thumbnails on ERR records with the Bundesarchiv photograph of the object.

About 275 ERR records came into the index with a photograph of an orange file slip or a
blank photo back instead of the artwork. The ERR card for most of them links several
Bundesarchiv (B 323) scans: file slips, photo backs and, often, the photograph itself.

Phases (run in order):
  fetch   download the Bundesarchiv images linked from those cards, one at a time
          -> scripts/cache/err_img/<card>/<n>.jpg
  pick    choose the scan most likely to be a photograph (grey, high contrast, with
          dark areas) and write a contact sheet for checking
          -> scripts/cache/err_img_picks.json, scripts/cache/err_img_picks.jpg
  apply   (pilot venv: needs torch + DINOv2) embed the chosen photographs the same way the
          pilot embedded ERR targets, write them into emb_0/1.bin and scales.f32, append
          180 px thumbnails to a new thumbs_08.bin, update thumb_idx.bin, meta.json aspect,
          manifest.json, and write scripts/cache/replaced_images.jsonl for build_records.py

Run build_records.py afterwards.
"""

from __future__ import annotations

import io
import json
import struct
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageStat

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "public" / "data"
CACHE = APP_DIR / "scripts" / "cache"
IMG_DIR = CACHE / "err_img"
PICKS = CACHE / "err_img_picks.json"
REPLACED = CACHE / "replaced_images.jsonl"
PILOT = Path("/Users/benbreen/Code/Historical Mysteries/lost-art-photographs-pilot-2026-11-30")
UA = "WartimeArtIndex/1.0 (academic provenance research; non-commercial)"


def placeholder_cards() -> dict[str, int]:
    """card_id -> index position, for ERR records whose image is a placeholder."""
    out = {}
    for shard in sorted((DATA_DIR / "records").glob("r*.json")):
        for r in json.loads(shard.read_text(encoding="utf-8")):
            if r["src"] == 3 and (r.get("placeholder") or r.get("ai", {}).get("kind") == "no_artwork_placeholder"):
                if "CardId=" in (r.get("url") or ""):
                    out[r["url"].split("CardId=")[-1]] = r["idx"]
    return out


def phase_fetch() -> None:
    want = placeholder_cards()
    cards = {str(d["card_id"]): d for d in map(json.loads, (CACHE / "err_cards.jsonl").read_text().splitlines())}
    n_get = 0
    for cid in sorted(want):
        card = cards.get(cid)
        if not card:
            continue
        d = IMG_DIR / cid
        d.mkdir(parents=True, exist_ok=True)
        for n, im in enumerate(i for i in card["images"] if i["source"] == "Bundesarchiv"):
            out = d / f"{n}.jpg"
            if out.exists():
                continue
            try:
                req = urllib.request.Request(im["url"], headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=60) as resp:
                    out.write_bytes(resp.read())
                (d / f"{n}.url").write_text(im["url"])
                n_get += 1
            except Exception as e:  # keep going; a rerun retries
                print("  FAIL", cid, im["url"], e, flush=True)
            time.sleep(0.7)
        if n_get and n_get % 100 == 0:
            print(f"  {n_get} images", flush=True)
    print(f"fetched {n_get} images for {len(want)} placeholder cards ({sum(c in cards for c in want)} scraped)")


def _run(mask_1d: np.ndarray) -> tuple[int, int]:
    """Longest run of True values."""
    best, cur, start = (0, 0), 0, 0
    for i, v in enumerate(list(mask_1d) + [False]):
        if v:
            if cur == 0:
                start = i
            cur += 1
        else:
            if cur > best[1] - best[0]:
                best = (start, start + cur)
            cur = 0
    return best


def photo_box(im: Image.Image) -> tuple[int, int, int, int] | None:
    """Bounding box of the grey photographic print on a cream mount or orange slip, in im's pixels.

    Takes the largest connected low-saturation region. A photograph that fills the scan, or a
    white photo back, gives a box close to the whole image; photo_score() tells those apart."""
    from scipy import ndimage
    small = im.convert("RGB")
    small.thumbnail((400, 400))
    sx, sy = im.width / small.width, im.height / small.height
    arr = np.asarray(small, dtype=np.float32)
    sat = np.asarray(small.convert("HSV"), dtype=np.float32)[..., 1]
    # Background colours: the scan border and a band 10% inside it (scanner bed, then mount).
    h, w = sat.shape
    b = max(3, int(0.04 * min(h, w)))
    i0 = int(0.10 * min(h, w))

    def ring(a, o, t):
        return np.concatenate([a[o:o + t, o:w - o].reshape(-1, a.shape[-1] if a.ndim == 3 else 1),
                               a[h - o - t:h - o, o:w - o].reshape(-1, a.shape[-1] if a.ndim == 3 else 1),
                               a[o:h - o, o:o + t].reshape(-1, a.shape[-1] if a.ndim == 3 else 1),
                               a[o:h - o, w - o - t:w - o].reshape(-1, a.shape[-1] if a.ndim == 3 else 1)])

    bgs = [np.median(ring(arr, 0, b), axis=0), np.median(ring(arr, i0, b), axis=0)]
    bg_sat = [float(np.median(ring(sat, 0, b))), float(np.median(ring(sat, i0, b)))]
    if any(30 < bs < 140 for bs in bg_sat):  # a cream or yellowed mount
        far = np.ones(sat.shape, bool)
        for c, bs in zip(bgs, bg_sat):
            if c.mean() > 170:  # only light backgrounds; the print itself is darker
                far &= np.linalg.norm(arr - c, axis=2) > 40
        grey = ndimage.binary_opening(far, iterations=2)
        grey = ndimage.binary_fill_holes(ndimage.binary_closing(grey, iterations=2))
    else:
        grey = ndimage.binary_opening(sat < 40, iterations=2)
    lab, n = ndimage.label(grey)
    if n == 0:
        return None
    sizes = ndimage.sum(grey, lab, range(1, n + 1))
    k = int(np.argmax(sizes)) + 1
    if sizes[k - 1] < 0.04 * grey.size:
        return None
    sl = ndimage.find_objects(lab)[k - 1]
    r0, r1, c0, c1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
    if (c1 - c0) < 0.15 * small.width or (r1 - r0) < 0.15 * small.height:
        return None
    pad = 3
    return (int((c0 + pad) * sx), int((r0 + pad) * sy), int((c1 - pad) * sx), int((r1 - pad) * sy))


def photo_crop(path: Path | str) -> Image.Image | None:
    with Image.open(path) as im:
        im = im.convert("RGB")
    box = photo_box(im)
    return im.crop(box) if box else None


def photo_score(path: Path) -> float:
    """High for a grey photographic print; 0 for orange slips, photo backs and blank pages."""
    crop = photo_crop(path)
    if crop is None:
        return 0.0
    crop.thumbnail((256, 256))
    g = np.asarray(crop.convert("L"), dtype=np.float32)
    h, w = g.shape
    g = g[int(h * .05): int(h * .95), int(w * .05): int(w * .95)]
    std = float(g.std())
    dark = float((g < 100).mean())
    if std < 25 or dark < 0.05:  # photo backs: mostly white with a typed label
        return 0.0
    return std / 64 + dark * 2


def phase_pick() -> None:
    want = placeholder_cards()
    picks = {}
    for cid, idx in sorted(want.items(), key=lambda t: t[1]):
        d = IMG_DIR / cid
        if not d.exists():
            continue
        scored = sorted(((photo_score(p), p) for p in d.glob("*.jpg")), reverse=True)
        if scored and scored[0][0] >= 0.8:
            s, p = scored[0]
            picks[cid] = {"idx": idx, "path": str(p), "url": (p.with_suffix(".url")).read_text(), "score": round(s, 2)}
    PICKS.write_text(json.dumps(picks, indent=1))
    # contact sheet, 10 per row, labelled by index position
    from PIL import ImageDraw
    tiles = []
    for cid, v in picks.items():
        im = photo_crop(v["path"]) or Image.open(v["path"]).convert("RGB")
        im.thumbnail((150, 150))
        t = Image.new("RGB", (150, 165), "white")
        t.paste(im, ((150 - im.width) // 2, 0))
        ImageDraw.Draw(t).text((2, 152), f"{v['idx']} {v['score']}", fill="black")
        tiles.append(t)
    cols = 12
    rows = (len(tiles) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * 152, max(1, rows) * 167), "white")
    for i, t in enumerate(tiles):
        sheet.paste(t, ((i % cols) * 152, (i // cols) * 167))
    sheet.save(CACHE / "err_img_picks.jpg", quality=80)
    print(f"picked a photograph for {len(picks)} of {len(want)} placeholder records -> {PICKS}")


def phase_apply(argv: list[str]) -> None:
    import cv2
    sys.path.insert(0, str(PILOT / "scripts"))
    from pipeline_v2 import EmbedderV2  # noqa: E402

    picks = json.loads(PICKS.read_text())
    reject = set()
    if "--reject" in argv:
        reject = {int(x) for x in argv[argv.index("--reject") + 1].split(",")}
    picks = {k: v for k, v in picks.items() if v["idx"] not in reject}
    items = sorted(picks.values(), key=lambda v: v["idx"])
    # Use the print cropped from its mount for the embedding, thumbnail and later AI pass
    crop_dir = CACHE / "err_img_crops"
    crop_dir.mkdir(exist_ok=True)
    for v in items:
        crop = photo_crop(v["path"]) or Image.open(v["path"]).convert("RGB")
        out = crop_dir / f"{v['idx']}.jpg"
        crop.save(out, quality=92)
        v["path"] = str(out)
    manifest = json.loads((DATA_DIR / "manifest.json").read_text())
    N = manifest["count"]
    split = manifest["emb_shards"][0]["rows"]

    # --- embeddings, as the pilot did for ERR targets (dual view, then the mean-patch half) ---
    emb = EmbedderV2()
    bgr = [cv2.imread(v["path"]) for v in items]
    vec = emb.embed_targets_dual(bgr)
    pat = vec[:, 768:] if vec.shape[1] == 1536 else vec
    pat = pat / (np.linalg.norm(pat, axis=1, keepdims=True) + 1e-8)
    scales = np.fromfile(DATA_DIR / "scales.f32", dtype=np.float32)
    e0 = np.fromfile(DATA_DIR / "emb_0.bin", dtype=np.int8).reshape(-1, 768)
    e1 = np.fromfile(DATA_DIR / "emb_1.bin", dtype=np.int8).reshape(-1, 768)
    q = np.concatenate([e0, e1])
    assert q.shape[0] == N
    for v, row in zip(items, pat):
        s = float(np.max(np.abs(row)) + 1e-8)
        q[v["idx"]] = np.clip(np.round(row / s * 127), -127, 127).astype(np.int8)
        scales[v["idx"]] = s
    q[:split].tofile(DATA_DIR / "emb_0.bin")
    q[split:].tofile(DATA_DIR / "emb_1.bin")
    scales.tofile(DATA_DIR / "scales.f32")

    # --- thumbnails: one new shard, so the existing shards stay byte-identical ---
    tidx = bytearray((DATA_DIR / "thumb_idx.bin").read_bytes())
    shard_no = manifest["thumb_shards"]
    if "replaced_shard" in manifest:
        shard_no = manifest["replaced_shard"]
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    blob = bytearray()
    for v in items:
        with Image.open(v["path"]) as im:
            rgb = im.convert("RGB")
        w, h = rgb.size
        rgb.thumbnail((180, 180), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        rgb.save(buf, format="WEBP", quality=72, method=4)
        data = buf.getvalue()
        struct.pack_into("<HHI", tidx, v["idx"] * 8, shard_no, len(data), len(blob))
        blob += data
        meta["items"][v["idx"]][-1] = max(20, min(500, int(round(w / max(1, h) * 100))))
    (DATA_DIR / f"thumbs_{shard_no:02d}.bin").write_bytes(bytes(blob))
    (DATA_DIR / "thumb_idx.bin").write_bytes(bytes(tidx))
    (DATA_DIR / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    manifest["thumb_shards"] = shard_no + 1
    manifest["replaced_shard"] = shard_no
    (DATA_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2))

    with REPLACED.open("w", encoding="utf-8") as f:
        for v in items:
            f.write(json.dumps({"idx": v["idx"], "source": "Bundesarchiv (B 323)", "url": v["url"],
                                "local_path": v["path"]}) + "\n")
    print(f"replaced {len(items)} images; thumbnails in thumbs_{shard_no:02d}.bin ({len(blob) / 1e6:.1f} MB)")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
    elif sys.argv[1] == "fetch":
        phase_fetch()
    elif sys.argv[1] == "pick":
        phase_pick()
    elif sys.argv[1] == "apply":
        phase_apply(sys.argv[2:])
