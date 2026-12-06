"""What happened to works after the war, from the Dutch NK collection and the French MNR inventory.

Many Linz and Göring records end with a post-war inventory number: "Nederlands Kunstbezit 1678" or
"NK 1678" for works handed to the Netherlands, "MNR 123" (or "MNR OAR 456", "MNR RFR 9") for works handed
to France and placed in French national museums. This script looks each number up and writes
scripts/postwar_sources.json, which build_postwar.py reads.

  NK:  Collectie Nederland's WO2 database (wo2.collectienederland.nl), through its OAI-PMH endpoint, as the
       site asks automated users to do (its record pages refuse bulk requests). Gives the current
       restitution status, Restitutions Committee cases with date and link, and title and maker for checking.
       It does not give the museum a work is lent to.
  MNR: POP, the French culture ministry's heritage platform (Rose-Valland base), notice pages. Gives the
       museum the work is assigned to, title, maker, size and the Munich Collecting Point number for checking.

Only the fields named below are kept; POP pages also carry the names and emails of staff who edited a
notice, which are not stored. Results are cached by number, so the script can be stopped and run again.

Run (needs network access; about 15 minutes):
  scripts/cache/.venv-atlas/bin/python scripts/fetch_postwar.py
"""

import glob
import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
OUT = ROOT / "scripts" / "postwar_sources.json"
UA = {"User-Agent": "WartimeArtIndex/1.0 (provenance research site; https://www.wartimeartindex.app)"}

NK_RX = re.compile(r"(?:Nederlands? Kunstbezit|\bNK)\s*(\d{1,4})((?:\s*[+/]\s*\d{1,4})*)")
MNR_RX = re.compile(r"\bMNR\s+(?:(OAR|RFR|MNR)\s+)?(\d{1,4})(?:\s+([A-Z])\b)?((?:\s*\+\s*\d{1,4})*)")


def record_texts(r):
    out = [e.get("value") or "" for e in r.get("events") or []]
    out.append(r.get("prov_orig") or "")
    return out


def numbers_in(r):
    """Post-war inventory keys named in a record: "NK1678", "MNR00123", "OAR00456A"."""
    keys = []
    for t in record_texts(r):
        for m in NK_RX.finditer(t):
            for n in [m.group(1)] + re.findall(r"\d{1,4}", m.group(2) or ""):
                keys.append(f"NK{int(n)}")
        for m in MNR_RX.finditer(t):
            prefix = m.group(1) or "MNR"
            for n in [m.group(2)] + re.findall(r"\d{1,4}", m.group(4) or ""):
                keys.append(f"{prefix}{int(n):05d}{m.group(3) or ''}")
    return list(dict.fromkeys(keys))


def get(url, tries=4):
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep(10 * (attempt + 1))
        except Exception:
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"could not fetch {url}")


def first(rx, text):
    m = re.search(rx, text, re.S)
    return re.sub(r"\s+", " ", m.group(1)).strip() if m else ""


def unxml(s):
    return s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'")


def fetch_nk(key):
    x = get(
        "https://wo2.collectienederland.nl/api/oai-pmh?verb=GetRecord&metadataPrefix=edm&identifier=nk_nk_" + key
    )
    if not x or "<nk:objectNumber>" not in x:
        return {"found": False}
    cases = []
    for e in re.findall(r"<nk:TimelineEntry[^>]*>(.*?)</nk:TimelineEntry>", x, re.S):
        if first(r"<nk:timeline_type>([^<]*)", e) == "restitutionCase":
            cases.append(
                {
                    "name": unxml(first(r"<nk:timeline_value[^>]*>([^<]*)", e)),
                    "date": first(r"<nk:timeline_date>([^<]*)", e),
                    "link": unxml(first(r"<nk:timeline_link>([^<]*)", e)),
                }
            )
    return {
        "found": True,
        "number": first(r"<nk:objectNumber>([^<]*)", x),
        "title": unxml(first(r"<nk:recordTitle>([^<]*)", x) or first(r"<dc:title>([^<]*)", x)),
        "maker": unxml(first(r"<nk:creatorName[^>]*>([^<]*)", x)),
        "height": first(r"<nk:heightLength>([^<]*)", x),
        "width": first(r"<nk:width>([^<]*)", x),
        "status": first(r"<nk:currentRestitutionState>([^<]*)", x),
        "cases": [dict(t) for t in dict.fromkeys(tuple(c.items()) for c in cases if c["name"] or c["date"])],
        "url": f"https://wo2.collectienederland.nl/doc/nk/{key}",
    }


MNR_FIELDS = ["REF", "INV", "TITR", "AFFE", "LOCA", "NUMS", "CATE", "STAT", "PAYS", "COM"]
MNR_LISTS = ["AUTR", "DIMS"]


def fetch_mnr(key):
    # A set of parts ("OAR 511 A à F") has one notice under the base number.
    key = re.sub(r"[A-Z]$", "", key) if re.match(r"^[A-Z]{3}\d{5}[A-Z]$", key) else key
    h = get(f"https://pop.culture.gouv.fr/notice/rose-valland/{key}")
    if not h:
        return {"found": False}
    h = h.replace('\\"', '"')
    at = h.find(f'"REF":"{key}"')
    if at < 0:
        return {"found": False}
    seg = h[max(0, at - 8000) : at + 8000]
    out = {"found": True, "url": f"https://pop.culture.gouv.fr/notice/rose-valland/{key}"}
    for f in MNR_FIELDS:
        m = re.search(r'"%s":"((?:[^"\\]|\\.)*)"' % f, seg)
        out[f.lower()] = m.group(1).replace("\\\\", "").replace("\\n", " ").strip() if m else ""
    for f in MNR_LISTS:
        m = re.search(r'"%s":\[([^\]]*)\]' % f, seg)
        out[f.lower()] = re.findall(r'"((?:[^"\\]|\\.)*)"', m.group(1)) if m else []
    # The notice says when and to whom a restituted work was returned, in a summary line ("Restitué le
    # 2 mars 2000") and in its history ("restitué aux ayants droit de Jean Seligmann le 2 mars 2000",
    # "restituée le 7 février 2022 aux ayants droit de Gabrielle Philippson, veuve ...").
    DATE = r"((?:\d{1,2}(?:er)? )?(?:[a-zéû]+ )?\d{4})"
    WHOM = r"(?:aux ayants droit|aux héritiers|à la famille|à ses propriétaires|au propriétaire)(?: (?:de |d'|d’))?\s*([^.;(\\]{2,90}?)"
    d = re.search(r"[Rr]estitu[ée]+s? le " + DATE, h)
    w = re.search(r"restitu[ée]+s? (?:le " + DATE + " )?" + WHOM + r"(?= le \d|,|\.|;| en exécution|$)", h)
    m = d or w
    out["restituted"] = {"date": d.group(1) if d else (w.group(1) or ""), "to": (w.group(2) or "").strip(" ,") if w else ""} if m else None
    v = re.search(r"est volée? le " + DATE, h)
    out["stolen"] = v.group(1) if v else ""
    return out


def main():
    keys = {}
    for f in sorted(glob.glob(str(DATA / "records" / "r*.json"))):
        for r in json.loads(Path(f).read_text()):
            if r:
                for k in numbers_in(r):
                    keys.setdefault(k, []).append(r["idx"])
    nk = sorted(k for k in keys if k.startswith("NK"))
    mnr = sorted(k for k in keys if not k.startswith("NK"))
    print(f"{len(nk)} NK numbers, {len(mnr)} MNR numbers")

    cache = json.loads(OUT.read_text()) if OUT.exists() else {}
    todo = [k for k in nk + mnr if k not in cache]
    print(f"{len(todo)} to fetch")
    for i, k in enumerate(todo):
        try:
            cache[k] = fetch_nk(k) if k.startswith("NK") else fetch_mnr(k)
        except RuntimeError as e:
            print(f"  {k}: {e}")
            continue
        cache[k]["records"] = keys[k]
        if i % 25 == 0:
            OUT.write_text(json.dumps(cache, ensure_ascii=False, indent=1) + "\n")
            print(f"  {i + 1}/{len(todo)} {k}: {cache[k].get('status') or cache[k].get('affe') or ('not found' if not cache[k]['found'] else '')}")
        time.sleep(1.0)
    for k in cache:
        if k in keys:
            cache[k]["records"] = keys[k]
    OUT.write_text(json.dumps(cache, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {len(cache)} entries to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
