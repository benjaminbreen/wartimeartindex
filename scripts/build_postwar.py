"""Builds public/data/postwar.json: for records that give a Dutch NK or French MNR number, what the Dutch and
French databases say about the work today. Reads scripts/postwar_sources.json (from fetch_postwar.py).

Each number is the record's own statement, and the page shows the database's title and maker beside it so
readers can compare. The script compares each pair by the Munich Collecting Point number (French notices
give it), the artist's name and the size, and prints the pairs where none agree. Claude (AI) looked at all
81 of these (December 2026): almost all are the same work under a later attribution, or measured
differently. The five in WRONG_NUMBER plainly describe another object; the source record gives that number,
and the page says the number is probably wrong in the source.

Run after build_records.py:
  scripts/cache/.venv-atlas/bin/python scripts/build_postwar.py
"""

import glob
import json
import re
import unicodedata
from difflib import SequenceMatcher
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
SRC = ROOT / "scripts" / "postwar_sources.json"
OUT = DATA / "postwar.json"
OUT_INDEX = DATA / "postwar_index.json"  # record numbers by outcome, for the search page's status filter

FR_MONTHS = {
    "janvier": "January", "février": "February", "mars": "March", "avril": "April", "mai": "May", "juin": "June",
    "juillet": "July", "août": "August", "septembre": "September", "octobre": "October", "novembre": "November",
    "décembre": "December",
}
NK_STATUS = {
    "Geen verzoek": "none",
    "Afgewezen verzoek": "rejected",
    "Lopend verzoek": "pending",
    "Gerestitueerd": "restituted",
}
FR_CATEGORY = {
    "Oeuvre assurément spoliée.": "certainly looted",
    "Oeuvre probablement spoliée, en l'état des recherches actuelles.": "probably looted, as far as is known",
    "Oeuvre probablement non spoliée, en l'état des recherches actuelles.": "probably not looted, as far as is known",
    "Oeuvre dont l'historique est incomplet entre 1933 et 1945, en l'état des recherches actuelles.": "history between 1933 and 1945 incomplete",
}


# (record, number) pairs where the database describes a different object. Checked by eye; see above.
WRONG_NUMBER = {
    (31200, "NK1476"),  # a portrait of Esther de Bary, on a record of two wild men holding a coat of arms
    (31405, "NK2756"),  # a piece of furniture, on a landscape; the record itself marks the number "(?)"
    (31475, "NK2771"),  # a flower still life, on a Raffaelli coast view
    (31486, "NK2122"),  # the coronation of Maria de' Medici, on a Saint Mary Magdalene
    (30290, "NK2589"),  # an allegory of transience, on a Koekkoek forest landscape
}


def fr_date(s):
    s = (s or "").strip()
    for fr, en in FR_MONTHS.items():
        s = re.sub(rf"\b{fr}\b", en, s)
    return re.sub(r"^1er ", "1 ", s)


def iso_date(s):
    m = re.match(r"(\d{4})-(\d\d)-(\d\d)$", s or "")
    if not m:
        return s or ""
    d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    return f"{d.day} {d.strftime('%B')} {d.year}"


def fold(s):
    return unicodedata.normalize("NFD", s or "").encode("ascii", "ignore").decode().lower()


def name_words(s):
    """Name words, spelled so that Dutch, German and French forms agree (Fijt/Fyt, Dijk/Dijck, Neeffs/Neefs)."""
    stop = {"anonym", "onbekend", "anonyme", "schule", "ecole", "nach", "werkstatt", "umkreis", "apres", "attribue",
            "van", "von", "der", "den", "ter", "het", "des", "del", "della", "the", "und", "and", "jhrdt", "jahrhundert"}
    t = fold(s).replace("ij", "y").replace("ck", "k").replace("th", "t").replace("ae", "a").replace("ue", "u")
    t = re.sub(r"(.)\1", r"\1", t)
    return {w for w in re.findall(r"[a-z]{3,}", t)} - stop


def names_agree(a, b):
    wa, wb = name_words(a), name_words(b)
    if wa & wb:
        return True
    return any(SequenceMatcher(None, x, y).ratio() >= 0.8 for x in wa for y in wb if len(x) >= 4 and len(y) >= 4)


def sizes(s):
    v = [float(x.replace(",", ".")) for x in re.findall(r"\d+(?:[.,]\d+)?", s or "")]
    return v[:2] if len(v) >= 2 else None


def same_size(a, b):
    if not a or not b:
        return False
    d1 = abs(a[0] - b[0]) / max(a[0], b[0]) + abs(a[1] - b[1]) / max(a[1], b[1])
    d2 = abs(a[0] - b[1]) / max(a[0], b[1]) + abs(a[1] - b[0]) / max(a[1], b[0])
    return min(d1, d2) < 0.1


def ccp_numbers(rec):
    return {re.sub(r"\s", "", v) for k, v in rec.get("ids") or [] if "Central Collecting Point" in k}


def nk_entry(key, v, rec):
    nk_size = sizes(f"{v.get('height')} {v.get('width')}")
    # Flag only on evidence: a named maker who is not the record's artist, and no matching size.
    known_maker = fold(v["maker"]) not in ("onbekend", "")
    agrees = (not known_maker and not nk_size) or names_agree(v["maker"], rec.get("artist")) or same_size(nk_size, sizes(rec.get("dims")))
    return {
        "k": "NK",
        "no": re.sub(r"^NK", "NK ", key),
        "title": v["title"],
        "maker": v["maker"] if fold(v["maker"]) != "onbekend" else "",
        "status": NK_STATUS.get(v["status"], ""),
        "cases": [[c["name"], iso_date(c["date"]), c["link"]] for c in v["cases"] if c["name"]],
        "url": v["url"],
        "check": not agrees,
    }


def mnr_entry(key, v, rec):
    pop_ccp = set(re.findall(r"\d+(?:/\d+)?", v.get("nums") or ""))
    ours = ccp_numbers(rec)
    m_size = [float(x.replace(",", ".")) * 100 for x in re.findall(r"\d+,\d+", " ".join(v.get("dims") or []))]
    agrees = (
        bool(ours & pop_ccp)
        or names_agree(" ".join(v.get("autr") or []), rec.get("artist"))
        or same_size(m_size[:2] if len(m_size) >= 2 else None, sizes(rec.get("dims")))
    )
    restituted = v.get("restituted")
    museum = re.sub(r"\s*;\s*", ", ", v.get("loca") or "").strip(", ")
    museum = museum[:1].upper() + museum[1:]
    return {
        "k": "MNR",
        "no": re.sub(r"^([A-Z]{3})0*(\d+)([A-Z]?)$", lambda m: f"{m.group(1)} {m.group(2)}{(' ' + m.group(3)) if m.group(3) else ''}", key),
        "title": v.get("titr") or "",
        "maker": "; ".join(v.get("autr") or []),
        "museum": "" if restituted else museum,
        "place": "" if restituted else (v.get("com") or ""),
        "category": FR_CATEGORY.get(v.get("cate") or "", ""),
        "restituted": [fr_date(restituted["date"]), restituted.get("to") or ""] if restituted else None,
        "stolen": fr_date(v.get("stolen") or ""),
        "url": v["url"],
        "check": not agrees,
    }


def main():
    src = json.loads(SRC.read_text())
    recs = {}
    for f in sorted(glob.glob(str(DATA / "records" / "r*.json"))):
        for r in json.loads(Path(f).read_text()):
            if r:
                recs[r["idx"]] = r
    out = {}
    n_differs = 0
    for key, v in src.items():
        if not v.get("found"):
            continue
        for i in v.get("records", []):
            rec = recs.get(i)
            if not rec:
                continue
            e = nk_entry(key, v, rec) if key.startswith("NK") else mnr_entry(key, v, rec)
            n_differs += e.pop("check")
            e["wrong"] = (i, key) in WRONG_NUMBER
            out.setdefault(str(i), []).append(e)
    by = {}
    for i, es in out.items():
        e = next((x for x in es if not x["wrong"]), None)
        if not e:
            continue
        if e["k"] == "NK":
            code = f"nk_{e['status']}" if e["status"] else ""
        else:
            code = "mnr_restituted" if e["restituted"] else "mnr_stolen" if e["stolen"] else "mnr_museum"
        if code:
            by.setdefault(code, []).append(int(i))
    OUT_INDEX.write_text(json.dumps({k: sorted(v) for k, v in sorted(by.items())}, separators=(",", ":")))
    OUT.write_text(json.dumps({"records": dict(sorted(out.items(), key=lambda x: int(x[0])))}, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {sum(len(x) for x in out.values())} entries on {len(out)} records to {OUT.relative_to(ROOT)}; {n_differs} to check by eye, {len(WRONG_NUMBER)} marked as a wrong number")


if __name__ == "__main__":
    main()
