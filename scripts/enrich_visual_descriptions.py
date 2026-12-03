#!/usr/bin/env python3
"""Resumable parallel visual cataloguing of all 36,877 archival photographs using
OpenAI gpt-6-luna (reasoning_effort="none") on 512x512 2x2 numbered contact sheets.

Reads thumbnails directly from public/data/thumbs_XX.bin + thumb_idx.bin (no temp images
on disk) and appends completed sheets to scripts/cache/visual_descriptions.jsonl.
"""

from __future__ import annotations

import base64
import concurrent.futures
import io
import json
import os
import random
import struct
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

APP_DIR = Path("/Users/benbreen/Code/provenance-visual-index")
DATA_DIR = APP_DIR / "public" / "data"
CACHE_DIR = APP_DIR / "scripts" / "cache"
OUT_JSONL = CACHE_DIR / "visual_descriptions.jsonl"

ENV_PATHS = [
    APP_DIR / ".env",
    Path("/Users/benbreen/Code/BookPrizeIndex/.env.local"),
]

MODEL = "gpt-6-luna"
MAX_WORKERS = 36
MAX_RETRIES = 6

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

SYSTEM_PROMPT = """You are a museum cataloguer describing archival photographs from 1933-1945 European auction catalogues, museum albums, and wartime loss inventories.

Each image is a 2x2 contact sheet with up to 4 numbered quadrants marked with dark corner badges:
1 = top-left, 2 = top-right, 3 = bottom-left, 4 = bottom-right.

Rules for EVERY numbered slot present:
1. Describe ONLY what is visibly depicted. Never invent an artist name, provenance, or exact decade.
2. If a slot shows a "Kein Bild" box, blank/text-only card, or narrow paper file divider slip instead of an artwork/object, set object_type="no_artwork_placeholder", style_hint="", short_title="No artwork image", and briefly state what the placeholder shows.
3. For style_hint, pick the single best broad visual style from the allowed list ONLY when clear visual cues support it (e.g. Biedermeier, Rococo, Baroque, Renaissance, Neoclassical / Louis XVI, 19th-Century, Modern / Early 20th c., East Asian); otherwise return "" (empty string). Never guess wildly.
4. Write short_title (3-6 plain English words, title case) and description (1 clear, concrete English sentence, max ~22 words, stating what is pictured—composition, figures, objects, or decorative form—without meta-commentary about black-and-white thumbnails or uncertainty).
5. Provide 3-5 concise lowercase English search keywords in tags."""


def build_schema(num_slots: int) -> dict:
    return {
        "name": "sheet_catalog",
        "strict": True,
        "schema": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "slot": {"type": "integer", "enum": list(range(1, num_slots + 1))},
                            "object_type": {"type": "string", "enum": OBJECT_TYPES},
                            "subject": {"type": "string", "enum": SUBJECTS},
                            "style_hint": {"type": "string", "enum": STYLE_HINTS},
                            "short_title": {"type": "string"},
                            "description": {"type": "string"},
                            "tags": {"type": "array", "items": {"type": "string"}},
                        },
                        "required": [
                            "slot",
                            "object_type",
                            "subject",
                            "style_hint",
                            "short_title",
                            "description",
                            "tags",
                        ],
                        "additionalProperties": False,
                    },
                }
            },
            "required": ["items"],
            "additionalProperties": False,
        },
    }


def get_api_key() -> str:
    if os.environ.get("OPENAI_API_KEY"):
        return os.environ["OPENAI_API_KEY"].strip()
    for p in ENV_PATHS:
        if p.exists():
            for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.strip().startswith("OPENAI_API_KEY="):
                    val = line.split("=", 1)[1].strip().strip('"').strip("'")
                    if val:
                        return val
    raise RuntimeError("OPENAI_API_KEY not found")


try:
    BADGE_FONT = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 16)
except Exception:
    BADGE_FONT = ImageFont.load_default()


def render_2x2_jpeg_b64(thumbs: list[bytes], sheet_size: int = 512) -> str:
    gutter = 10
    outer = 8
    cell = (sheet_size - 2 * outer - gutter) // 2
    canvas = Image.new("RGB", (sheet_size, sheet_size), (242, 240, 234))
    draw = ImageDraw.Draw(canvas)
    positions = [
        (outer, outer),
        (outer + cell + gutter, outer),
        (outer, outer + cell + gutter),
        (outer + cell + gutter, outer + cell + gutter),
    ]

    for slot, (raw, (x0, y0)) in enumerate(zip(thumbs, positions), start=1):
        draw.rectangle([x0, y0, x0 + cell - 1, y0 + cell - 1], fill=(252, 250, 246), outline=(210, 204, 192))
        if raw:
            with Image.open(io.BytesIO(raw)) as im:
                rgb = im.convert("RGB")
                pad = 6
                max_w = cell - 2 * pad
                max_h = cell - 2 * pad
                w, h = rgb.size
                scale = min(max_w / max(1, w), max_h / max(1, h))
                nw = max(1, int(round(w * scale)))
                nh = max(1, int(round(h * scale)))
                resized = rgb.resize((nw, nh), Image.Resampling.LANCZOS)
                canvas.paste(resized, (x0 + (cell - nw) // 2, y0 + (cell - nh) // 2))
        bx0, by0 = x0 + 3, y0 + 3
        draw.rectangle([bx0, by0, bx0 + 22, by0 + 22], fill=(20, 20, 18))
        draw.text((bx0 + 6, by0 + 3), str(slot), fill=(255, 255, 255), font=BADGE_FONT)

    buf = io.BytesIO()
    canvas.save(buf, format="JPEG", quality=85, optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    api_key = get_api_key()
    manifest = json.loads((DATA_DIR / "manifest.json").read_text(encoding="utf-8"))
    total_n = int(manifest["count"])
    idx_bytes = (DATA_DIR / "thumb_idx.bin").read_bytes()
    shard_blobs = [(DATA_DIR / f"thumbs_{s:02d}.bin").read_bytes() for s in range(manifest["thumb_shards"])]

    # Resume support: load already-completed item indices
    done_indices: set[int] = set()
    if OUT_JSONL.exists():
        with OUT_JSONL.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                    done_indices.add(int(rec["idx"]))
                except Exception:
                    pass

    remaining = [i for i in range(total_n) if i not in done_indices]
    sheets = [remaining[i : i + 4] for i in range(0, len(remaining), 4)]
    print(
        f"Visual cataloguing with {MODEL}: total={total_n:,} | already_done={len(done_indices):,} | "
        f"remaining={len(remaining):,} ({len(sheets):,} sheets) | workers={MAX_WORKERS}",
        flush=True,
    )
    if not sheets:
        print("All items already catalogued!", flush=True)
        return

    schema_4 = build_schema(4)
    write_lock = threading.Lock()
    stats_lock = threading.Lock()
    stats = {"sheets_done": 0, "items_done": 0, "failed_sheets": 0, "in_tok": 0, "cached_tok": 0, "out_tok": 0}
    t_start = time.time()

    def get_thumb_bytes(idx: int) -> bytes:
        shard, blen, off = struct.unpack_from("<HHI", idx_bytes, idx * 8)
        if blen == 0:
            return b""
        return shard_blobs[shard][off : off + blen]

    def process_sheet(sheet_num: int, idxs: list[int]) -> None:
        num_slots = len(idxs)
        thumbs = [get_thumb_bytes(i) for i in idxs]
        b64 = render_2x2_jpeg_b64(thumbs)
        slot_list = ", ".join(str(k) for k in range(1, num_slots + 1))
        schema = schema_4 if num_slots == 4 else build_schema(num_slots)

        payload = {
            "model": MODEL,
            "reasoning_effort": "none",
            "response_format": {"type": "json_schema", "json_schema": schema},
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": f"Catalogue slots {slot_list} from this 2x2 archival contact sheet."},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/jpeg;base64,{b64}", "detail": "high"},
                        },
                    ],
                },
            ],
        }
        body = json.dumps(payload).encode("utf-8")

        last_err = None
        for attempt in range(MAX_RETRIES):
            req = urllib.request.Request(
                "https://api.openai.com/v1/chat/completions",
                data=body,
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=75) as resp:
                    res = json.loads(resp.read().decode("utf-8"))
                parsed = json.loads(res["choices"][0]["message"]["content"])
                by_slot = {int(it["slot"]): it for it in parsed.get("items", [])}
                if len(by_slot) != num_slots:
                    raise ValueError(f"Expected {num_slots} slots, got {len(by_slot)}")

                usage = res.get("usage", {})
                in_t = int(usage.get("prompt_tokens", 0))
                cached_t = int(usage.get("prompt_tokens_details", {}).get("cached_tokens", 0))
                out_t = int(usage.get("completion_tokens", 0))

                lines = []
                for slot, idx in enumerate(idxs, start=1):
                    it = by_slot[slot]
                    rec = {
                        "idx": idx,
                        "t": it["object_type"],
                        "s": it["subject"],
                        "st": it["style_hint"],
                        "ti": it["short_title"].strip(),
                        "d": it["description"].strip(),
                        "tg": [str(x).strip().lower() for x in it["tags"][:6] if str(x).strip()],
                    }
                    lines.append(json.dumps(rec, ensure_ascii=False, separators=(",", ":")))

                with write_lock:
                    with OUT_JSONL.open("a", encoding="utf-8") as f:
                        f.write("\n".join(lines) + "\n")

                with stats_lock:
                    stats["sheets_done"] += 1
                    stats["items_done"] += num_slots
                    stats["in_tok"] += in_t
                    stats["cached_tok"] += cached_t
                    stats["out_tok"] += out_t
                    sd = stats["sheets_done"]
                    if sd % 250 == 0 or sd == len(sheets):
                        dt = time.time() - t_start
                        rate = sd / max(0.1, dt)
                        eta_m = (len(sheets) - sd) / max(0.01, rate) / 60.0
                        uncached_in = max(0, stats["in_tok"] - stats["cached_tok"])
                        cost_est = (uncached_in / 1e6) * 0.10 + (stats["cached_tok"] / 1e6) * 0.01 + (stats["out_tok"] / 1e6) * 0.50
                        print(
                            f"  [{sd:,}/{len(sheets):,} sheets | {stats['items_done']:,}/{len(remaining):,} items] "
                            f"{rate:.1f} sheets/s | ETA {eta_m:.1f}m | cost ~${cost_est:.3f} "
                            f"(in={stats['in_tok']/1e6:.2f}M, cached={stats['cached_tok']/1e6:.2f}M, out={stats['out_tok']/1e6:.2f}M)",
                            flush=True,
                        )
                return
            except urllib.error.HTTPError as e:
                err_txt = e.read().decode("utf-8", errors="ignore")[:240]
                last_err = f"HTTP {e.code}: {err_txt}"
                if e.code in (429, 500, 502, 503, 504):
                    sleep_s = min(30.0, (1.8 ** attempt) + random.uniform(0.2, 1.2))
                    time.sleep(sleep_s)
                    continue
                raise RuntimeError(f"Sheet {sheet_num} fatal {last_err}") from e
            except Exception as e:
                last_err = str(e)
                time.sleep(min(20.0, (1.6 ** attempt) + random.uniform(0.2, 0.9)))

        with stats_lock:
            stats["failed_sheets"] += 1
            print(f"  WARN: Sheet {sheet_num} (idxs={idxs}) failed after {MAX_RETRIES} attempts: {last_err}", flush=True)

    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
        futs = [ex.submit(process_sheet, s_i, idxs) for s_i, idxs in enumerate(sheets)]
        for fut in concurrent.futures.as_completed(futs):
            fut.result()

    dt = time.time() - t_start
    uncached_in = max(0, stats["in_tok"] - stats["cached_tok"])
    cost_est = (uncached_in / 1e6) * 0.10 + (stats["cached_tok"] / 1e6) * 0.01 + (stats["out_tok"] / 1e6) * 0.50
    print(
        f"\nFINISHED in {dt/60:.2f}m | sheets={stats['sheets_done']:,} | failed={stats['failed_sheets']} | "
        f"items={stats['items_done']:,} | total est cost=${cost_est:.3f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
