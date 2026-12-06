"""Pages for people, dealers, collections and auction houses: every record that names them.

Reads the record shards in public/data/records and the list of names in scripts/names_list.py, and writes
  public/data/names/index.json     one row per name: id, name, kind, place, record count, counts by source
  public/data/names/<id>.json      the name's records, with the role it plays in each and the text as written
  public/data/names/by_record.json for each record, the names that have a page

Where a name is found
  Linz and Göring records   each provenance step (previous owner, acquired from, forced sale, confiscation,
                            after 1945 and so on); the step's label is the role. Phrases recording someone's
                            post-war testimony ("Aussage Almas vom ...") are not counted as a mention.
  ERR records               the owner on the card ("Owner") and the ERR collection name and code ("Collection")
  Auction photographs       the auction house ("Auction house") and, for names with a title pattern, the
                            catalogue title ("Named in the catalogue title")

Run
  scripts/cache/.venv-atlas/bin/python scripts/build_names.py
"""

import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
OUT = DATA / "names"
POSTWAR = DATA / "postwar.json"  # NK and MNR outcomes, from build_postwar.py (run that first)
IMAGES = ROOT / "scripts" / "name_images.json"  # portraits and logos from Wikimedia Commons, by name id
sys.path.insert(0, str(ROOT / "scripts"))
from names_list import NAMES  # noqa: E402

ROLE_ORDER = [
    "Previous owner",
    "Confiscation",
    "Forced sale",
    "Acquired from",
    "Owner",
    "Collection",
    "Auction house",
    "Named in the catalogue title",
    "After 1945",
    "Restitution",
    "Last known location",
    "Today",
]
# "Aussage Almas vom 12.3.1949" or "Auskunft Brüschwiler": a person giving testimony after the war, not an
# owner or seller. Such phrases are removed before matching.
TESTIMONY = re.compile(r"\(?\s*(?:lt\.\s*)?(?:Aussage|Auskunft)\b[^;)]*\)?", re.I)
YEAR = re.compile(r"\b(19[0-6]\d|18\d\d)\b")


def slug_ok(s):
    return re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", s) is not None


def compile_names():
    out = []
    seen = set()
    for n in NAMES:
        assert slug_ok(n["id"]) and n["id"] not in seen, n["id"]
        seen.add(n["id"])
        out.append(
            {
                **n,
                "rx": re.compile(n["match"], re.I),
                "not_rx": re.compile(n["not"], re.I) if n.get("not") else None,
                "house_rx": re.compile(n["house"], re.I) if n.get("house") else None,
                "title_rx": re.compile(n["title"], re.I) if n.get("title") else None,
            }
        )
    return out


def hits(n, text):
    return bool(text) and n["rx"].search(text) and not (n["not_rx"] and n["not_rx"].search(text))


# Capitalised words that come before a name in the records but are not part of it (German nouns, titles).
NOT_NAME_WORDS = {
    "Geschenk", "Ministeramt", "Hoflieferant", "Anteil", "Nachlass", "Dienststelle", "Dienstelle", "Anweisung",
    "Privatbesitz", "Adjutantur", "Botschaft", "Division", "Restaurator", "Erben", "Succession", "An", "Frau",
    "Mme", "Madame", "Wwe", "Auktion", "Geheimrat", "Kauf", "Tausch", "Ankauf", "Erworben",
    "Aus", "Von", "Bei", "Durch", "Über", "Belgisch", "Consorts", "Fam", "Herr", "Herrn", "Reichsmarschall",
    "Ministerpräsident", "Sonderauftrag", "Führerbau", "Kunstsammlung", "Gemälde", "Vorm",
}


# Post-war outcomes, in the order shown on name pages.
OUTCOMES = ["nk-none", "nk-rejected", "nk-pending", "nk-restituted", "mnr-museum", "mnr-restituted", "mnr-stolen"]


def spans(rx, *texts, pair=False):
    """The text each match covers, widened to whole words, for linking the name where a record card shows it."""
    out = set()
    for t in texts:
        for m in rx.finditer(t or ""):
            a, b = m.start(), m.end()
            while a > 0 and t[a - 1].isalnum():
                a -= 1
            while b < len(t) and t[b].isalnum():
                b += 1
            # Take in the given names before a surname ("Walter Andreas Hofer", "Nathan und Benjamin Katz"):
            # up to four capitalised words, and "und"/"and"/"&" only for names that are a pair, since elsewhere
            # it joins a place or a second person ("Düsseldorf und Karl Haberstock").
            start = a
            for _ in range(4):
                m2 = re.search(r"(?:^|(?<=\s))(\S+) $", t[:a])
                if not m2:
                    break
                word = m2.group(1)
                if word in ("und", "and", "&") and pair:
                    m3 = re.search(r"(?:^|(?<=\s))(\S+) $", t[: m2.start(1)])
                    if not m3 or not re.fullmatch(r"[A-ZÄÖÜ][\w.'-]*", m3.group(1)) or m3.group(1).rstrip(".") in NOT_NAME_WORDS:
                        break
                    a = start = m3.start(1)
                    continue
                if not re.fullmatch(r"[A-ZÄÖÜ][\w.'-]*", word) or word.rstrip(".") in NOT_NAME_WORDS:
                    break
                a = start = m2.start(1)
            a = start
            w = t[a:b].strip(" ,;/")
            if 3 <= len(w) <= 60:
                out.add(w)
    return out


def first_year(*texts):
    for t in texts:
        m = YEAR.search(t or "")
        if m and 1900 <= int(m.group(1)) <= 1960:
            return int(m.group(1))
    return 0


# Towns on each record's journey, worked out as src/journey-map.js does for one record's map: ERR card
# places through err_map.json's "places", Linz and Göring steps through its "dhm" rules, and the Munich
# Central Collecting Point for records that have a collecting point number.
DHM_PLACE_KINDS = {"prior", "delivery", "confiscation", "forced_sale", "last_location", "today"}


def fold(s):
    return "".join(c for c in unicodedata.normalize("NFKD", str(s or "")) if not unicodedata.combining(c)).lower()


def route_nodes(r, emap, dhm_rules):
    nodes = []
    if r["src"] == 3:
        places = ([r["intake"]] if r.get("intake") else []) + [m.get("place") or "" for m in r.get("moves") or []]
        for pl in places:
            hit = emap["places"].get(pl) if pl else None
            nodes.append(hit[0] if hit else None)
    elif r["src"] in (1, 2):
        evs = r.get("events") or []
        ccp = any("Central Collecting Point" in k for k, _ in (r.get("ids") or []))
        at = -1
        if ccp:
            at = next((i for i, e in enumerate(evs) if e["k"] in ("restitution", "after", "last_location", "today")), len(evs))
        for i, e in enumerate(evs):
            if i == at:
                nodes.append("munich")
            v = e.get("value") or ""
            if e["k"] in DHM_PLACE_KINDS and v:
                text = fold(v[v.index(" / ") + 3 :] if " / " in v else v)
                best = None
                for rx, node in dhm_rules:
                    m = rx.search(text)
                    if m and (best is None or m.start() < best[0]):
                        best = (m.start(), node)
                nodes.append(best[1] if best else None)
            else:
                nodes.append(None)
        if ccp and at == len(evs):
            nodes.append("munich")
    seq = []
    for n in nodes:
        if n and n in emap["nodes"] and (not seq or seq[-1] != n):
            seq.append(n)
    return seq


def main():
    names = compile_names()
    lab = json.loads((DATA / "labels.json").read_text())["items"]
    emap = json.loads((DATA / "err_map.json").read_text())
    images = json.loads(IMAGES.read_text()) if IMAGES.exists() else {}
    postwar = json.loads(POSTWAR.read_text())["records"] if POSTWAR.exists() else {}

    def outcome_no(i):
        """What the Dutch or French database says happened to the work, as (code, number), or ("", "")."""
        for e in postwar.get(str(i), []):
            if e.get("wrong"):
                continue
            if e["k"] == "NK":
                return (f"nk-{e['status']}" if e.get("status") else "", e["no"])
            if e.get("restituted"):
                return ("mnr-restituted", e["no"])
            return ("mnr-stolen" if e.get("stolen") else "mnr-museum", e["no"])
        return ("", "")

    def outcome(i):
        return outcome_no(i)[0]

    dhm_rules = [(re.compile(p), n) for p, n in emap["dhm"]]
    recs = []
    for f in sorted((DATA / "records").glob("r*.json")):
        recs += json.loads(f.read_text())

    # links[name id][idx] = {"roles": set, "texts": [..], "year": int}
    links = defaultdict(dict)
    spellings = defaultdict(Counter)
    about = defaultdict(dict)  # ERR Project notes on collections, by collection name
    shown = defaultdict(Counter)  # the name as written where record cards show it, for inline links

    def link(n, idx, role, text, year):
        e = links[n["id"]].setdefault(idx, {"roles": set(), "texts": [], "year": 0})
        e["roles"].add(role)
        if text and text not in e["texts"]:
            e["texts"].append(text)
        if year and (not e["year"] or year < e["year"]):
            e["year"] = year
        spellings[n["id"]][text] += 1

    for r in recs:
        if not r:
            continue
        idx, src = r["idx"], r["src"]
        if lab[idx][3] & 16:  # withdrawn
            continue
        if src in (1, 2):
            for ev in r.get("events") or []:
                v = ev.get("value") or ""
                bare = TESTIMONY.sub(" ", v)
                for n in names:
                    if hits(n, bare):
                        # A step can list several owners in turn ("Paech / Amsterdam; Hofer / Berlin 1928"):
                        # take the year from the part that names this person.
                        own = [seg for seg in bare.split(";") if n["rx"].search(seg)]
                        link(n, idx, ev.get("label") or "Provenance", v, first_year(*own, v))
                        shown[n["id"]].update(spans(n["rx"], bare, TESTIMONY.sub(" ", ev.get("value_en") or ""), pair="-and-" in n["id"]))
        elif src == 3:
            c = r.get("collection") or {}
            owner = (r.get("owner") or "").split(" — ")[0].strip()
            coll = " | ".join(x for x in [c.get("name") or "", c.get("code") or ""])
            year = first_year(r.get("intake_date"), *[m.get("date") for m in r.get("moves") or []])
            for n in names:
                if owner and hits(n, owner):
                    link(n, idx, "Owner", r.get("owner"), year)
                    shown[n["id"]].update(spans(n["rx"], r.get("owner"), pair="-and-" in n["id"]))
                if (c.get("name") or c.get("code")) and hits(n, coll):
                    cname = c.get("name") or c.get("code")
                    link(n, idx, "Collection", f"ERR collection {cname}" + (f" ({c['code']})" if c.get("code") and c.get("name") else ""), year)
                    shown[n["id"]].update(spans(n["rx"], c.get("name"), c.get("code"), pair="-and-" in n["id"]))
                    if c.get("about"):
                        about[n["id"]][c.get("name") or c.get("code")] = c["about"]
        elif src == 0:
            s = r.get("sale") or {}
            house = s.get("house_en") or s.get("house") or ""
            for n in names:
                if n["house_rx"] and house and n["house_rx"].search(house):
                    link(n, idx, "Auction house", house, s.get("year") or 0)
                    shown[n["id"]].update(spans(n["house_rx"], s.get("house_en"), s.get("house"), pair="-and-" in n["id"]))
                if n["title_rx"] and n["title_rx"].search(s.get("title") or ""):
                    link(n, idx, "Named in the catalogue title", s.get("title"), s.get("year") or 0)

    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("*.json"):
        old.unlink()

    index = []
    for n in names:
        L = links.get(n["id"], {})
        if not L:
            print(f"  no records: {n['id']}")
            continue
        by_src = Counter(recs[i]["src"] for i in L)
        roles = Counter(role for e in L.values() for role in e["roles"])
        role_list = sorted(roles, key=lambda x: ROLE_ORDER.index(x) if x in ROLE_ORDER else 99)
        texts = []
        text_ix = {}
        rows = []
        for i in sorted(L, key=lambda i: (L[i]["year"] or 9999, recs[i]["src"], i)):
            e = L[i]
            r = recs[i]
            tix = []
            for t in e["texts"][:3]:
                if t not in text_ix:
                    text_ix[t] = len(texts)
                    texts.append(t)
                tix.append(text_ix[t])
            st = (r.get("status") or {}).get("label") or ""
            rows.append(
                [
                    i,
                    lab[i][0],
                    lab[i][1],
                    r["src"],
                    e["year"],
                    [role_list.index(x) for x in sorted(e["roles"], key=role_list.index)],
                    tix,
                    st,
                    outcome(i),
                ]
            )
        # Where these works went: towns on their journeys, and moves between towns, counted by record.
        town_n, leg_n = Counter(), Counter()
        for i in L:
            seq = route_nodes(recs[i], emap, dhm_rules)
            town_n.update(set(seq))
            leg_n.update({(a, b) for a, b in zip(seq, seq[1:])})
        flows = None
        if len(town_n) >= 2:
            flows = {
                "records": sum(1 for i in L if route_nodes(recs[i], emap, dhm_rules)),
                "towns": [[t, c] for t, c in town_n.most_common()],
                "legs": [[a, b, c] for (a, b), c in leg_n.most_common()],
            }
        # Picture: a Commons portrait or logo where one was found and checked (name_images.json); otherwise a
        # photograph of a painting from the name's own records, preferring the Linz, Göring and ERR records.
        wd = images.get(n["id"]) or {}
        image = {k: v for k, v in wd.items() if k not in ("qid", "label", "description")} if wd.get("large") else None
        wikidata = {"qid": wd["qid"], "label": wd.get("label", ""), "description": wd.get("description", "")} if wd.get("qid") else None
        cover = None
        for want_src in (lambda s: s != 0, lambda s: True):
            for r in rows:
                i = r[0]
                if want_src(recs[i]["src"]) and lab[i][5] == 0 and not (lab[i][3] & (8 | 16)):
                    cover = i
                    break
            if cover is not None:
                break
        # Counted by work (NK or MNR number), since one work can have a Linz and a Göring record.
        outcomes = Counter(code for code, no in {outcome_no(r[0]) for r in rows} if code)
        page = {
            "id": n["id"],
            "name": n["name"],
            "kind": n["kind"],
            "place": n.get("place") or "",
            "count": len(L),
            "by_src": {str(k): v for k, v in sorted(by_src.items())},
            "roles": [[x, roles[x]] for x in role_list],
            "spellings": [[t, c] for t, c in spellings[n["id"]].most_common(40)],
            "about": [[k, v] for k, v in about.get(n["id"], {}).items()],
            "texts": texts,
            "flows": flows,
            "outcomes": [[k, outcomes[k]] for k in OUTCOMES if outcomes[k]],
            "image": image,
            "wikidata": wikidata,
            "cover": cover,
            "records": rows,
        }
        (OUT / f"{n['id']}.json").write_text(json.dumps(page, ensure_ascii=False, separators=(",", ":")))
        index.append(
            [
                n["id"],
                n["name"],
                n["kind"],
                n.get("place") or "",
                len(L),
                [by_src.get(s, 0) for s in range(5)],
                role_list[:4],
                image["thumb"] if image else "",
                cover if cover is not None else -1,
                image.get("kind", "") if image else "",
            ]
        )

    # Record -> names, for the "Names in this record" line on record pages.
    by_rec = defaultdict(list)
    ids = [x[0] for x in index]
    for k, nid in enumerate(ids):
        for i in links[nid]:
            by_rec[i].append(k)
    (OUT / "by_record.json").write_text(
        json.dumps(
            {
                # [id, name, small picture URL or "", picture is a logo, spellings as shown on record cards]
                "names": [
                    [
                        x[0],
                        x[1],
                        x[7] or (f"/r/{x[8]}/image.webp" if x[8] >= 0 else ""),
                        1 if x[9] == "logo" else 0,
                        sorted(shown[x[0]], key=lambda w: (-len(w), w)),
                    ]
                    for x in index
                ],
                "records": {str(i): v for i, v in sorted(by_rec.items())},
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
    )

    index.sort(key=lambda x: -x[4])
    (OUT / "index.json").write_text(
        json.dumps({"columns": ["id", "name", "kind", "place", "count", "by_src", "roles", "image", "cover", "image_kind"], "names": index}, ensure_ascii=False, separators=(",", ":"))
    )
    total = sum(x[4] for x in index)
    print(f"wrote {len(index)} names, {total} record links, to {OUT.relative_to(ROOT)}")
    big = sorted(index, key=lambda x: -x[4])[:8]
    print("largest:", ", ".join(f"{x[1]} {x[4]}" for x in big))


if __name__ == "__main__":
    main()
