#!/usr/bin/env python3
"""Fetch the full ERR Jeu de Paume card for every ERR record in the index.

The original index kept only the title, owner and restitution flag from each card.
This script stores every field on the card (collection, description, dimensions,
comments, archival sources, transfers, images) so the site can show the record itself.

Polite by design: one request at a time with a pause between requests. Raw HTML is
cached in scripts/cache/err_html/ so the parse step can be re-run without refetching.

Output: scripts/cache/err_cards.jsonl (one JSON object per card, keyed by card_id).
"""

from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "public" / "data"
CACHE_DIR = APP_DIR / "scripts" / "cache"
HTML_DIR = CACHE_DIR / "err_html"
OUT = CACHE_DIR / "err_cards.jsonl"

CARD_URL = "https://www.errproject.org/jeudepaume/card_view.php?CardId={}"
UA = "WartimeArtIndex/1.0 (academic provenance research; non-commercial)"
DELAY_S = 0.6


def fetch(card_id: int) -> str:
    path = HTML_DIR / f"{card_id}.html"
    if path.exists() and path.stat().st_size > 2000:
        return path.read_text(encoding="utf-8", errors="replace")
    last = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(CARD_URL.format(card_id), headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=40) as r:
                text = r.read().decode("utf-8", errors="replace")
            path.write_text(text, encoding="utf-8")
            time.sleep(DELAY_S)
            return text
        except (urllib.error.URLError, TimeoutError) as e:
            last = e
            time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"card {card_id}: {last}")


TAG_RE = re.compile(r"<[^>]+>")


def clean(fragment: str) -> str:
    fragment = re.sub(r"<br\s*/?>", "\n", fragment, flags=re.I)
    text = html.unescape(TAG_RE.sub("", fragment))
    lines = [re.sub(r"[ \t\xa0]+", " ", ln).strip() for ln in text.split("\n")]
    return "\n".join(ln for ln in lines if ln)


ROW_RE = re.compile(r'<th class="view">\s*(.*?)\s*</th>\s*<td>(.*?)</td>', re.S)
IMG_RE = re.compile(
    r'<a href="(https://errproject\.org/media/images/[^"]+)" class="highslide".*?'
    r'<td style="padding: 0 0 0 3px;">\s*(.*?)\s*</td>',
    re.S,
)


def parse(card_id: int, page: str) -> dict:
    content = page.split('<div id="content">', 1)[-1]
    rec: dict = {"card_id": card_id, "transfers": [], "images": []}
    pending_place = None
    for key_raw, val_raw in ROW_RE.findall(content):
        key = clean(key_raw).rstrip(":?").strip()
        if key == "Images":
            continue
        val = clean(val_raw)
        if key == "Collection":
            rec["collection"] = val
            m = re.search(r"collectionid=(\d+)", val_raw)
            if m:
                rec["collection_id"] = int(m.group(1))
        elif key in ("Transfer place", "Transfer date"):
            # Kept in page order; the card does not pair places with dates reliably.
            rec["transfers"].append({"kind": "place" if key == "Transfer place" else "date", "value": val})
        else:
            norm = {
                "Inventory No.": "inventory",
                "Artist": "artist",
                "Medium": "medium",
                "Title": "title",
                "Description": "description",
                "Literature": "literature",
                "Provenance and Comments": "comments",
                "Archival Sources": "sources",
                "Measurements": "measurements",
                "Restituted": "restituted",
                "Owner": "owner",
                "Repatriated to France": "repatriated_fr",
                "Repatriated to Belgium": "repatriated_be",
                "Repatriated to the Netherlands": "repatriated_nl",
                "Slated for destruction": "slated_destruction",
                "Date": "date",
            }.get(key, key.lower().replace(" ", "_"))
            if val:
                if norm in rec and isinstance(rec[norm], str):
                    rec[norm] += "\n" + val
                else:
                    rec[norm] = val
    for url, label in IMG_RE.findall(content):
        rec["images"].append({"url": url, "source": clean(label)})
    # De-duplicate images (each appears twice in the markup in some layouts)
    seen = set()
    rec["images"] = [im for im in rec["images"] if not (im["url"] in seen or seen.add(im["url"]))]
    _ = pending_place
    return rec


def main() -> None:
    HTML_DIR.mkdir(parents=True, exist_ok=True)
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    ids: list[int] = []
    for rec in meta["items"]:
        if rec[0] == 3:
            m = re.search(r"CardId=(\d+)", rec[4] or "")
            if m:
                ids.append(int(m.group(1)))
    ids = sorted(set(ids))
    done: set[int] = set()
    if OUT.exists():
        for line in OUT.read_text(encoding="utf-8").splitlines():
            if line.strip():
                done.add(json.loads(line)["card_id"])
    todo = [i for i in ids if i not in done]
    print(f"ERR cards: {len(ids)} total, {len(done)} done, {len(todo)} to fetch", flush=True)
    t0 = time.time()
    with OUT.open("a", encoding="utf-8") as f:
        for n, cid in enumerate(todo, 1):
            try:
                rec = parse(cid, fetch(cid))
            except Exception as e:  # keep going; failures are listed at the end
                print(f"  FAIL {cid}: {e}", flush=True)
                continue
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            f.flush()
            if n % 100 == 0:
                rate = n / (time.time() - t0)
                print(f"  {n}/{len(todo)}  ({rate:.2f}/s, ~{(len(todo)-n)/rate/60:.0f} min left)", flush=True)
    print("done", flush=True)


if __name__ == "__main__":
    HTML_DIR.mkdir(parents=True, exist_ok=True)
    if len(sys.argv) > 1 and sys.argv[1] == "--parse-one":
        cid = int(sys.argv[2])
        print(json.dumps(parse(cid, fetch(cid)), ensure_ascii=False, indent=2))
    else:
        main()
