#!/usr/bin/env python3
"""Offline builder for Provenance Visual Index (public/data/).

Reads the pre-computed DINOv2-base embeddings and manifests from the pilot workspace,
quantizes the 768-dim mean-patch vectors to int8 across two <15 MB shards, packs 180px
WebP thumbnails into 8 Range-requestable binary shards (<18 MB each), and writes a
compact columnar meta.json + 4 sample museum paintings for instant browser testing.
"""

from __future__ import annotations

import concurrent.futures
import io
import json
import os
import re
import shutil
import struct
import time
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

PILOT_DIR = Path("/Users/benbreen/Code/Historical Mysteries/lost-art-photographs-pilot-2026-11-30")
MEDIA_DIR = Path("/Users/benbreen/Code/OpenProblems/assets/media/leads/forced-sales")
APP_DIR = Path("/Users/benbreen/Code/provenance-visual-index")
DATA_DIR = APP_DIR / "public" / "data"
SAMPLES_DIR = APP_DIR / "public" / "samples"

THUMB_MAX_SIDE = 180
THUMB_QUALITY = 64
NUM_THUMB_SHARDS = 8


def clean_str(s: Any, max_len: int = 160) -> str:
    if not s:
        return ""
    txt = re.sub(r"\s+", " ", str(s)).strip()
    if len(txt) > max_len:
        return txt[: max_len - 1].rstrip() + "…"
    return txt


def clean_house(raw: str) -> str:
    if not raw:
        return ""
    # Trim trailing metadata roles like "[Hrsg.]", "<Berlin>", etc.
    h = raw.split(";")[0]
    h = re.sub(r"\s*\[[^\]]*\]", "", h)
    h = h.replace("<", "(").replace(">", ")")
    return clean_str(h, 90)


def encode_thumb_worker(args: tuple[int, str | None]) -> tuple[int, bytes, int]:
    """Encode a single image to 180px WebP bytes and return (idx, bytes, aspect_x100)."""
    idx, path_str = args
    if not path_str or not os.path.exists(path_str):
        return idx, b"", 100
    try:
        with Image.open(path_str) as im:
            rgb = im.convert("RGB")
            w, h = rgb.size
            aspect = int(round((w / max(1, h)) * 100))
            aspect = max(20, min(500, aspect))
            scale = THUMB_MAX_SIDE / float(max(w, h))
            if scale < 1.0:
                nw = max(16, int(round(w * scale)))
                nh = max(16, int(round(h * scale)))
                rgb = rgb.resize((nw, nh), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            rgb.save(buf, format="WEBP", quality=THUMB_QUALITY, method=4)
            return idx, buf.getvalue(), aspect
    except Exception:
        return idx, b"", 100


def load_jsonl_map(path: Path, key: str) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    if not path.exists():
        return out
    with path.open("r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
                k = d.get(key)
                if k:
                    out[k] = d
            except Exception:
                pass
    return out


def extract_page_num(page_url: str) -> str:
    if not page_url:
        return ""
    m = re.search(r"/([^/]+)$", page_url.strip())
    return m.group(1) if m else ""


def shorten_dhm_prov(prov: str) -> str:
    if not prov:
        return ""
    parts = [p.strip() for p in prov.split(";") if p.strip()]
    kept = []
    for p in parts:
        if p.startswith(("Vorbesitzer:", "Vorbesitz:", "Verbleib:", "Verbleib nach 1945:", "Einlieferung:")):
            kept.append(p)
    return clean_str(" · ".join(kept[:3]), 180)


def main() -> None:
    t0 = time.time()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SAMPLES_DIR.mkdir(parents=True, exist_ok=True)

    print("[1/5] Loading existing embeddings and manifests...", flush=True)
    gs_emb = np.load(PILOT_DIR / "results_v5/v5_gs_lots_emb.npy")
    gs_ids: list[str] = json.load(open(PILOT_DIR / "results_v5/v5_gs_lots_ids.json"))
    dhm_emb = np.load(PILOT_DIR / "results_v8/v8_dhm_emb.npy")
    dhm_ids: list[str] = json.load(open(PILOT_DIR / "results_v8/v8_dhm_ids.json"))
    lost_emb = np.load(PILOT_DIR / "results_v5/v5_lost_emb.npy")
    lost_ids: list[str] = json.load(open(PILOT_DIR / "results_v5/v5_lost_ids.json"))

    assert len(gs_ids) == gs_emb.shape[0]
    assert len(dhm_ids) == dhm_emb.shape[0]
    assert len(lost_ids) == lost_emb.shape[0]

    # Metadata maps
    gs_meta = load_jsonl_map(PILOT_DIR / "results_v4/german_sales_lots.jsonl", "crop_id")
    gs_meta.update(load_jsonl_map(PILOT_DIR / "results_v5/german_sales_lots_v5.jsonl", "crop_id"))

    dhm_meta = load_jsonl_map(PILOT_DIR / "data_v8/dhm/manifest_v8_dhm.jsonl", "id")

    lost_meta: dict[str, dict[str, Any]] = {}
    for rel in [
        "data/targets/manifest.jsonl",
        "data/targets/manifest_v2.jsonl",
        "data_v3/err_paintings/manifest.jsonl",
        "data_v4/err_unrecovered_manifest.jsonl",
        "data_v5/err_v5_manifest.jsonl",
    ]:
        lost_meta.update(load_jsonl_map(PILOT_DIR / rel, "id"))

    print(
        f"    German Sales: {len(gs_ids):,} | DHM Linz+Göring: {len(dhm_ids):,} | ERR/Lost: {len(lost_ids):,}",
        flush=True,
    )

    # [2/5] Build unified metadata & image path list
    print("[2/5] Building compact metadata index...", flush=True)
    cat_slug_to_idx: dict[str, int] = {}
    cats: list[list[Any]] = []
    items: list[list[Any]] = []
    img_paths: list[str | None] = []

    counts = {"gs": 0, "linz": 0, "goering": 0, "err": 0, "other_lost": 0}

    # Source codes:
    # 0 = German Sales 1933-1945 (Heidelberg)
    # 1 = DHM Sonderauftrag Linz
    # 2 = DHM Kunstsammlung Hermann Göring
    # 3 = ERR Jeu de Paume
    # 4 = Wartime Loss Archives (Entartete Kunst / Flakturm)
    for cid in gs_ids:
        m = gs_meta.get(cid, {})
        slug = m.get("catalogue_slug") or cid.split("_p")[0]
        if slug not in cat_slug_to_idx:
            cat_slug_to_idx[slug] = len(cats)
            house = clean_house(m.get("auction_house", ""))
            title = clean_str(m.get("catalogue_title", ""), 140)
            year = int(m.get("year") or 0)
            handex = 1 if m.get("is_handexemplar") else 0
            cats.append([slug, house, title, year, handex])
        cidx = cat_slug_to_idx[slug]
        page_num = extract_page_num(m.get("page_url", ""))
        label = clean_str(m.get("canvas_label", ""), 40)
        # Aspect placeholder (overwritten with actual image aspect during thumbnailing)
        items.append([0, cidx, page_num, label, 100])
        cp = m.get("crop_path")
        if not cp or not os.path.exists(cp):
            # Fallback check crops_v4 / crops_v5
            for sub in ("crops_v4/german_sales_lots", "crops_v5/german_sales_lots"):
                cand = PILOT_DIR / sub / f"{cid}.jpg"
                if cand.exists():
                    cp = str(cand)
                    break
        img_paths.append(cp)
        counts["gs"] += 1

    for did in dhm_ids:
        m = dhm_meta.get(did, {})
        is_goering = (m.get("source") == "dhm_goering_v8") or did.startswith("dhm_goering_")
        src_code = 2 if is_goering else 1
        code = m.get("linz_id") if src_code == 1 else m.get("accession_number", did.replace("dhm_goering_", ""))
        if not code:
            code = did.split("_")[-1]
        linz_or_acc = clean_str(m.get("accession_number") or code, 40)
        title = clean_str(m.get("title", ""), 140)
        prov = shorten_dhm_prov(m.get("provenance", ""))
        dims = clean_str(m.get("dimensions") or m.get("material_dims", ""), 45)
        items.append([src_code, code, linz_or_acc, title, prov, dims, 100])
        img_paths.append(m.get("local_path"))
        counts["goering" if is_goering else "linz"] += 1

    for lid in lost_ids:
        m = lost_meta.get(lid, {})
        is_err = (m.get("source") == "err_jeu_de_paume") or lid.startswith("err_")
        src_code = 3 if is_err else 4
        inv = clean_str(m.get("inventory_no") or m.get("id", lid), 60)
        title = clean_str(m.get("title") or m.get("raw_title") or lid, 140)
        if is_err:
            owner = clean_str(m.get("owner", ""), 100)
            rest = m.get("restituted", "")
            note = f"Owner: {owner}" if owner else ""
            if rest:
                note = f"{note} · Restituted: {rest}" if note else f"Restituted: {rest}"
        else:
            note = clean_str(m.get("provenance") or m.get("source", ""), 120)
        url = m.get("page_url") or m.get("url") or ""
        items.append([src_code, inv, title, clean_str(note, 150), url, 100])
        img_paths.append(m.get("local_path"))
        counts["err" if is_err else "other_lost"] += 1

    N = len(items)
    assert N == gs_emb.shape[0] + dhm_emb.shape[0] + lost_emb.shape[0]

    # [3/5] Quantize PAT768 (last 768 dims of 1536-dim DINOv2-base vectors) to int8
    print(f"[3/5] Quantizing {N:,} x 768 mean-patch embeddings to int8...", flush=True)
    pat = np.vstack([gs_emb[:, 768:], dhm_emb[:, 768:], lost_emb[:, 768:]]).astype(np.float32)
    norms = np.linalg.norm(pat, axis=1, keepdims=True) + 1e-8
    pat /= norms
    scales = (np.max(np.abs(pat), axis=1) + 1e-8).astype(np.float32)
    q8 = np.clip(np.round((pat / scales[:, None]) * 127.0), -127, 127).astype(np.int8)

    split_idx = (N + 1) // 2
    emb0_path = DATA_DIR / "emb_0.bin"
    emb1_path = DATA_DIR / "emb_1.bin"
    scales_path = DATA_DIR / "scales.f32"
    q8[:split_idx].tofile(emb0_path)
    q8[split_idx:].tofile(emb1_path)
    scales.tofile(scales_path)
    print(
        f"    emb_0.bin: {emb0_path.stat().st_size/1e6:.2f} MB | "
        f"emb_1.bin: {emb1_path.stat().st_size/1e6:.2f} MB | "
        f"scales.f32: {scales_path.stat().st_size/1e3:.1f} KB",
        flush=True,
    )

    # [4/5] Encode 180px WebP thumbnails in parallel & pack into 8 binary shards
    print(f"[4/5] Encoding {N:,} thumbnails ({THUMB_MAX_SIDE}px WebP q={THUMB_QUALITY}) into {NUM_THUMB_SHARDS} shards...", flush=True)
    workers = max(4, min(12, os.cpu_count() or 8))
    jobs = [(i, img_paths[i]) for i in range(N)]

    shard_size_target = (N + NUM_THUMB_SHARDS - 1) // NUM_THUMB_SHARDS
    thumb_bytes_list: list[bytes] = [b""] * N
    aspects: list[int] = [100] * N
    missing_thumbs = 0

    with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as ex:
        done = 0
        for idx, data, asp in ex.map(encode_thumb_worker, jobs, chunksize=128):
            thumb_bytes_list[idx] = data
            aspects[idx] = asp
            if not data:
                missing_thumbs += 1
            done += 1
            if done % 6000 == 0 or done == N:
                print(f"    encoded {done:,}/{N:,} ({time.time()-t0:.1f}s)", flush=True)

    # Update aspect ratios in items metadata (last element of every item tuple)
    for i in range(N):
        items[i][-1] = aspects[i]

    # Write 8 binary thumbnail shards + compact binary index (shard:u8, pad:u8, len:u16, offset:u32 -> 8 bytes/item)
    # Using struct "<BHBI"? Better: "<BHI" (7 bytes) or aligned "<HHI" (shard u16, length u16, offset u32 = 8 bytes/item -> 295 KB)
    thumb_idx_buf = bytearray(N * 8)
    total_thumb_bytes = 0
    for s in range(NUM_THUMB_SHARDS):
        start = s * shard_size_target
        end = min(N, (s + 1) * shard_size_target)
        shard_path = DATA_DIR / f"thumbs_{s:02d}.bin"
        offset = 0
        with shard_path.open("wb") as sf:
            for i in range(start, end):
                blob = thumb_bytes_list[i]
                blen = len(blob)
                if blen > 65535:
                    # Safety guard (180px WebP is ~2-6 KB, never >65 KB)
                    blob = blob[:65535]
                    blen = 65535
                sf.write(blob)
                struct.pack_into("<HHI", thumb_idx_buf, i * 8, s, blen, offset)
                offset += blen
        total_thumb_bytes += offset
        print(f"    thumbs_{s:02d}.bin: {offset/1e6:.2f} MB ({end-start:,} items)", flush=True)

    thumb_idx_path = DATA_DIR / "thumb_idx.bin"
    thumb_idx_path.write_bytes(thumb_idx_buf)
    print(
        f"    Total thumbs: {total_thumb_bytes/1e6:.2f} MB | missing={missing_thumbs} | "
        f"thumb_idx.bin: {thumb_idx_path.stat().st_size/1e3:.1f} KB",
        flush=True,
    )

    # [5/5] Write meta.json, manifest.json, and copy 4 sample paintings
    print("[5/5] Writing meta.json, manifest.json, and sample images...", flush=True)
    meta_obj = {
        "cats": cats,
        "items": items,
    }
    meta_path = DATA_DIR / "meta.json"
    meta_path.write_text(json.dumps(meta_obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    manifest_obj = {
        "version": 1,
        "built_at": "2026-12-02",
        "model_id": "Xenova/dinov2-base",
        "pooling": "mean_patch",
        "dim": 768,
        "count": N,
        "emb_shards": [
            {"file": "emb_0.bin", "rows": split_idx},
            {"file": "emb_1.bin", "rows": N - split_idx},
        ],
        "scales_file": "scales.f32",
        "thumb_idx_file": "thumb_idx.bin",
        "thumb_shards": NUM_THUMB_SHARDS,
        "counts": counts,
        "catalogue_count": len(cats),
    }
    manifest_path = DATA_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest_obj, indent=2), encoding="utf-8")

    samples = [
        ("mia-73-11-1.webp", "mia-73-11-1.webp"),
        ("harvard-br61-17.webp", "harvard-br61-17.webp"),
        ("mnr-826.webp", "mnr-826.webp"),
        ("cma-2011-47.webp", "cma-2011-47.webp"),
    ]
    for src_name, dst_name in samples:
        src_p = MEDIA_DIR / src_name
        if src_p.exists():
            shutil.copy2(src_p, SAMPLES_DIR / dst_name)

    total_data_mb = sum(p.stat().st_size for p in DATA_DIR.iterdir() if p.is_file()) / 1e6
    print(
        f"DONE in {time.time()-t0:.1f}s! meta.json={meta_path.stat().st_size/1e6:.2f} MB | "
        f"Total public/data/={total_data_mb:.2f} MB across {len(list(DATA_DIR.iterdir()))} files.",
        flush=True,
    )


if __name__ == "__main__":
    main()
