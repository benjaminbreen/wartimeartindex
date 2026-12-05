#!/usr/bin/env python3
"""Side-by-side page for two subagent runs over the same batches.

  python3 scripts/compare_models_page.py f fs:Sonnet fo:Opus
    f      prefix of the batch files (summary_batches/f*.json)
    fs:... output-file prefix and label for each run (summary_out/fs*.jsonl)
Writes scripts/cache/summary_models_<prefix>.html
"""

from __future__ import annotations

import html
import json
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import prepare_summary_batches as psb  # noqa: E402
from review_summaries import flags, thumb  # noqa: E402


def load(prefix: str) -> dict:
    out = {}
    for f in sorted(psb.OUTDIR.glob(f"{prefix}*.jsonl")):
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.strip():
                d = json.loads(line)
                out[d["idx"]] = d["summary"]
    return out


def main() -> None:
    batch_prefix, runs = sys.argv[1], [a.split(":", 1) for a in sys.argv[2:]]
    records = psb.load_records()
    items = [i for b in sorted(psb.BATCHES.glob(f"{batch_prefix}*.json")) for i in json.loads(b.read_text())]
    results = {label: load(p) for p, label in runs}
    e = html.escape

    stats = []
    for label, res in results.items():
        words = [len(s.split()) for s in res.values()]
        stats.append(f"{label}: {len(res)}/{len(items)} records, median {statistics.median(words) if words else 0:.0f} words")

    rows = []
    for it in items:
        r = records[it["idx"]]
        rec = it["record"]
        head = " · ".join(x for x in [rec.get("artist") or rec.get("caption") or "", rec.get("title_orig") or ""] if x)
        cells = []
        for label, res in results.items():
            s = res.get(it["idx"])
            if s is None:
                cells.append(f'<td><h3>{e(label)}</h3><span class=err>missing</span></td>')
                continue
            fl = "".join(f"<span class=flag>{e(x)}</span>" for x in flags(it, {"summary": s}, "") if x != "no-image")
            cells.append(f"<td><h3>{e(label)} · {len(s.split())} words</h3>{e(s)}{fl}</td>")
        rows.append(f"""<tr><td class=img><img loading=lazy src="{thumb(it.get('image'))}">
<div class=meta>#{it['idx']} · {e(rec['source'])}<br>{e(head)}<br><a href="{e(r.get('url', ''))}">source</a></div>
<details><summary>Record</summary><pre>{e(json.dumps(rec, ensure_ascii=False, indent=1))}</pre></details></td>
{''.join(cells)}</tr>""")

    page = f"""<!doctype html><meta charset=utf-8><title>Model comparison</title>
<style>
body{{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:1500px;margin:2em auto;padding:0 1em;background:#faf8f2;color:#222}}
table{{border-collapse:collapse;width:100%;table-layout:fixed}} td{{border-top:1px solid #ddd;padding:1em .7em;vertical-align:top}}
td.img{{width:280px}} img{{max-width:270px;border:1px solid #ddd}} .meta{{font-size:12px;color:#555}}
h3{{margin:0 0 .3em;font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:#666}}
.flag{{display:inline-block;font-size:12px;background:#f6d9c4;padding:0 .4em;margin:.3em .3em 0 0;border-radius:3px}}
.err{{color:#b00}} pre{{white-space:pre-wrap;font-size:11px}}
</style>
<h1>Same prompt, two models: {len(items)} records</h1>
<p>{e(' · '.join(stats))}</p>
<table>{''.join(rows)}</table>"""
    out = psb.CACHE / f"summary_models_{batch_prefix}.html"
    out.write_text(page, encoding="utf-8")
    print("\n".join(stats))
    print("wrote", out)


if __name__ == "__main__":
    main()
