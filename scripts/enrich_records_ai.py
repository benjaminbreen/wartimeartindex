#!/usr/bin/env python3
"""Record-aware AI pass: one request per record, with the archival record and the image.

Replaces the earlier image-only pass (enrich_visual_descriptions.py), which saw four
240-px thumbnails at a time and never saw the record. Here the model gets the record's
own fields as text plus a single larger image, and is asked to:

  - write an English title from the record (no invented names or dates)
  - write a one- or two-sentence description that uses the record and adds only what is visible
  - translate the German or French card description, where there is one (ERR)
  - pick an object type and subject from fixed lists, preferring what the record says
  - list points where the image and the record disagree, or the record contradicts itself

Every answer is checked before it is kept (see validate()). Results go to
scripts/cache/record_ai.jsonl; build_records.py picks them up and the site labels them as AI.

Run:  OPENAI_API_KEY=... python3 scripts/enrich_records_ai.py [--sources err,dhm,gs] [--limit N]
The key is read only from the environment or this project's .env file.
"""

from __future__ import annotations

import base64
import io
import json
import os
import random
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from PIL import Image

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "public" / "data"
CACHE = APP_DIR / "scripts" / "cache"
OUT = CACHE / "record_ai.jsonl"
PILOT = Path("/Users/benbreen/Code/Historical Mysteries/lost-art-photographs-pilot-2026-11-30")

MODEL = os.environ.get("RECORD_AI_MODEL", "gpt-6-luna")
EFFORT = os.environ.get("RECORD_AI_EFFORT", "low")
WORKERS = int(os.environ.get("RECORD_AI_WORKERS", "16"))

OBJECT_TYPES = ["painting", "drawing_print", "sculpture", "furniture", "ceramics_porcelain", "silver_metalwork",
                "textile_tapestry", "coins_medals", "jewelry_miniature", "decorative_other", "no_artwork_placeholder"]
SUBJECTS = ["portrait", "landscape", "still_life", "religious", "genre_interior", "marine", "cityscape",
            "mythology_history", "animal", "decorative_object", "other"]

SYSTEM = """You are a provenance cataloguer working on photographs of artworks recorded in Europe in 1933-1945
(auction catalogues, the Linz and Göring collection databases, and ERR confiscation cards).

You receive the archival record as JSON and one photograph. The record is the authority.

Rules:
1. title_en: an English title built from the record: "Artist or attribution (dates if given) — translated title".
   Use only names, dates and attributions that appear in the record. Translate German/French titles faithfully.
   For auction lots with no record title, use the printed caption if given; otherwise "".
2. description: one or two plain sentences. Say what the object is according to the record (type, subject,
   materials, size) and add visible details only where they agree with the record. No speculation about
   artists, dates, styles or provenance beyond the record. No remarks about photo quality.
3. description_en: if the record has a German or French "description_orig", translate it into English,
   keeping names, inventory codes, measurements and abbreviations (e.g. "AGL/Dr.Bo./Dr.Egg.") as written.
   Otherwise "".
4. object_type and subject: choose from the allowed lists. Prefer what the record states over what the photo
   suggests. Use "no_artwork_placeholder" only if the photograph shows a file slip, blank card or "Kein Bild".
5. tags: 3-6 lowercase search terms, preferring specific terms from the record (people depicted, places,
   materials, object names) over generic visual words.
6. conflicts: short sentences naming any disagreement between photo and record, or within the record
   (e.g. "Card lists medium as 'Paintings' but the object is a carved relief"). Empty list if none.
"""


def schema() -> dict:
    return {
        "name": "record_catalogue",
        "strict": True,
        "schema": {
            "type": "object",
            "properties": {
                "title_en": {"type": "string"},
                "description": {"type": "string"},
                "description_en": {"type": "string"},
                "object_type": {"type": "string", "enum": OBJECT_TYPES},
                "subject": {"type": "string", "enum": SUBJECTS},
                "tags": {"type": "array", "items": {"type": "string"}},
                "conflicts": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title_en", "description", "description_en", "object_type", "subject", "tags", "conflicts"],
            "additionalProperties": False,
        },
    }


def api_key() -> str:
    if os.environ.get("OPENAI_API_KEY"):
        return os.environ["OPENAI_API_KEY"].strip()
    env = APP_DIR / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if line.startswith("OPENAI_API_KEY="):
                return line.split("=", 1)[1].strip().strip("'\"")
    sys.exit("Set OPENAI_API_KEY in the environment or in this project's .env file.")


def record_prompt(r: dict) -> dict:
    """The subset of the record the model sees."""
    keep = {k: r.get(k) for k in ("artist", "artist_en", "title_orig", "date", "material", "material_en", "dims",
                                   "owner", "description_orig", "comments", "caption", "lot") if r.get(k)}
    if r.get("collection"):
        keep["collection"] = {k: v for k, v in r["collection"].items() if v}
    if r.get("events"):
        keep["provenance"] = [f"{e['label']}: {e['value']} ({e.get('cat_en') or e.get('cat')})" for e in r["events"]]
    if r.get("sale"):
        keep["sale"] = {k: r["sale"].get(k) for k in ("house", "title", "year") if r["sale"].get(k)}
    if r.get("lot_text"):
        keep["catalogue_entry"] = r["lot_text"]["text"][:1200]
    keep["source"] = {0: "auction catalogue", 1: "Sonderauftrag Linz (DHM)", 2: "Göring collection (DHM)",
                      3: "ERR Jeu de Paume card", 4: "Wikimedia Commons"}[r["src"]]
    return keep


def image_b64(path: str | None) -> str | None:
    if not path or not os.path.exists(path):
        return None
    with Image.open(path) as im:
        im = im.convert("RGB")
        im.thumbnail((768, 768))
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode()


def validate(r: dict, out: dict) -> list[str]:
    problems = []
    if out["object_type"] not in OBJECT_TYPES:
        problems.append("bad object_type")
    if out["subject"] not in SUBJECTS:
        problems.append("bad subject")
    out["tags"] = [t.strip().lower() for t in out["tags"]
                   if t.strip() and not re.search(r"\d\s*(×|x)\s*\d|\b\d+(\.\d+)?\s*(cm|mm)\b", t)][:6]
    if r["src"] != 0 and not out["title_en"].strip():
        problems.append("empty title")
    # The title must not introduce a person the record does not name.
    artist = (r.get("artist") or "").lower()
    if artist and r["src"] in (1, 2):
        surname = re.split(r"[,(\s-]", artist.strip())[0]
        if len(surname) > 3 and surname not in ("keine", "unbekannt", "anonym", "antik", "meister") \
                and not re.search(r"(isch|tsch)(e[rn]?)?$", surname) and surname not in out["title_en"].lower():
            problems.append(f"title lacks artist '{surname}'")
    if len(out["description"]) > 600:
        out["description"] = out["description"][:600]
    return problems


def call(key: str, r: dict, img: str | None) -> dict:
    content = [{"type": "text", "text": "Record:\n" + json.dumps(record_prompt(r), ensure_ascii=False)}]
    if img:
        content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img}", "detail": "high"}})
    payload = {
        "model": MODEL,
        "reasoning_effort": EFFORT,
        "response_format": {"type": "json_schema", "json_schema": schema()},
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": content}],
    }
    body = json.dumps(payload).encode()
    last = None
    for attempt in range(6):
        req = urllib.request.Request("https://api.openai.com/v1/chat/completions", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                res = json.loads(resp.read())
            return json.loads(res["choices"][0]["message"]["content"])
        except urllib.error.HTTPError as e:
            last = f"HTTP {e.code}: {e.read()[:200]!r}"
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(min(40, 2 ** attempt + random.random()))
                continue
            raise RuntimeError(last) from e
        except Exception as e:
            last = str(e)
            time.sleep(min(30, 2 ** attempt + random.random()))
    raise RuntimeError(last)


def image_paths() -> list[str | None]:
    """Local source image for each index position (larger than the web thumbnails)."""
    gs_ids = json.load(open(PILOT / "results_v5/v5_gs_lots_ids.json"))
    dhm_ids = json.load(open(PILOT / "results_v8/v8_dhm_ids.json"))
    lost_ids = json.load(open(PILOT / "results_v5/v5_lost_ids.json"))
    paths: dict[str, str] = {}
    for rel, key, pk in [("results_v4/german_sales_lots.jsonl", "crop_id", "crop_path"),
                         ("results_v5/german_sales_lots_v5.jsonl", "crop_id", "crop_path"),
                         ("data_v8/dhm/manifest_v8_dhm.jsonl", "id", "local_path")]:
        for line in open(PILOT / rel, encoding="utf-8"):
            if line.strip():
                d = json.loads(line)
                paths[d[key]] = d.get(pk)
    for rel in ["data/targets/manifest.jsonl", "data/targets/manifest_v2.jsonl", "data_v3/err_paintings/manifest.jsonl",
                "data_v4/err_unrecovered_manifest.jsonl", "data_v5/err_v5_manifest.jsonl"]:
        for line in open(PILOT / rel, encoding="utf-8"):
            if line.strip():
                d = json.loads(line)
                paths[d["id"]] = d.get("local_path")
    out = [paths.get(i) for i in gs_ids + dhm_ids + lost_ids]
    # Replacement images for records whose original photo was a file slip
    rep = CACHE / "replaced_images.jsonl"
    if rep.exists():
        for line in rep.read_text().splitlines():
            if line.strip():
                d = json.loads(line)
                out[d["idx"]] = d["local_path"]
    return out


def main() -> None:
    argv = sys.argv[1:]
    sources = {"err": [3], "dhm": [1, 2], "gs": [0], "wiki": [4]}
    want = argv[argv.index("--sources") + 1].split(",") if "--sources" in argv else ["err", "dhm", "gs", "wiki"]
    limit = int(argv[argv.index("--limit") + 1]) if "--limit" in argv else None
    src_order = [s for w in want for s in sources[w]]

    key = api_key()
    records = []
    for shard in sorted((DATA_DIR / "records").glob("r*.json")):
        records += json.loads(shard.read_text(encoding="utf-8"))
    paths = image_paths()
    done = set()
    if OUT.exists():
        done = {json.loads(l)["idx"] for l in OUT.read_text().splitlines() if l.strip()}

    todo = [r for s in src_order for r in records if r["src"] == s and r["idx"] not in done]
    # Auction lots are only worth a call when something was read from the catalogue
    todo = [r for r in todo if r["src"] != 0 or r.get("caption") or r.get("lot_text")]
    if limit:
        todo = todo[:limit]
    print(f"{MODEL} ({EFFORT}): {len(todo):,} records to process, {len(done):,} already done", flush=True)

    lock = threading.Lock()
    stats = {"ok": 0, "flagged": 0, "failed": 0}

    def work(r: dict) -> None:
        img = image_b64(paths[r["idx"]])
        out = call(key, r, img)
        problems = validate(r, out)
        row = {"idx": r["idx"], "model": MODEL, **out, "problems": problems}
        with lock:
            with OUT.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            stats["flagged" if problems else "ok"] += 1

    with ThreadPoolExecutor(WORKERS) as ex:
        futs = [ex.submit(work, r) for r in todo]
        for n, fut in enumerate(as_completed(futs), 1):
            try:
                fut.result()
            except Exception as e:
                stats["failed"] += 1
                print("  FAIL", e, flush=True)
            if n % 250 == 0:
                print(f"  {n:,}/{len(todo):,} {stats}", flush=True)
    print("done", stats, flush=True)


if __name__ == "__main__":
    main()
