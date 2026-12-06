"""Builds public/data/museum_matches.json and small museum photographs in public/data/museum/ for the
Museum matches page (/museums).

Reads scripts/museum_candidates.json (collect_museum_matches.py: pairs found by image matching in the pilot
workspace) and scripts/museum_review.tsv (each pair checked by eye). Only pairs judged the same painting are
kept; museum entries that record a war loss rather than a holding are left out. Museum photographs are copied from the pilot's downloads at 320 pixels, with a credit and a link to the
museum's own record.

For each pair the script also notes whether the index record already names the museum (for example a Linz
record whose post-war note says the work is now in the Rijksmuseum), so readers can see which links are new.

Run after build_records.py:
  scripts/cache/.venv-atlas/bin/python scripts/build_museum_matches.py
"""

import json
import re
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
CAND = ROOT / "scripts" / "museum_candidates.json"
REVIEW = ROOT / "scripts" / "museum_review.tsv"
OUT = DATA / "museum_matches.json"
IMG_DIR = DATA / "museum"
SIZE = 320

# Museum names as shown, and words that show a record already names the museum.
MUSEUMS = [
    (r"^Bavarian State Paintings", "Bavarian State Painting Collections, Munich", r"Bayerische Staatsgem|Pinakothek|Staatsgemäldesammlung"),
    (r"^Dutch Stichting NK", "Dutch national collection (NK collection)", r"Nederlands Kunstbezit|\bNK\s*\d"),
    (r"^Dutch RCE", "Cultural Heritage Agency of the Netherlands (RCE)", r"Rijksdienst|\bRCE\b|Nederlands Kunstbezit|\bNK\s*\d"),
    (r"^French MNR", "French national museums (MNR)", r"\bMNR\b|\bOAR\b|Louvre"),
    (r"^Rijksmuseum", "Rijksmuseum, Amsterdam", r"Rijksmuseum"),
    (r"^Metropolitan Museum", "Metropolitan Museum of Art, New York", r"Metropolitan"),
    (r"^National Gallery of Art", "National Gallery of Art, Washington", r"National Gallery of Art"),
    (r"^Harvard Art Museums", "Harvard Art Museums, Cambridge (Mass.)", r"Harvard|Fogg|Busch-Reisinger"),
    (r"^Cleveland", "Cleveland Museum of Art", r"Cleveland"),
    (r"^Minneapolis", "Minneapolis Institute of Art", r"Minneapolis"),
    (r"^J\. Paul Getty", "J. Paul Getty Museum, Los Angeles", r"Getty"),
    (r"^Kunsthaus Z", "Kunsthaus Zürich", r"Kunsthaus Z|Bührle|Buehrle"),
    (r"^Kunstmuseum Basel", "Kunstmuseum Basel", r"Basel"),
    (r"^Gemäldegalerie", "Gemäldegalerie, Berlin", r"Gemäldegalerie|Kaiser-Friedrich"),
    (r"^Nationalgalerie", "Nationalgalerie, Berlin", r"Nationalgalerie"),
    (r"^Statens Museum", "Statens Museum for Kunst, Copenhagen", r"Statens Museum|Kopenhagen|Copenhagen"),
    (r"^Museum of Fine Arts, Boston", "Museum of Fine Arts, Boston", r"Museum of Fine Arts|Boston"),
    (r"^Art Institute of Chicago", "Art Institute of Chicago", r"Art Institute|Chicago"),
    (r"^Detroit", "Detroit Institute of Arts", r"Detroit"),
    (r"^Toledo", "Toledo Museum of Art", r"Toledo"),
    (r"^Princeton", "Princeton University Art Museum", r"Princeton"),
    (r"^Norton Simon", "Norton Simon Museum, Pasadena", r"Norton Simon"),
    (r"^John and Mable Ringling", "John and Mable Ringling Museum of Art, Sarasota", r"Ringling"),
    (r"^Kunsthalle Bremen", "Kunsthalle Bremen", r"Bremen"),
    (r"^Museum Heylshof", "Museum Heylshof, Worms", r"Heylshof"),
]


def museum(raw):
    for rx, name, named in MUSEUMS:
        if re.search(rx, raw):
            return name, named
    return raw, re.escape(raw.split(",")[0])


def clean_inv(inv, inst):
    inv = (inv or "").strip()
    if inst.startswith("Dutch national"):
        m = re.search(r"NK\s*(\d+)", inv) or re.search(r"(\d+)", inv)
        return f"NK {m.group(1)}" if m else inv
    if inst.startswith("French national") and re.fullmatch(r"\d+", inv):
        return f"MNR {inv}"
    return inv


def clean_title(title, inv):
    t = (title or "").strip()
    if t.startswith("http") or t.startswith("File:"):
        return ""
    if inv and t.startswith(inv):
        t = t[len(inv):].lstrip(" -–")
    t = re.sub(r"^(NK|MNR)\s*\d+\s*-\s*", "", t)
    if len(t) > 70 and " (" in t:  # museum-digital titles list alternative titles in brackets
        t = t.split(" (")[0]
    return t


def split_artist(title, artist):
    """Museum titles often read "Artist - Title"; keep the title alone when the artist is given."""
    if " - " in title:
        a, t = title.split(" - ", 1)
        return (artist or a).strip(), t.strip()
    return (artist or "").strip(), title


def record_text(r):
    parts = [r.get("prov_orig") or "", r.get("prov_en_mt") or ""]
    parts += [e.get("value") or "" for e in r.get("events") or []]
    parts.append(json.dumps(r.get("status") or {}, ensure_ascii=False))
    return " ".join(parts)


def load_review():
    out = {}
    for line in REVIEW.read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            f = line.split("\t")
            out[(int(f[0]), f[1])] = f[2]
    return out


def main():
    cand = json.loads(CAND.read_text())["museum"]
    review = load_review()
    lab = json.loads((DATA / "labels.json").read_text())["items"]
    items = json.loads((DATA / "items.json").read_text())["items"]
    recs = {}
    for f in sorted((DATA / "records").glob("r*.json")):
        for r in json.loads(f.read_text()):
            if r:
                recs[int(r["idx"])] = r

    IMG_DIR.mkdir(exist_ok=True)
    objects = {}  # one entry per museum object, with every record that shows it
    skipped = {}
    for e in cand:
        v = review.get((e["idx"], e["museum_id"]))
        if v != "same":
            skipped[v or "not reviewed"] = skipped.get(v or "not reviewed", 0) + 1
            continue
        inst, named_rx = museum(e["institution"])
        inv = clean_inv(e["inv"], inst)
        artist, title = split_artist(clean_title(e["title"], e["inv"]), e.get("artist"))
        key = f"{inst}|{inv or title}"
        o = objects.get(key)
        if not o:
            fname = re.sub(r"[^A-Za-z0-9_-]+", "_", e["museum_id"])[:80] + ".webp"
            dest = IMG_DIR / fname
            if not dest.exists():
                im = Image.open(e["image_path"]).convert("RGB")
                im.thumbnail((SIZE, SIZE))
                im.save(dest, "WEBP", quality=78)
            host = re.sub(r"^https?://(www\.)?", "", e["page_url"]).split("/")[0]
            o = objects[key] = {
                "museum": inst,
                "inv": inv,
                "title": title,
                "artist": artist,
                "date": e.get("date") if not re.match(r"^\d{4}-\d\d-\d\d", e.get("date") or "") else e["date"][:4],
                "url": e["page_url"],
                "via": "Wikidata" if "wikidata.org" in host else "",
                "img": fname,
                "records": [],
            }
        if any(r[0] == e["idx"] for r in o["records"]):
            continue
        rec = recs.get(e["idx"]) or {}
        named = bool(re.search(named_rx, record_text(rec), re.I))
        # [record, source, title, subtitle, matched points, record already names the museum]
        o["records"].append([e["idx"], items[e["idx"]][0], lab[e["idx"]][0], lab[e["idx"]][1], e["inliers"], int(named)])

    rows = sorted(objects.values(), key=lambda o: (-max(r[4] for r in o["records"]), o["museum"]))
    for o in rows:
        o["records"].sort(key=lambda r: (r[1], r[0]))
    used = {o["img"] for o in rows}
    for p in IMG_DIR.glob("*.webp"):
        if p.name not in used:
            p.unlink()
    payload = {
        "note": "Records in this index matched by image to paintings in museum and state collections. Each pair checked by eye.",
        "fields": ["record", "source", "title", "sub", "points", "named"],
        "objects": rows,
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    n_rec = len({r[0] for o in rows for r in o["records"]})
    n_new = sum(1 for o in rows for r in o["records"] if not r[5])
    print(f"{len(rows)} museum objects, {n_rec} records ({n_new} pairs whose record does not name the museum); left out: {skipped}")
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB) and {len(used)} photographs in {IMG_DIR.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
