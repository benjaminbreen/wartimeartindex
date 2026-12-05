#!/usr/bin/env python3
"""Try a rewritten summary prompt on a fixed sample of records with several models, side by side.

The summary on a record page used to restate the fields printed just above it (type, medium, size).
This prompt asks instead for the provenance in plain English and for visual detail the title does not give.
It also passes fields the old pass left out (status, ERR restitution, intake, storage places).

Run:  uv run --with anthropic python3 scripts/compare_summaries.py [--n 30] [--models gpt-6-luna,claude-haiku-5-5,claude-sonnet-5-5]
Keys come from the environment or .env / .env.local: OPENAI_API_KEY, ANTHROPIC_API_KEY.
Output: scripts/cache/summary_compare.jsonl (resumable) and scripts/cache/summary_compare.html
"""

from __future__ import annotations

import base64
import html
import io
import json
import os
import random
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import enrich_records_ai as base  # noqa: E402  (image paths, data locations)

APP_DIR = base.APP_DIR
CACHE = base.CACHE
OUT = CACHE / "summary_compare.jsonl"
HTML_OUT = CACHE / "summary_compare.html"
EFFORT = os.environ.get("SUMMARY_EFFORT", "medium")
DEFAULT_MODELS = ["gpt-6-luna", "claude-haiku-5-5", "claude-sonnet-5-5"]

# Records used as worked examples in the prompt; kept out of the sample.
EXAMPLE_IDX = {32999, 35276}
# Always include the record that prompted this comparison.
PINNED = [28741]

SYSTEM = """You write the short AI summary on a record page of the Wartime Art Index, a database of photographs of
artworks recorded in Europe between 1933 and 1945: German auction catalogues, the Linz and Göring collection
databases of the Deutsches Historisches Museum (DHM), and ERR confiscation cards.

The page already shows the artist, title, date, medium, size and inventory numbers directly above your summary.
Do not repeat any of them. The reader can see the photograph next to the summary.

Write one to three plain sentences that do two things, in this order:

1. Provenance. If the record has previous owners, acquisitions, confiscation, sale or restitution details, tell
   what happened to the object, in date order, in plain English. Translate German terms. Where a general reader
   would not know a dealer, agency, place or event, explain it in a short clause, but only with well-established
   background (see the notes below), never with guesses about this particular object. Report only what the record
   says happened to it. If the record says nothing about where it ended up, do not imply that it was returned.
   For auction lots, say which sale and year it was offered in, with the lot number if known.

2. The image. One sentence on what the photograph shows that the title does not already say: pose, setting,
   composition, notable objects or details. Leave this out if there is nothing useful to add.

Do not:
- start with "A painting of", "A portrait of" or any restatement of the title or object type
- mention medium, dimensions, inventory numbers or the title's words unless needed to explain something new
- comment on whether the photo matches the record ("consistent with", "matches the title"); put any disagreement
  in "conflicts" instead
- comment on photo quality, or speculate about style, attribution or value

If the record has almost nothing (an auction lot with only a name), one sentence about the image is enough.

Background notes (use only when relevant):
- Sonderauftrag Linz: Hitler's commission to collect art for a planned museum in Linz, Austria.
- Göring collection: Hermann Göring's private collection, built through purchases, gifts and confiscations.
- Maria Almas-Dietrich (Munich) and Karl Haberstock (Berlin) were major dealers supplying Hitler and Göring.
- ERR (Einsatzstab Reichsleiter Rosenberg): Nazi agency that confiscated art, mainly from Jewish collectors, in
  occupied France and elsewhere. The Jeu de Paume in Paris was its sorting centre.
- Munich Central Collecting Point: US Army depot from 1945 where recovered art was gathered and sent back to the
  countries it came from.
- Mauerbach auction: in 1996 Austria auctioned unclaimed artworks it had held since the war at the Mauerbach
  monastery; the proceeds went to victims of the Holocaust.
- DHM record terms: "Vorbesitz" previous owner, "Einlieferung" acquired from, "Verbleib nach 1945" after 1945,
  "Restitution" returned to (a country).

Examples

Record: Göring collection; artist Paulus Moreelse; "Die blonde Schäferin"; previous owner "Altbesitz der
Bayerischen Staatsgemäldesammlung München"; acquired from "Haberstock, Karl / Berlin, 03.04.1943"; after 1945
"Land Bayern; Bay. Staatsgemäldesammlungen: 13183".
Summary: Long held by the Bavarian State Painting Collections in Munich, it came into Hermann Göring's collection
through the Berlin dealer Karl Haberstock in April 1943, and after the war it went back to the State of Bavaria.
She wears a broad straw hat piled with roses and ears of wheat and holds a shepherd's crook against her shoulder.

Record: ERR card; Jean-Baptiste Pater; "Galante Gesellschaft im Park vor einer Treppe"; owner Edouard de
Rothschild, Château de Reux; places Jeu de Paume, Lager Peter; status "Returned to France; no restitution to the
owner recorded", 1946-03-27.
Summary: The ERR took it from Edouard de Rothschild's Château de Reux in Normandy and processed it at the Jeu de
Paume in Paris; it was sent back to France in March 1946, but the record shows no return to the Rothschild family.
A mandolin player sits at lower left, and on the right a girl in the foreground watches a couple walk away.
"""

SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "conflicts": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["summary", "conflicts"],
    "additionalProperties": False,
}

SOURCE = {0: "German auction catalogue", 1: "Sonderauftrag Linz (DHM database)", 2: "Göring collection (DHM database)",
          3: "ERR Jeu de Paume card", 4: "Wikimedia Commons"}


def env_key(name: str) -> str | None:
    if os.environ.get(name):
        return os.environ[name].strip()
    for f in (".env", ".env.local"):
        p = APP_DIR / f
        if p.exists():
            for line in p.read_text().splitlines():
                if line.startswith(name + "="):
                    return line.split("=", 1)[1].strip().strip("'\"")
    return None


def record_input(r: dict) -> dict:
    """Everything in the record that can inform the summary, including fields the old pass left out."""
    keep = {"source": SOURCE[r["src"]]}
    for k in ("artist", "artist_en", "title_orig", "date", "material_en", "dims", "owner", "intake", "places",
              "dates", "description_orig", "comments", "caption", "lot", "flags", "prov_orig"):
        if r.get(k):
            keep[k] = r[k]
    if r.get("collection"):
        keep["collection"] = {k: v for k, v in r["collection"].items() if v}
    if r.get("restitution"):
        keep["restitution"] = {k: v for k, v in r["restitution"].items() if v}
    if r.get("status"):
        keep["status"] = {k: v for k, v in r["status"].items() if v and k != "code"}
    if r.get("sale"):
        keep["sale"] = {k: r["sale"].get(k) for k in ("house", "title_en", "year") if r["sale"].get(k)}
    if r.get("lot_text"):
        keep["catalogue_entry"] = r["lot_text"]["text"][:1200]
    return keep


def image_b64(path: str | None) -> str | None:
    if not path or not os.path.exists(path):
        return None
    with Image.open(path) as im:
        im = im.convert("RGB")
        im.thumbnail((1024, 1024))
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode()


def call_openai(model: str, r: dict, img: str | None) -> dict:
    key = env_key("OPENAI_API_KEY")
    content = [{"type": "text", "text": "Record:\n" + json.dumps(record_input(r), ensure_ascii=False)}]
    if img:
        content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img}", "detail": "high"}})
    body = json.dumps({
        "model": model,
        "reasoning_effort": EFFORT,
        "response_format": {"type": "json_schema", "json_schema": {"name": "summary", "strict": True, "schema": SCHEMA}},
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": content}],
    }).encode()
    last = None
    for attempt in range(6):
        req = urllib.request.Request("https://api.openai.com/v1/chat/completions", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                res = json.loads(resp.read())
            return json.loads(res["choices"][0]["message"]["content"])
        except urllib.error.HTTPError as e:
            last = f"HTTP {e.code}: {e.read()[:200]!r}"
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(min(40, 2 ** attempt + random.random()))
                continue
            raise RuntimeError(last) from e
        except Exception as e:  # network hiccups
            last = str(e)
            time.sleep(min(30, 2 ** attempt + random.random()))
    raise RuntimeError(last)


_client = None


def call_claude(model: str, r: dict, img: str | None) -> dict:
    global _client
    import anthropic
    if _client is None:
        _client = anthropic.Anthropic(api_key=env_key("ANTHROPIC_API_KEY"))
    content = []
    if img:
        content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": img}})
    content.append({"type": "text", "text": "Record:\n" + json.dumps(record_input(r), ensure_ascii=False)})
    kwargs = dict(
        model=model,
        max_tokens=16000,
        system=SYSTEM,
        messages=[{"role": "user", "content": content}],
        output_config={"effort": EFFORT, "format": {"type": "json_schema", "schema": SCHEMA}},
    )
    if model == "claude-sonnet-5-5":
        # On a safety decline, re-run on a fallback model chosen by the API instead of failing.
        resp = _client.beta.messages.create(**kwargs, betas=["server-side-fallback-2026-07-01"], fallbacks="default")
    else:
        resp = _client.messages.create(**kwargs)
    if resp.stop_reason == "refusal":
        raise RuntimeError(f"refusal: {resp.stop_details}")
    if resp.stop_reason == "max_tokens":
        raise RuntimeError("hit max_tokens")
    text = next(b.text for b in resp.content if b.type == "text")
    return json.loads(text)


def pick_sample(records: list[dict], n: int) -> list[dict]:
    """A fixed mix across sources: about a third DHM, a third ERR, a quarter auction lots, a few Wikimedia."""
    rng = random.Random(7)
    by_src = {s: [r for r in records if r["src"] == s and r["idx"] not in EXAMPLE_IDX] for s in range(5)}
    by_src[0] = [r for r in by_src[0] if r.get("caption") or r.get("lot_text")]
    quota = {1: round(n * .2), 2: round(n * .13), 3: round(n * .33), 0: round(n * .27)}
    quota[4] = max(0, n - sum(quota.values()))
    pinned = [records[i] for i in PINNED]
    out = list(pinned)
    for s, q in quota.items():
        q -= sum(1 for p in pinned if p["src"] == s)
        out += rng.sample([r for r in by_src[s] if r["idx"] not in PINNED], max(0, q))
    return out


def thumb_data_uri(path: str | None) -> str:
    if not path or not os.path.exists(path):
        return ""
    with Image.open(path) as im:
        im = im.convert("RGB")
        im.thumbnail((360, 360))
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=80)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def render(sample: list[dict], rows: dict, models: list[str], paths: list) -> None:
    e = html.escape
    parts = ["""<!doctype html><meta charset="utf-8"><title>Summary prompt comparison</title>
<style>
body{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:1500px;margin:2em auto;padding:0 1em;color:#222;background:#faf8f2}
h1{font-size:1.3em} .rec{display:grid;grid-template-columns:240px 1fr;gap:1.2em;border-top:1px solid #ccc;padding:1.2em 0}
.rec img{max-width:240px;border:1px solid #ddd} .meta{font-size:13px;color:#555;margin-top:.5em}
.grid{display:grid;grid-template-columns:repeat(%d,1fr);gap:1em} .cell{background:#fff;border:1px solid #e2ded3;padding:.7em .9em;border-radius:4px}
.cell h3{margin:0 0 .3em;font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:#666}
.old{background:#f1eee6} .conf{font-size:12px;color:#8a4b00;margin-top:.4em} .err{color:#b00}
details{font-size:12px;color:#555;margin-top:.5em} pre{white-space:pre-wrap}
</style>
<h1>Summary prompt comparison</h1>
<p>Same new prompt for every model; reasoning effort: %s. The first column is the summary currently on the site
(old prompt, GPT-6 Luna, low effort).</p>""" % (len(models) + 1, e(EFFORT))]
    for r in sample:
        title = r.get("title_orig") or r.get("caption") or (r.get("sale") or {}).get("house_en") or ""
        parts.append('<div class="rec"><div>')
        uri = thumb_data_uri(paths[r["idx"]])
        if uri:
            parts.append(f'<img src="{uri}">')
        parts.append(f'<div class="meta"><b>#{r["idx"]}</b> · {e(SOURCE[r["src"]])}<br>{e(r.get("artist") or "")}<br>'
                     f'<i>{e(title)}</i><br><a href="{e(r.get("url", ""))}">source</a></div></div><div><div class="grid">')
        parts.append(f'<div class="cell old"><h3>Current (old prompt)</h3>{e((r.get("ai") or {}).get("desc", ""))}</div>')
        for m in models:
            row = rows.get((r["idx"], m))
            if not row:
                body = '<span class="err">not run</span>'
            elif row.get("error"):
                body = f'<span class="err">{e(row["error"])}</span>'
            else:
                body = e(row["summary"])
                if row.get("conflicts"):
                    body += '<div class="conf">Conflicts: ' + e(" · ".join(row["conflicts"])) + "</div>"
            parts.append(f'<div class="cell"><h3>{e(m)}</h3>{body}</div>')
        parts.append("</div><details><summary>Record as sent to the models</summary><pre>"
                     + e(json.dumps(record_input(r), ensure_ascii=False, indent=1)) + "</pre></details></div></div>")
    HTML_OUT.write_text("\n".join(parts), encoding="utf-8")


def main() -> None:
    argv = sys.argv[1:]
    n = int(argv[argv.index("--n") + 1]) if "--n" in argv else 30
    models = argv[argv.index("--models") + 1].split(",") if "--models" in argv else DEFAULT_MODELS

    records = []
    for shard in sorted((base.DATA_DIR / "records").glob("r*.json")):
        records += json.loads(shard.read_text(encoding="utf-8"))
    paths = base.image_paths()
    sample = pick_sample(records, n)

    rows: dict = {}
    if OUT.exists():
        for line in OUT.read_text().splitlines():
            if line.strip():
                d = json.loads(line)
                if not d.get("error"):
                    rows[(d["idx"], d["model"])] = d
    todo = [(r, m) for r in sample for m in models if (r["idx"], m) not in rows]
    print(f"{len(sample)} records × {len(models)} models; {len(todo)} calls to make", flush=True)

    lock = threading.Lock()

    def work(r: dict, m: str) -> None:
        img = image_b64(paths[r["idx"]])
        t = time.time()
        try:
            out = call_claude(m, r, img) if m.startswith("claude") else call_openai(m, r, img)
            row = {"idx": r["idx"], "model": m, "effort": EFFORT, **out, "secs": round(time.time() - t, 1)}
        except Exception as ex:
            row = {"idx": r["idx"], "model": m, "effort": EFFORT, "error": str(ex)[:300]}
        with lock:
            with OUT.open("a", encoding="utf-8") as f:
                f.write(json.dumps(row, ensure_ascii=False) + "\n")
            rows[(r["idx"], m)] = row

    with ThreadPoolExecutor(12) as ex:
        futs = [ex.submit(work, r, m) for r, m in todo]
        for i, fut in enumerate(as_completed(futs), 1):
            fut.result()
            if i % 15 == 0:
                print(f"  {i}/{len(todo)}", flush=True)

    errors = [v for v in rows.values() if v.get("error")]
    for v in errors:
        print("  ERROR", v["idx"], v["model"], v["error"])
    render(sample, rows, models, paths)
    print("wrote", HTML_OUT)


if __name__ == "__main__":
    main()
