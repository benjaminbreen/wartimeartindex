"""Find photographs in different sources that look like the same object.

Reads the image embeddings and record shards in public/data and writes public/data/matches.json.

Method
  For every pair of sources (auction lots, Linz, Göring, ERR, Wikimedia) each photograph is compared with
  every photograph in the other source. A pair is a candidate when one is the other's closest match.
  Raw similarity is high for all small grey catalogue photographs, so three further measures are used:
    csls    similarity minus the average of each photograph's ten closest matches in the other source
            (high when the pair stands out from the crowd, not just from each other);
    mutual  each is the other's closest match;
    margin  similarity minus the next-best match.
  Text checks between the two records then confirm or weaken a pair:
    size    both records give dimensions and they agree within 4% (either orientation);
    title   the titles share most of their significant words;
    artist  a surname from one record appears in the other;
    house   a Linz or Göring provenance names the auction house that sold the lot (before 1945).
  The thresholds were set by checking contact sheets of pairs by eye.

Review
  Every pair the rule proposed, and every rejected candidate scoring 0.92 or more, was then checked by eye from
  the thumbnails (scripts/match_review.tsv). The verdict decides the pair's label: same object, copy or version,
  or unclear; pairs judged different are left out. Pairs not in the review file are shown as unclear.

Run
  scripts/cache/.venv-atlas/bin/python scripts/build_matches.py
"""

import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
OUT = DATA / "matches.json"
K = 10

REVIEW = ROOT / "scripts" / "match_review.tsv"
TIERS = {"same": 1, "unclear": 2, "version": 3}

SIZE = 1
TITLE = 2
ARTIST = 4
HOUSE = 8

# Not artworks: letters, manuscripts and other documents look alike to the image model.
DOC_TAGS = re.compile(r"\b(letter|manuscript|poem|document|typescript|handwrit|autograph|certificate|page of text)\b", re.I)


def fold(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9 ]+", " ", s)


STOP = set(
    """
    und der die das des dem den mit von vom zum zur bei auf aus nach einem einer eines eine ein
    the and with from of in on at a an la le les du de des et van von den der het een
    bildnis portrat portraet portrait damenbildnis herrenbildnis landschaft landscape stillleben still life
    gemalde gemaelde painting oel leinwand holz canvas wood panel figur figure figuren figures
    mann frau junge junger junges alter alte old young man woman lady dame herr
    nach unbekannt unknown anonym anonymous meister master schule school werkstatt workshop umkreis circle
    art kunst deutsch deutscher niederlandisch niederlaendisch flamisch franzosisch italienisch hollandisch
    german dutch flemish french italian netherlandish jhdt jhrdt jahrhundert century
    """.split()
)


def words(s):
    return {w for w in fold(s).split() if len(w) >= 4 and w not in STOP and not w.isdigit()}


def surnames(rec):
    """Likely surnames for the artist of a record."""
    out = set()
    a = rec.get("artist") or ""
    if a:
        # "Böcklin, Arnold (1827-1901)" -> böcklin; ERR "1665, Job Berck-Heyde; 1630 Haarlem" -> berck heyde
        a = re.sub(r"\(.*?\)", " ", a)
        parts = [p for p in re.split(r"[;,]", a) if re.search(r"[A-Za-zÀ-ÿ]{3}", p)]
        if parts:
            head = parts[0] if "," in a and not re.match(r"\s*\d", a) else max(parts, key=len)
            ws = [w for w in fold(head).split() if len(w) >= 4 and w not in STOP]
            if ws:
                out.add(ws[0] if "," in a and not re.match(r"\s*\d", a) else ws[-1])
    if rec.get("src") == 0:
        cap = rec.get("caption") or ""
        ws = [w for w in fold(cap.split(".")[0]).split() if len(w) >= 4 and w not in STOP]
        if 1 <= len(ws) <= 4:
            out.add(ws[-1])
        t = (rec.get("ai") or {}).get("title_en") or ""
        if "—" in t:
            ws = [w for w in fold(t.split("—")[0]).split() if len(w) >= 4 and w not in STOP]
            if ws:
                out.add(ws[-1])
    return out


def text_blob(rec):
    lt = (rec.get("lot_text") or {}).get("text") or ""
    ai = rec.get("ai") or {}
    return fold(" ".join([rec.get("artist") or "", rec.get("caption") or "", rec.get("title_orig") or "", lt, ai.get("title_en") or ""]))


def title_words(rec):
    if rec.get("src") == 0:
        cap = rec.get("caption") or ""
        lt = (rec.get("lot_text") or {}).get("text") or ""
        # The catalogue entry's first sentence is usually the title.
        first = re.split(r"(?<=[a-zäöü])\.\s", lt, maxsplit=1)[0] if lt else ""
        return words(cap) | words(first[:120])
    w = words(rec.get("title_orig") or "")
    t = rec.get("title_en_mt") or ""
    if "—" in t:
        w |= words(t.split("—", 1)[1])
    return w


DIM = re.compile(r"(\d+(?:[.,]\d+)?)\s*[x×X]\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)?")


def dims(rec):
    s = rec.get("dims") or ""
    if not s and rec.get("src") == 0:
        s = (rec.get("lot_text") or {}).get("text") or ""
    m = DIM.search(s)
    if not m:
        return None
    a, b = (float(v.replace(",", ".")) for v in m.group(1, 2))
    if m.group(3) == "mm":
        a, b = a / 10, b / 10
    if a < 3 or b < 3:
        return None
    return tuple(sorted((a, b)))


def same_size(da, db):
    if not da or not db:
        return False
    return all(abs(x - y) <= max(1.0, 0.04 * max(x, y)) for x, y in zip(da, db))


HOUSES = [
    "weinmuller", "lempertz", "helbing", "dorotheum", "lepke", "graupe", "kende", "fischer", "hahn",
    "achenbach", "bollag", "wimmer", "mandelbaum", "bohler", "ettle", "commeter", "harms", "creutzer",
    "hartmann", "neupert", "gluckselig", "gilhofer", "kundig", "lange", "boerner", "perl", "spik",
    "winkel", "rheinlander", "zinckgraf", "kunstauktionshaus", "kunstversteigerungshaus",
]


def house_key(name):
    f = fold(name)
    return {h for h in HOUSES if re.search(rf"\b{h}\b", f)} - {"kunstauktionshaus", "kunstversteigerungshaus"}


def prov_houses(rec):
    """Auction houses named in a DHM provenance before the post-war part ("Verbleib")."""
    p = rec.get("prov_orig") or ""
    p = re.split(r"Verbleib", p)[0]
    return house_key(p)


def load_review():
    """Verdicts from checking pairs by eye: {(a, b): same | version | unclear | different}."""
    out = {}
    if REVIEW.exists():
        for line in REVIEW.read_text().splitlines():
            if not line.strip() or line.startswith("#"):
                continue
            a, b, v = line.split("\t")[:3]  # an optional fourth column holds a note
            out[(min(int(a), int(b)), max(int(a), int(b)))] = v.strip()
    return out


def main():
    man = json.loads((DATA / "manifest.json").read_text())
    sc = np.fromfile(DATA / "scales.f32", dtype="<f4")
    x = np.concatenate(
        [np.fromfile(DATA / s["file"], dtype=np.int8).reshape(s["rows"], 768).astype(np.float32) for s in man["emb_shards"]]
    )
    x = x / 127.0 * sc[:, None]
    x /= np.linalg.norm(x, axis=1, keepdims=True) + 1e-8
    lab = json.loads((DATA / "labels.json").read_text())["items"]
    items = json.loads((DATA / "items.json").read_text())["items"]
    src = np.array([it[0] for it in items])

    recs = {}
    for f in sorted((DATA / "records").glob("r*.json")):
        for r in json.loads(f.read_text()):
            recs[r["idx"]] = r

    def eligible(i):
        if lab[i][3] & (8 | 16):
            return False
        r = recs.get(i) or {}
        ai = r.get("ai") or {}
        if ai.get("kind") == "no_artwork_placeholder":
            return False
        # Paintings keep their place even when a tag mentions a letter (e.g. "The Letter of Uriah").
        if ai.get("kind") != "painting" and DOC_TAGS.search(" ".join(ai.get("tags") or [])):
            return False
        return True

    ok = np.array([eligible(i) for i in range(len(items))])
    groups = {g: np.where((src == g) & ok)[0] for g in range(5)}

    cand = []
    for a in range(5):
        for b in range(a + 1, 5):
            A, B = groups[a], groups[b]
            if not len(A) or not len(B):
                continue
            S = x[A] @ x[B].T
            rowtop = np.sort(np.partition(S, -K, axis=1)[:, -K:], axis=1)
            coltop = np.sort(np.partition(S, -K, axis=0)[-K:, :], axis=0)
            rA, rB = rowtop.mean(1), coltop.mean(0)
            rbest, cbest = S.argmax(1), S.argmax(0)
            pairs = {(i, int(rbest[i])) for i in range(len(A))} | {(int(cbest[j]), j) for j in range(len(B))}
            for i, j in pairs:
                s = float(S[i, j])
                if s < 0.85:
                    continue
                mutual = rbest[i] == j and cbest[j] == i
                margin = min(s - rowtop[i, -2], s - coltop[-2, j]) if mutual else 0.0
                cand.append((int(A[i]), int(B[j]), s, float(2 * s - rA[i] - rB[j]), bool(mutual), float(margin)))
            print(f"sources {a}-{b}: {len(A)} × {len(B)}, {len(pairs)} candidates", flush=True)

    review = load_review()
    # Pairs checked by eye that the rule above did not propose: found another way, for example by the
    # point-by-point image matching in the pilot workspace (noted in the review file). Kept with their verdict.
    proposed = {(min(a, b), max(a, b)) for a, b, *_ in cand}
    for (a, b), v in review.items():
        if v != "different" and (a, b) not in proposed:
            cand.append((a, b, float(x[a] @ x[b]), 0.0, False, 0.0))
    out = []
    for ia, ib, s, c, mu, m in cand:
        ra, rb = recs[ia], recs[ib]
        cues = 0
        if same_size(dims(ra), dims(rb)):
            cues |= SIZE
        ta, tb = title_words(ra), title_words(rb)
        shared = ta & tb
        if len(shared) >= 2 or (shared and len(shared) >= 0.6 * min(len(ta), len(tb))):
            cues |= TITLE
        na, nb = surnames(ra), surnames(rb)
        ba, bb = text_blob(ra), text_blob(rb)
        if any(re.search(rf"\b{re.escape(n)}\b", bb) for n in na) or any(re.search(rf"\b{re.escape(n)}\b", ba) for n in nb):
            cues |= ARTIST
        for lot, dhm in ((ra, rb), (rb, ra)):
            if lot.get("src") == 0 and dhm.get("src") in (1, 2):
                if house_key((lot.get("sale") or {}).get("house") or "") & prov_houses(dhm):
                    cues |= HOUSE

        da, db = dims(ra), dims(rb)
        # Both records give a size and the sizes differ: usually a second version or a copy.
        size_clash = bool(da and db) and not (cues & SIZE) and any(abs(p - q) > 0.15 * max(p, q) for p, q in zip(da, db))
        confirmed = bool(cues & SIZE) or (cues & TITLE and cues & (ARTIST | HOUSE)) or (cues & HOUSE and cues & ARTIST)
        visual_strong = s >= 0.95 and c >= 0.12
        visual_ok = (
            visual_strong
            or (mu and s >= 0.92 and (m >= 0.03 or c >= 0.2))
            or (mu and s >= 0.88 and (m >= 0.05 or c >= 0.22))
        )
        # Below 0.93 about half the visual-only pairs were wrong (ship scenes, church interiors,
        # versions by the same painter), so they need a text check or a clear margin.
        if visual_ok and s < 0.93 and not cues and m < 0.07:
            visual_ok = False
        # Pairs the image model is less sure of, kept when the records agree.
        text_ok = mu and s >= 0.85 and c >= 0.1 and confirmed
        verdict = review.get((min(ia, ib), max(ia, ib)))
        if verdict:
            # A pair checked by eye: its verdict decides, whatever the rule says.
            if verdict != "different":
                out.append((ia, ib, s, c, m, cues, TIERS[verdict]))
            continue
        if size_clash and s < 0.95:
            continue
        if not (visual_ok or text_ok):
            continue
        # A shared artist or title alone does not settle it: painters repeated their compositions.
        strong = not size_clash and (
            visual_strong
            or (visual_ok and cues & SIZE and s >= 0.86)
            or (visual_ok and confirmed and s >= 0.92)
            or (visual_ok and bin(cues).count("1") >= 3)
            or (mu and s >= 0.85 and cues & SIZE and cues & (TITLE | ARTIST))
        )
        # Weak pairs resting on a shared name only were wrong more often than right.
        if not strong and s < 0.9 and not cues & (SIZE | HOUSE) and m < 0.05:
            continue
        # Not yet checked by eye (for example after new records are added): shown as unclear.
        out.append((ia, ib, s, c, m, cues, TIERS["unclear"]))

    # Keep one row per pair, best score first.
    seen = {}
    for row in sorted(out, key=lambda r: -r[2]):
        seen.setdefault((min(row[0], row[1]), max(row[0], row[1])), row)
    rows = sorted(seen.values(), key=lambda r: (r[6], -r[2]))

    # Groups: photographs joined by any pair (the same object in more than two records).
    parent = {}

    def find(u):
        parent.setdefault(u, u)
        while parent[u] != u:
            parent[u] = parent[parent[u]]
            u = parent[u]
        return u

    for ia, ib, *_ in rows:
        parent[find(ia)] = find(ib)
    comp = defaultdict(list)
    for i in parent:
        comp[find(i)].append(i)

    used = sorted({i for r in rows for i in r[:2]})

    def year(r):
        if r.get("src") == 0:
            return (r.get("sale") or {}).get("year") or ""
        return ""

    payload = {
        "note": "Pairs of photographs in different sources that look like the same object. Leads to check, not identifications.",
        "cues": {"size": SIZE, "title": TITLE, "artist": ARTIST, "house": HOUSE},
        "fields": ["a", "b", "score", "tier", "cues"],
        "tiers": {"1": "same object", "2": "unclear", "3": "copy or version"},
        "pairs": [[ia, ib, round(s * 1000), tier, cues] for ia, ib, s, c, m, cues, tier in rows],
        "items": {str(i): [lab[i][0], lab[i][1], int(src[i]), year(recs[i])] for i in used},
    }
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))

    n1 = sum(r[6] == 1 for r in rows)
    n3 = sum(r[6] == 3 for r in rows)
    unreviewed = sum((min(r[0], r[1]), max(r[0], r[1])) not in review for r in rows)
    by = defaultdict(int)
    for ia, ib, *_ in rows:
        by[tuple(sorted((int(src[ia]), int(src[ib]))))] += 1
    sizes = defaultdict(int)
    for v in comp.values():
        sizes[len(v)] += 1
    print(f"{len(rows)} pairs among {len(used)} photographs: {n1} same object, {len(rows) - n1 - n3} unclear, {n3} copy or version")
    print(f"{unreviewed} pairs not yet checked by eye (add them to {REVIEW.relative_to(ROOT)})")
    print("by source pair:", dict(sorted(by.items())))
    print("group sizes:", dict(sorted(sizes.items())))
    cb = defaultdict(int)
    for r in rows:
        for k, v in payload["cues"].items():
            if r[5] & v:
                cb[k] += 1
    print("cues:", dict(cb))
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
