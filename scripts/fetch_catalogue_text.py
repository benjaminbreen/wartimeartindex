#!/usr/bin/env python3
"""OCR the text pages of the Heidelberg auction catalogues and extract lot entries.

Heidelberg's HTML pages sit behind a bot check, so this script uses only the public
machine endpoints: the IIIF manifest for each catalogue and the static page images
under diglitData/image/<slug>/2/ (about 1384 px wide, enough for clean OCR).

Phases (each resumable; run them in order):
  manifests   fetch every catalogue's IIIF manifest           -> cache/hd_manifests/<slug>.json
  pages       download + OCR text pages, one request at a time -> cache/hd_ocr/<slug>/<canvas>.txt
              (images are deleted after OCR; only text is kept)
  parse       split OCR text into lot entries                  -> cache/gs_lot_text.jsonl

Usage:
  python3 scripts/fetch_catalogue_text.py manifests
  python3 scripts/fetch_catalogue_text.py pages [--only slug1,slug2] [--limit N] [--annotated-first]
  python3 scripts/fetch_catalogue_text.py parse

Be considerate: the default pace is about one image per second. A full run over all
catalogues is long (many hours); run it in the background and resume as needed.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "public" / "data"
CACHE = APP_DIR / "scripts" / "cache"
MAN_DIR = CACHE / "hd_manifests"
OCR_DIR = CACHE / "hd_ocr"
OUT = CACHE / "gs_lot_text.jsonl"

UA = "WartimeArtIndex/1.0 (academic provenance research; non-commercial)"
DELAY_S = 0.8
PLATE_RE = re.compile(r"(tafel|taf\.|abb|plate|einband|umschlag|vorsatz|spiegel|farbkarte|maßstab|leer|vacat)", re.I)


def get(url: str, binary: bool = False):
    last = None
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            if not binary and data[:15].lower().startswith(b"<!doctype html"):
                raise RuntimeError("got HTML (bot check?)")
            return data if binary else json.loads(data)
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 404:
                raise
            time.sleep(5 * (attempt + 1))
        except Exception as e:  # network hiccups
            last = e
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"{url}: {last}")


def slugs() -> list[tuple[str, int]]:
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    counts: dict[int, int] = {}
    for it in meta["items"]:
        if it[0] == 0:
            counts[it[1]] = counts.get(it[1], 0) + 1
    return [(c[0], counts.get(i, 0)) for i, c in enumerate(meta["cats"])]


def phase_manifests() -> None:
    MAN_DIR.mkdir(parents=True, exist_ok=True)
    todo = [s for s, _ in slugs() if not (MAN_DIR / f"{s}.json").exists()]
    print(f"manifests to fetch: {len(todo)}", flush=True)
    for n, slug in enumerate(todo, 1):
        try:
            mf = get(f"https://digi.ub.uni-heidelberg.de/diglit/iiif/{slug}/manifest.json")
        except Exception as e:
            print(f"  FAIL {slug}: {e}", flush=True)
            continue
        canv = []
        for c in mf.get("sequences", [{}])[0].get("canvases", []):
            res = c["images"][0]["resource"]
            canv.append({"label": str(c.get("label", "")), "img": res["@id"], "id": c["@id"].rsplit("/", 1)[-1]})
        (MAN_DIR / f"{slug}.json").write_text(json.dumps({"slug": slug, "label": mf.get("label", ""),
                                                           "canvases": canv}, ensure_ascii=False))
        time.sleep(DELAY_S)
        if n % 50 == 0:
            print(f"  {n}/{len(todo)}", flush=True)
    total = sum(len(json.loads(p.read_text())["canvases"]) for p in MAN_DIR.glob("*.json"))
    text = sum(sum(1 for c in json.loads(p.read_text())["canvases"] if not PLATE_RE.search(c["label"]))
               for p in MAN_DIR.glob("*.json"))
    print(f"done: {total:,} pages in manifests, {text:,} candidate text pages", flush=True)


def text_pages(slug: str) -> list[dict]:
    mf = json.loads((MAN_DIR / f"{slug}.json").read_text())
    pages = [c for c in mf["canvases"] if not PLATE_RE.search(c["label"])]
    # Skip the cover and the last pages (usually blank, binding or colour charts)
    return pages[1:-1] if len(pages) > 4 else pages


def ocr_image(data: bytes) -> str:
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        tf.write(data)
        tmp = tf.name
    try:
        env = dict(os.environ, OMP_THREAD_LIMIT="1")
        return subprocess.run(["tesseract", tmp, "-", "-l", "deu", "--psm", "4"],
                              capture_output=True, text=True, env=env, timeout=180).stdout
    finally:
        os.unlink(tmp)


def phase_pages(argv: list[str]) -> None:
    only = None
    limit = None
    if "--only" in argv:
        only = set(argv[argv.index("--only") + 1].split(","))
    if "--limit" in argv:
        limit = int(argv[argv.index("--limit") + 1])
    order = slugs()
    if "--annotated-first" in argv:
        meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
        ann = {c[0] for c in meta["cats"] if c[4]}
        order.sort(key=lambda t: (t[0] not in ann, -t[1]))
    else:
        order.sort(key=lambda t: -t[1])
    jobs = []
    for slug, _n in order:
        if only and slug not in only:
            continue
        if not (MAN_DIR / f"{slug}.json").exists():
            continue
        d = OCR_DIR / slug
        for c in text_pages(slug):
            if not (d / f"{c['id']}.txt").exists():
                jobs.append((slug, c))
    if limit:
        jobs = jobs[:limit]
    print(f"text pages to OCR: {len(jobs):,}", flush=True)
    pool = ThreadPoolExecutor(max_workers=6)  # OCR in parallel; downloads stay sequential
    pending = []
    t0 = time.time()
    for n, (slug, c) in enumerate(jobs, 1):
        url = c["img"].replace("/3/", "/2/") if "/3/" in c["img"] else c["img"]
        try:
            data = get(url, binary=True)
        except Exception as e:
            print(f"  FAIL {slug}/{c['id']}: {e}", flush=True)
            continue
        out = OCR_DIR / slug / f"{c['id']}.txt"
        out.parent.mkdir(parents=True, exist_ok=True)

        def work(data=data, out=out, label=c["label"]):
            out.write_text(f"#label {label}\n" + ocr_image(data), encoding="utf-8")

        pending.append(pool.submit(work))
        time.sleep(DELAY_S)
        if n % 200 == 0:
            rate = n / (time.time() - t0)
            print(f"  {n:,}/{len(jobs):,} ({rate:.2f}/s, ~{(len(jobs) - n) / rate / 3600:.1f} h left)", flush=True)
    for f in pending:
        f.result()
    pool.shutdown()
    print("done", flush=True)


# A lot starts a line: its number (OCR sometimes reads 1 as "i"/"l" and 0 as "o"), an optional
# a-c suffix, then either punctuation ("57." / "57,") or a space and a capital letter ("57 Karl Zewy").
LOT_START = re.compile(
    r"^\s*[*+†„\"']?\s*(\d[\dilo]{0,3})\s*([a-c])?(?:\s*[.,]\s+|\s+(?=[A-ZÄÖÜ(„\"]))(\S.*)$"
)
# the library's digitisation stamp at the foot of each page
FOOTER = re.compile(r"digi\.ub|UNIVERSIT[ÄA]TS|BIBLIOTHEK|gef[oö]rdert\s+durch|https?:", re.I)
OCR_DIGITS = str.maketrans({"i": "1", "l": "1", "o": "0"})


def rising_run(cands: list[tuple[int, str, int]]) -> set[int]:
    """Pick which numbered lines are lot starts: the longest run of rising lot numbers in the
    catalogue (stray years, prices and page numbers fall out), split where it jumps by more than
    150 and keeping only stretches of three or more. cands: (number, suffix, line position)."""
    import bisect

    keys = [n * 4 + (" abc".index(sfx) if sfx else 0) for n, sfx, _ in cands]
    tails: list[int] = []  # smallest tail key of a rising run of each length
    tail_at: list[int] = []
    prev = [-1] * len(keys)
    for i, k in enumerate(keys):
        j = bisect.bisect_left(tails, k)
        if j == len(tails):
            tails.append(k)
            tail_at.append(i)
        else:
            tails[j] = k
            tail_at[j] = i
        prev[i] = tail_at[j - 1] if j else -1
    chain: list[int] = []
    i = tail_at[-1] if tail_at else -1
    while i >= 0:
        chain.append(i)
        i = prev[i]
    chain.reverse()
    keep: set[int] = set()
    run: list[int] = []
    for i in chain:
        if run and cands[i][0] - cands[run[-1]][0] > 150:
            if len(run) >= 3:
                keep.update(run)
            run = []
        run.append(i)
    if len(run) >= 3:
        keep.update(run)
    return keep


def phase_parse() -> None:
    n_lots = 0
    with OUT.open("w", encoding="utf-8") as f:
        for d in sorted(OCR_DIR.iterdir()) if OCR_DIR.exists() else []:
            slug = d.name
            # read every line of the catalogue, noting candidate lot starts
            lines_all: list[tuple[str, str, str]] = []  # (page, label, line)
            cands: list[tuple[int, str, int]] = []
            for p in sorted(d.glob("*.txt")):
                lines = p.read_text(encoding="utf-8").splitlines()
                label = lines[0][7:] if lines and lines[0].startswith("#label ") else ""
                first_text = True
                for ln in lines[1:]:
                    ln = ln.rstrip()
                    if not ln.strip() or FOOTER.search(ln):
                        continue
                    m = LOT_START.match(ln)
                    if m:
                        num = int(m.group(1).translate(OCR_DIGITS))
                        # the running head ("6 VERSTEIGERUNG ...") repeats the page number
                        header = first_text and label and str(num) == label.strip()
                        if num > 0 and not header:
                            cands.append((num, m.group(2) or "", len(lines_all)))
                    first_text = False
                    lines_all.append((p.stem, label, ln))
            starts = {cands[i][2]: cands[i] for i in rising_run(cands)}
            entries: dict[str, dict] = {}
            cur = None
            for pos, (page, label, ln) in enumerate(lines_all):
                if pos in starts:
                    num, sfx, _ = starts[pos]
                    m = LOT_START.match(ln)
                    key = f"{num}{sfx}"
                    cur = {"slug": slug, "lot": key, "page": page, "page_label": label, "text": m.group(3).strip()}
                    entries.setdefault(key, cur)
                    continue
                if cur is not None:
                    if re.match(r"^[A-ZÄÖÜ][A-ZÄÖÜ .,\-]{6,}$", ln.strip()):
                        cur = None  # an artist or section heading starts a new block
                        continue
                    if len(cur["text"]) < 1500:
                        cur["text"] += " " + ln.strip()
            for e in entries.values():
                e["text"] = re.sub(r"-\s+(?=[a-zäöüß])", "", re.sub(r"\s+", " ", e["text"])).strip()
                tafel = re.findall(r"(?:Abb\.|Tafel|Taf\.)\s*(\d+[a-z]?)", e["text"])
                e["plates"] = sorted(set(tafel))
                f.write(json.dumps(e, ensure_ascii=False) + "\n")
                n_lots += 1
    print(f"lot entries: {n_lots:,} -> {OUT}", flush=True)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
    elif sys.argv[1] == "manifests":
        phase_manifests()
    elif sys.argv[1] == "pages":
        phase_pages(sys.argv[2:])
    elif sys.argv[1] == "parse":
        phase_parse()
