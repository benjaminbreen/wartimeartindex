#!/usr/bin/env python3
"""Translate & normalize archival German/French metadata into clean English using gpt-6-luna:
- Part A: 743 unique German Sales 1933-1945 auction catalogues (house/city, English title, sale date)
- Part B: 9,646 DHM Linz, DHM Göring, and ERR / wartime loss titles & provenance fields

Resumable JSONL checkpoints written to scripts/cache/cats_en.jsonl and scripts/cache/items_en.jsonl.
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import random
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

APP_DIR = Path("/Users/benbreen/Code/provenance-visual-index")
DATA_DIR = APP_DIR / "public" / "data"
CACHE_DIR = APP_DIR / "scripts" / "cache"
CATS_OUT = CACHE_DIR / "cats_en.jsonl"
ITEMS_OUT = CACHE_DIR / "items_en.jsonl"

ENV_PATHS = [
    APP_DIR / ".env",
    Path("/Users/benbreen/Code/BookPrizeIndex/.env.local"),
]

MODEL = "gpt-6-luna"
MAX_WORKERS = 24
MAX_RETRIES = 6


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


def post_json_schema(api_key: str, system_prompt: str, user_text: str, schema: dict) -> tuple[dict, dict]:
    payload = {
        "model": MODEL,
        "reasoning_effort": "none",
        "response_format": {"type": "json_schema", "json_schema": schema},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_text},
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
            return parsed, res.get("usage", {})
        except urllib.error.HTTPError as e:
            err_txt = e.read().decode("utf-8", errors="ignore")[:240]
            last_err = f"HTTP {e.code}: {err_txt}"
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(min(25.0, (1.8 ** attempt) + random.uniform(0.2, 1.0)))
                continue
            raise RuntimeError(f"Fatal {last_err}") from e
        except Exception as e:
            last_err = str(e)
            time.sleep(min(20.0, (1.6 ** attempt) + random.uniform(0.2, 0.8)))
    raise RuntimeError(f"Failed after {MAX_RETRIES} retries: {last_err}")


def run_cats(api_key: str, cats: list) -> tuple[int, int]:
    done: set[int] = set()
    if CATS_OUT.exists():
        for line in CATS_OUT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                try:
                    done.add(int(json.loads(line)["id"]))
                except Exception:
                    pass

    todo = [(i, cats[i]) for i in range(len(cats)) if i not in done]
    print(f"[Part A] German Sales catalogues: total={len(cats)}, remaining={len(todo)}", flush=True)
    if not todo:
        return 0, 0

    sys_prompt = """Translate 1933-1945 German/Austrian/Swiss art auction catalogue headers into concise, natural English for an archival provenance index.
For each entry return:
- id: exact integer id given
- house_en: auction house name with English city name in parentheses where applicable (e.g. "Dorotheum (Vienna)", "Adolf Weinmüller (Munich)", "Kunsthaus Lempertz (Cologne)", "Hans W. Lange (Berlin)", "Galerie Fischer (Lucerne)"). Preserve the house's proper name.
- title_en: concise English translation of the sale title (max ~110 chars, preserving named collections like "Collection of Prof. Dr. E. Ullmann" or "Former Collection J. G., Berlin").
- sale_date: English sale date if stated in the title or slug (e.g. "May 20, 1940" or "September 25, 1941"), else ""."""

    schema = {
        "name": "cats_translation",
        "strict": True,
        "schema": {
            "type": "object",
            "properties": {
                "rows": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "integer"},
                            "house_en": {"type": "string"},
                            "title_en": {"type": "string"},
                            "sale_date": {"type": "string"},
                        },
                        "required": ["id", "house_en", "title_en", "sale_date"],
                        "additionalProperties": False,
                    },
                }
            },
            "required": ["rows"],
            "additionalProperties": False,
        },
    }

    batches = [todo[i : i + 25] for i in range(0, len(todo), 25)]
    lock = threading.Lock()
    in_tot = 0
    out_tot = 0

    def work(batch):
        nonlocal in_tot, out_tot
        lines = [
            f'{cid} | slug={c[0]} | house={c[1]} | year={c[3]} | title={c[2]}'
            for cid, c in batch
        ]
        parsed, usage = post_json_schema(api_key, sys_prompt, "\n".join(lines), schema)
        out_lines = [json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in parsed["rows"]]
        with lock:
            with CATS_OUT.open("a", encoding="utf-8") as f:
                f.write("\n".join(out_lines) + "\n")
            in_tot += int(usage.get("prompt_tokens", 0))
            out_tot += int(usage.get("completion_tokens", 0))

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
        futs = [ex.submit(work, b) for b in batches]
        for fut in concurrent.futures.as_completed(futs):
            fut.result()

    print(f"[Part A] Done: {len(todo)} catalogues | in={in_tot:,}, out={out_tot:,}", flush=True)
    return in_tot, out_tot


def run_items(api_key: str, items: list) -> tuple[int, int]:
    done: set[int] = set()
    if ITEMS_OUT.exists():
        for line in ITEMS_OUT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                try:
                    done.add(int(json.loads(line)["idx"]))
                except Exception:
                    pass

    todo = []
    for idx, rec in enumerate(items):
        if rec[0] != 0 and idx not in done:
            if rec[0] in (1, 2):
                todo.append((idx, rec[0], rec[3], rec[4]))
            else:
                todo.append((idx, rec[0], rec[2], rec[3]))

    print(f"[Part B] DHM Linz/Göring & ERR records: remaining={len(todo):,}", flush=True)
    if not todo:
        return 0, 0

    sys_prompt = """Translate German and French wartime art inventory records (DHM Linz, DHM Göring, ERR Jeu de Paume) into concise, accurate English for provenance historians.
For each entry return:
- idx: exact integer idx given
- title_en: clean English title preserving the artist name, lifespan/century, and translating the artwork title (e.g. "Hendrik Gerritsz Pot (1585–1657) — Old Lady with a Little Dog" or "French School, 18th c. — Portrait of a Lady"). Never invent details not in the input.
- prov_en: concise English translation of the provenance/status note (translating Vorbesitzer -> Prior owner, Verbleib -> Post-1945 status, Einlieferung -> Acquired from, Restituted -> Restituted, etc.). Return "" if provenance input is empty."""

    schema = {
        "name": "items_translation",
        "strict": True,
        "schema": {
            "type": "object",
            "properties": {
                "rows": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "idx": {"type": "integer"},
                            "title_en": {"type": "string"},
                            "prov_en": {"type": "string"},
                        },
                        "required": ["idx", "title_en", "prov_en"],
                        "additionalProperties": False,
                    },
                }
            },
            "required": ["rows"],
            "additionalProperties": False,
        },
    }

    batches = [todo[i : i + 35] for i in range(0, len(todo), 35)]
    lock = threading.Lock()
    stats = {"done_b": 0, "in_tot": 0, "out_tot": 0}
    t0 = time.time()

    def work(batch):
        lines = [f"{idx} | title={t} | prov={p}" for idx, _s, t, p in batch]
        parsed, usage = post_json_schema(api_key, sys_prompt, "\n".join(lines), schema)
        out_lines = [json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in parsed["rows"]]
        with lock:
            with ITEMS_OUT.open("a", encoding="utf-8") as f:
                f.write("\n".join(out_lines) + "\n")
            stats["done_b"] += 1
            stats["in_tot"] += int(usage.get("prompt_tokens", 0))
            stats["out_tot"] += int(usage.get("completion_tokens", 0))
            if stats["done_b"] % 40 == 0 or stats["done_b"] == len(batches):
                print(
                    f"  [Part B] {stats['done_b']}/{len(batches)} batches ({time.time()-t0:.1f}s) | "
                    f"in={stats['in_tot']/1e6:.2f}M, out={stats['out_tot']/1e6:.2f}M",
                    flush=True,
                )

    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
        futs = [ex.submit(work, b) for b in batches]
        for fut in concurrent.futures.as_completed(futs):
            fut.result()

    return stats["in_tot"], stats["out_tot"]


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    api_key = get_api_key()
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    t0 = time.time()
    in1, out1 = run_cats(api_key, meta["cats"])
    in2, out2 = run_items(api_key, meta["items"])
    tot_in = in1 + in2
    tot_out = out1 + out2
    cost = (tot_in / 1e6) * 0.10 + (tot_out / 1e6) * 0.50
    print(
        f"\nALL METADATA TRANSLATED in {time.time()-t0:.1f}s | in={tot_in:,}, out={tot_out:,} | est cost=${cost:.3f}",
        flush=True,
    )


if __name__ == "__main__":
    main()
