#!/usr/bin/env python3
"""Review page for subagent summaries: image, record, old summary, new summary, and automatic flags.

  python3 scripts/review_summaries.py t        # batches whose names start with "t" (the trial)
Writes scripts/cache/summary_review_<prefix>.html and prints counts of each flag.

Flags (cheap checks, not proof of error):
  year?      a four-digit year in the summary that appears nowhere in the record
  restates   repeats the size, or opens with "A painting/portrait/drawing of"
  meta       talks about the record matching the photo ("consistent with", "matches the title")
  short/long fewer than 15 or more than 110 words
  no-image   the record had no photograph
"""

from __future__ import annotations

import base64
import collections
import html
import io
import json
import re
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare_summary_batches as psb  # noqa: E402

YEAR = re.compile(r"\b(1[5-9]\d\d|20[0-2]\d)\b")


def flags(item: dict, out: dict, old: str) -> list[str]:
    s = out["summary"]
    rec_text = json.dumps(item["record"], ensure_ascii=False)
    # Cards write years short ("20.9.43", "Okt. 42"); count those as the full year
    rec_text += " ".join("19" + y for y in re.findall(r"(?:\.|\s)([1-4]\d)\b", rec_text))
    f = []
    missing = sorted({y for y in YEAR.findall(s) if y not in rec_text})
    if missing:
        f.append("year? " + ",".join(missing))
    dims = item["record"].get("dims")
    if (dims and dims.split(" cm")[0] in s) or re.match(r"(A|An) (painting|portrait|drawing|oil|work) (of|on|depicting)", s):
        f.append("restates")
    if re.search(r"consistent with|matches the (title|record)|in keeping with the title", s, re.I):
        f.append("meta")
    n = len(s.split())
    if n < 15:
        f.append("short")
    if n > 120:
        f.append("long")
    if not item.get("image"):
        f.append("no-image")
    return f


def thumb(path: str | None) -> str:
    if not path or not Path(path).exists():
        return ""
    with Image.open(path) as im:
        im.thumbnail((300, 300))
        buf = io.BytesIO()
        im.convert("RGB").save(buf, format="JPEG", quality=75)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def main() -> None:
    prefix = sys.argv[1] if len(sys.argv) > 1 else "t"
    records = psb.load_records()
    outs = {}
    for f in sorted(psb.OUTDIR.glob(f"{prefix}*.jsonl")):
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                outs[d["idx"]] = d
    # Earlier versions of the same records from other runs (trial, then ERR re-run)
    prev = {}
    for f in sorted(psb.OUTDIR.glob("*.jsonl")):
        if f.name.startswith(prefix) or f.name.startswith("pilot"):
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                prev[d["idx"]] = d["summary"]
    items = []
    for b in sorted(psb.BATCHES.glob(f"{prefix}*.json")):
        for it in json.loads(b.read_text()):
            it["batch"] = b.stem
            items.append(it)

    e = html.escape
    counts = collections.Counter()
    rows = []
    for n, it in enumerate(items):
        r = records[it["idx"]]
        old = (r.get("ai") or {}).get("desc", "")
        out = outs.get(it["idx"])
        src = it["record"]["source"]
        counts["source: " + src] += 1
        if not out:
            counts["MISSING"] += 1
            rows.append(f'<tr><td colspan=3 class="err">#{it["idx"]} missing from {it["batch"]}</td></tr>')
            continue
        fl = flags(it, out, old)
        for x in fl:
            counts[x.split(" ")[0]] += 1
        rec = it["record"]
        head = " · ".join(x for x in [rec.get("artist") or rec.get("caption") or "", rec.get("title_orig") or ""] if x)
        conf = ("<div class=conf>Conflicts: " + e(" · ".join(out["conflicts"])) + "</div>") if out.get("conflicts") else ""
        fl_html = "".join(f"<span class=flag>{e(x)}</span>" for x in fl)
        rows.append(f"""<tr data-src="{e(src)}" data-flag="{'1' if fl else ''}">
<td class=img><img loading=lazy src="{thumb(it.get('image'))}"><div class=meta>#{it['idx']} · {e(src)}<br><a href="{e(r.get('url',''))}">source</a></div></td>
<td><div class=head>{e(head)}</div><div class=new>{e(out['summary'])}</div>{conf}{fl_html}
{f"<div class=old><b>Trial:</b> {e(prev[it['idx']])}</div>" if it['idx'] in prev else ""}
<div class=old><b>On the site now:</b> {e(old)}</div>
<details><summary>Record</summary><pre>{e(json.dumps(rec, ensure_ascii=False, indent=1))}</pre></details></td></tr>""")

    srcs = sorted({it["record"]["source"] for it in items})
    opts = "".join(f"<option>{e(s)}</option>" for s in srcs)
    summary = " · ".join(f"{k}: {v}" for k, v in sorted(counts.items()))
    page = f"""<!doctype html><meta charset=utf-8><title>Summary review ({e(prefix)})</title>
<style>
body{{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:1200px;margin:2em auto;padding:0 1em;background:#faf8f2;color:#222}}
table{{border-collapse:collapse;width:100%}} td{{border-top:1px solid #ddd;padding:1em .6em;vertical-align:top}}
td.img{{width:310px}} img{{max-width:300px;border:1px solid #ddd}} .meta{{font-size:12px;color:#666}}
.head{{font-size:13px;color:#555;margin-bottom:.3em}} .new{{font-size:16px}} .old{{font-size:13px;color:#777;margin-top:.6em}}
.conf{{font-size:13px;color:#8a4b00;margin-top:.3em}} .flag{{display:inline-block;font-size:12px;background:#f6d9c4;padding:0 .4em;margin:.3em .3em 0 0;border-radius:3px}}
.err{{color:#b00}} pre{{white-space:pre-wrap;font-size:12px}} .bar{{position:sticky;top:0;background:#faf8f2;padding:.5em 0;border-bottom:1px solid #ccc}}
</style>
<h1>Summary review: {len(items)} records</h1>
<p>{e(summary)}</p>
<div class=bar>Source <select id=s><option value="">all</option>{opts}</select>
<label><input type=checkbox id=f> flagged only</label></div>
<table>{''.join(rows)}</table>
<script>
const s=document.getElementById('s'),f=document.getElementById('f');
function go(){{for(const tr of document.querySelectorAll('tr[data-src]')){{tr.style.display=((!s.value||tr.dataset.src==s.value)&&(!f.checked||tr.dataset.flag))?'':'none'}}}}
s.onchange=go;f.onchange=go;
</script>"""
    out_path = psb.CACHE / f"summary_review_{prefix}.html"
    out_path.write_text(page, encoding="utf-8")
    for k, v in sorted(counts.items()):
        print(f"  {k}: {v}")
    print("wrote", out_path)


if __name__ == "__main__":
    main()
