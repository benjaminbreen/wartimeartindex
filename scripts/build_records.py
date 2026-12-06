#!/usr/bin/env python3
"""Build one structured record per indexed photograph from the archival sources.

Inputs (all local):
  - public/data/meta.json                         index order and compact fields
  - pilot workspace manifests                     auction crops, DHM Linz/Göring, Wikimedia items
  - scripts/cache/err_cards.jsonl                 full ERR cards (scrape_err_cards.py)
  - scripts/cache/gs_captions.jsonl               printed plate captions (ocr_plate_captions.py)
  - scripts/cache/cats_en.jsonl, items_en.jsonl   earlier machine translations (labelled as such)
  - scripts/cache/record_ai.jsonl                 optional record-aware AI pass (enrich_records_ai.py)
  - scripts/cache/visual_descriptions.jsonl       earlier image-only AI pass (fallback only)

Outputs:
  - public/data/records/r000.json ...             full records, 100 per shard, loaded on demand
  - public/data/labels.json                       compact per-item fields for the grid, filters and search

Every field says where it came from. Archival text is kept verbatim; translations and AI
fields are stored separately and labelled in the interface.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = APP_DIR / "public" / "data"
CACHE = APP_DIR / "scripts" / "cache"
PILOT = Path("/Users/benbreen/Code/Historical Mysteries/lost-art-photographs-pilot-2026-11-30")
SHARD = 100

# ---------------------------------------------------------------------------
# Vocabularies (German archival terms -> English)
# ---------------------------------------------------------------------------

COUNTRIES = {
    "Deutschland": "Germany", "Österreich": "Austria", "Östereich": "Austria", "Frankreich": "France",
    "Niederlande": "the Netherlands", "Belgien": "Belgium", "Italien": "Italy", "Schweiz": "Switzerland",
    "Polen": "Poland", "Ungarn": "Hungary", "CSSR": "Czechoslovakia", "Tschechoslowakei": "Czechoslovakia",
    "Jugoslawien": "Yugoslavia", "USA": "the United States", "Sowjetunion": "the Soviet Union",
    "Russland": "Russia", "Griechenland": "Greece", "Luxemburg": "Luxembourg", "Norwegen": "Norway",
    "England": "England", "Großbritannien": "Great Britain", "Liechtenstein": "Liechtenstein",
    "Schweden": "Sweden", "Dänemark": "Denmark", "Spanien": "Spain",
}

CATEGORY_WORDS = [
    ("Kunstbesitz der Bundesrepublik Deutschland", "German federal art holdings"),
    ("Nationalsozialistische Dienststelle", "Nazi agency"),
    ("NS Dienststelle", "Nazi agency"),
    ("Unbekannter deutscher Besitz", "unknown German owner"),
    ("Unbekannter französischer Besitz", "unknown French owner"),
    ("Deutsche Wehrmacht", "German armed forces"),
    ("Kunsthandel", "art trade"),
    ("Privatbesitz", "private owner"),
    ("Beschlagnahmung", "confiscation"),
    ("Zwangsverkauf", "forced sale"),
    ("Kunstsammlung", "art collection"),
    ("Museum", "museum"),
    ("Geschenk", "gift"),
    ("Altbesitz", "owned before the war"),
    ("Unbekannt", "unknown"),
    ("Agent", "agent"),
    ("Tausch", "exchange"),
    ("Ankauf", "purchase"),
    ("versteigert", "sold at auction"),
    ("abgegeben", "handed over"),
    ("Rückgabe", "returned"),
    ("irrtümlich", "in error"),
]

EVENT_KEYS = {
    "vorbesitzer": ("prior", "Previous owner"),
    "vorbesitz": ("prior", "Previous owner"),
    "vorbesiter": ("prior", "Previous owner"),
    "vobesitzer": ("prior", "Previous owner"),
    "beschlagnahmung": ("confiscation", "Confiscation"),
    "beschlagnahmumg": ("confiscation", "Confiscation"),
    "beschlagnahung": ("confiscation", "Confiscation"),
    "beschlagnahmuing": ("confiscation", "Confiscation"),
    "zwangsverkauf": ("forced_sale", "Forced sale"),
    "zwangsverakuf": ("forced_sale", "Forced sale"),
    "einlieferung": ("delivery", "Acquired from"),
    "einlieferer": ("delivery", "Acquired from"),
    "restitution": ("restitution", "Restitution"),
    "verbleib": ("after", "After 1945"),
    "verbeib": ("after", "After 1945"),
    "verbleib nach 1945": ("after", "After 1945"),
    "letzter bekannter standort": ("last_location", "Last known location"),
    "heute": ("today", "Today"),
}

VALUE_PHRASES = {
    "keine angaben": "No information recorded",
    "keine angabe": "No information recorded",
    "unbekannt": "Unknown",
    "fehlt": "Missing",
    "verlust": "Lost",
}

MATERIALS = [
    (r"^(lwd|lw|leinwand)\.?$", "canvas"), (r"^holz$", "panel"), (r"^kupfer$", "copper"),
    (r"^papier$", "paper"), (r"^aquarell$", "watercolour"), (r"^pappe$", "cardboard"),
    (r"^karton$", "card"), (r"^stoff$", "textile"), (r"^silber", "silver"), (r"^bronze$", "bronze"),
    (r"^marmor$", "marble"), (r"^elfenbein$", "ivory"), (r"^pastell$", "pastel"), (r"^gouache$", "gouache"),
    (r"^tempera$", "tempera"), (r"^zeichnung$", "drawing"), (r"^porzellan$", "porcelain"),
    (r"^glas$", "glass"), (r"^gold$", "gold"), (r"^messing$", "brass"), (r"^eisen$", "iron"),
    (r"^stein$", "stone"), (r"^gips$", "plaster"), (r"^terrakotta$", "terracotta"), (r"^wolle$", "wool"),
    (r"^seide$", "silk"), (r"^kreide$", "chalk"), (r"^bleistift$", "pencil"), (r"^radierung$", "etching"),
    (r"^lithographie$", "lithograph"), (r"^kupferstich$", "engraving"), (r"^holzschnitt$", "woodcut"),
    (r"^öl", "oil"), (r"^email$", "enamel"), (r"^keramik$", "ceramic"), (r"^fayence$", "faience"),
]

ERR_OPERATIONS = {
    "MA-B": "Möbel-Aktion (paintings): contents seized from the homes of Jews who had fled or been deported from France",
    "MA-MIN": "Möbel-Aktion (miniatures): contents seized from the homes of Jews who had fled or been deported from France",
    "MA": "Möbel-Aktion: contents seized from the homes of Jews who had fled or been deported from France",
    "BN-Bruxelles": "Seized in Belgium and northern France",
    "BoR": "Seized from the Rothschild collections at the German Embassy in Paris",
    "UNB": "Owner unknown at the time of seizure (ERR code 'unbekannt')",
}

WIKI_SOURCES = {
    "flakturm_kfm": "Wikimedia Commons, category “Paintings lost from Kaiser-Friedrich-Museum”",
    "entartete_kunst": "Wikimedia Commons, category “Entartete Kunst”",
    "wm_lost": "Wikimedia Commons, category “Lost paintings”",
}

# Wikimedia items kept in the index. The "Entartete Kunst" set mixes works by artists the Nazis
# condemned with plaques, modern photographs and documents, and does not show that a given work was
# seized, so it is withdrawn. "Lost paintings" covers losses of every period; only items whose Commons
# text ties the loss to the Second World War stay.
WIKI_WAR_LOSS = re.compile(r"lost in 194\d|missing since|world war|wwii", re.I)


def wiki_withdrawn(srcname: str, text: str) -> str:
    if srcname == "entartete_kunst":
        return "Withdrawn: the Commons category “Entartete Kunst” does not show that this item was seized."
    if srcname == "wm_lost" and not WIKI_WAR_LOSS.search(text):
        return "Withdrawn: the Commons description does not link this loss to the Nazi era or the war."
    return ""



OBJECT_TYPES = ["painting", "drawing_print", "sculpture", "furniture", "ceramics_porcelain", "silver_metalwork",
                "textile_tapestry", "coins_medals", "jewelry_miniature", "decorative_other", "no_artwork_placeholder"]

def real_title_problem(problem: str, ai: dict) -> bool:
    """AI title checks that should blank the title. 'keine' (keine Angabe) is not a name, and
    'Canaletto-Schule' is matched by its first part."""
    if "empty title" in problem:
        return True
    m = re.match(r"title lacks artist '(.+)'", problem)
    if not m:
        return False
    name = m.group(1)
    # Nationalities, periods and generic attributions are translated, not copied ("deutsch" -> "German")
    if name in ("keine", "unbekannt", "unbekannter", "anonym", "antik", "meister") or re.search(r"(isch|tsch)(e[rn]?)?$", name):
        return False
    def fold(t: str) -> str:
        t = t.lower().replace("ß", "ss")
        for a, b in (("ä", "a"), ("ö", "o"), ("ü", "u"), ("ae", "a"), ("oe", "o"), ("ue", "u")):
            t = t.replace(a, b)
        return t
    if name.endswith("ener"):  # place adjectives: Antwerpener, Wiener
        return False
    return fold(name.split("-")[0]) not in fold(ai.get("title_en", ""))


def norm_space(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def translate_category(cat: str) -> str:
    if not cat:
        return ""
    out = cat
    for de, en in CATEGORY_WORDS:
        out = re.sub(rf"\b{re.escape(de)}\b", en, out)
    for de, en in COUNTRIES.items():
        out = re.sub(rf"\b{re.escape(de)}\b", en, out)
    out = out.replace("the the", "the")
    # "private owner Germany" -> "private owner, Germany"
    out = re.sub(r"^(art trade|private owner|confiscation|forced sale|art collection|museum) (?=[A-Z]|the )", r"\1, ", out)
    return out[:1].upper() + out[1:]


def translate_value(v: str) -> str:
    key = v.strip().strip("()").strip().lower()
    for de, en in VALUE_PHRASES.items():
        if key == de or key.startswith(de + " ") or key.startswith(de + " ("):
            return en
    return ""


def material_en(m: str) -> str:
    parts = [p.strip() for p in re.split(r"[,/;]| auf ", m or "") if p.strip()]
    out = []
    for p in parts:
        low = p.lower().rstrip(".")
        for pat, en in MATERIALS:
            if re.match(pat, low):
                out.append(en)
                break
        else:
            out.append(p)
    if len(out) == 2 and out[0] == "oil":
        return f"oil on {out[1]}"
    return ", ".join(out)


def dims_en(d: str) -> str:
    d = norm_space(d).strip(" ;")
    if not d or re.fullmatch(r"0\s*x\s*0", d):
        return ""
    d = re.sub(r"(\d),(\d)", r"\1.\2", d)
    d = re.sub(r"\s*x\s*", " × ", d)
    d = d.replace("H.", "height").replace("Durchm.", "diameter").replace("B.", "width")
    if not re.search(r"(cm|mm)\b", d):
        d += " cm"
    return d


# Catalogue corrections by catalogue number in meta.json, checked on the Heidelberg title pages.
CAT_FIXES = {
    # helbing1934_11_06bd1: Strauss sale, part I, catalogue no. 42, held in Cologne (title page).
    364: {"house_en": "Hugo Helbing (Frankfurt)", "sale_date": "November 6–8, 1934"},
    # helbing1934_11_06bd2: Strauss sale, part II, catalogue no. 45, Frankfurt, 21–24 May 1935 (title page, canvas 0006).
    380: {"house_en": "Hugo Helbing (Frankfurt)", "sale_date": "May 21–24, 1935"},
}


def date_en(d: str) -> str:
    d = norm_space(d)
    if not d:
        return ""
    m = re.match(r"^(\d{3,4}(?:/\d{2,4})?)\s*\(um\)$", d)
    if m:
        return f"c. {m.group(1)}"
    return d.replace("(um)", "c.").strip()


# ---------------------------------------------------------------------------
# DHM Linz / Göring
# ---------------------------------------------------------------------------


def parse_dhm_provenance(prov: str) -> list[dict]:
    events: list[dict] = []
    prov = prov.replace("|", ";")
    for seg in prov.split(";"):
        seg = norm_space(seg)
        if not seg:
            continue
        key, val = None, seg
        if ":" in seg:
            k, v = seg.split(":", 1)
            if k.strip().lower() in EVENT_KEYS:
                key, val = k.strip().lower(), v.strip()
        if key is None:
            # Continuation of the previous event ("Beschlagnahmung Frankreich", "Bay. Staatsgemäldesammlungen: 13190")
            low = seg.lower()
            if low.startswith("beschlagnahmung") or low.startswith("zwangsverkauf"):
                kind = "confiscation" if low.startswith("beschlag") else "forced_sale"
                events.append({"k": kind, "label": EVENT_KEYS[low.split()[0]][1], "value": "", "cat": seg,
                               "cat_en": translate_category(seg)})
            elif events:
                events[-1]["value"] = (events[-1]["value"] + "; " + seg).strip("; ")
            continue
        kind, label = EVENT_KEYS[key]
        cat = ""
        m = re.search(r"\(([^()]*)\)\s*$", val)
        if m:
            cat = m.group(1).strip()
            val = val[: m.start()].strip()
        # Göring style: "Restitution Frankreich: MNR 123" inside a Verbleib field
        events.append({
            "k": kind,
            "label": label,
            "value": val,
            "value_en": translate_value(val),
            "cat": cat,
            "cat_en": translate_category(cat),
        })
    return events


def dhm_status(events: list[dict]) -> dict:
    fate = [e for e in events if e["k"] in ("restitution", "after", "last_location", "today")]
    text = " ; ".join(f"{e['value']} ({e['cat']})" for e in fate)
    low = text.lower()
    if not fate:
        return {"code": "unknown", "label": "Post-war fate not recorded"}
    if re.search(r"verlust|fehlt|gestohlen|verbrannt|roten armee|zerstört", low):
        detail = ""
        if "gestohlen" in low:
            detail = "Stolen from the Munich Central Collecting Point depot"
        elif "verbrannt" in low:
            detail = "Burned in Dresden"
        elif "roten armee" in low:
            detail = "Removed by the Red Army"
        elif "fehlt" in low:
            detail = "Recorded as missing"
        return {"code": "missing", "label": "Lost or missing after 1945", "detail": detail}
    if "bundesrepublik" in low:
        if "versteigert" in low:
            return {"code": "federal_sold", "label": "Sold by the German federal government"}
        return {"code": "federal", "label": "Held by the German federal government"}
    for e in fate:
        if e["k"] == "restitution" or "restitution" in e["value"].lower():
            src = e["value"] if e["k"] == "restitution" else e["value"].split("Restitution", 1)[1]
            country = ""
            for de, en in COUNTRIES.items():
                if de in src:
                    country = en
                    break
            if "Jewish Restitution Successor" in src:
                country = "the Jewish Restitution Successor Organization"
            if "unbekannt" in src.lower():
                return {"code": "unknown", "label": "Restitution status unknown"}
            mistaken = " (in error, per DHM)" if "irrtümlich" in (src + e["cat"]) else ""
            yr = re.search(r"\b(19\d\d|20\d\d)\b", e["value"] + " " + e["cat"])
            label = f"Restituted to {country}{mistaken}" if country else "Restituted"
            today = next((x["value"] for x in events if x["k"] == "today"), "")
            detail = "; ".join(filter(None, [yr.group(1) if yr else "", f"today: {today}" if today else ""]))
            return {"code": "restituted", "label": label, "detail": detail}
    if "land bayern" in low or "bay. staatsgemälde" in low:
        return {"code": "state", "label": "Held by the State of Bavaria"}
    if "abgabe usa" in low or "usa (" in low:
        return {"code": "other", "label": "Handed over to the United States"}
    if "unbekannt" in low:
        return {"code": "unknown", "label": "Post-war fate unknown"}
    return {"code": "other", "label": "See post-war record"}


def dhm_flags(events: list[dict]) -> list[str]:
    flags = []
    priors = [e for e in events if e["k"] == "prior"]
    named = [e for e in priors if not re.match(r"^(keine angabe|unbekannt|$)", e["value"].lower())]
    if priors and not named:
        flags.append("prior_unrecorded")
    if any(e["k"] == "confiscation" or "Beschlagnahmung" in e["cat"] for e in events):
        flags.append("confiscated")
    if any(e["k"] == "forced_sale" or "Zwangsverkauf" in e["cat"] for e in events):
        flags.append("forced_sale")
    return flags


def split_artist_title(title: str) -> tuple[str, str]:
    """Split 'Artist (1432 - 1512) - Title' at the first ' - ' outside parentheses."""
    depth = 0
    for i, ch in enumerate(title):
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        elif depth == 0 and title.startswith(" - ", i):
            return title[:i].strip(), title[i + 3 :].strip()
    return "", title.strip()


# ---------------------------------------------------------------------------
# ERR
# ---------------------------------------------------------------------------


ABOUT_STARTERS = re.compile(
    r"(The|This|These|There|It|Its|He|She|His|Her|They|Their|We|All|Most|Some|After|Although|Before|"
    r"During|In|On|At|From|Native|Youngest|Little|Nothing|No|A|An|Born|Little|Very|Only|Unlike|While)\b"
)


def err_collection(raw: str) -> dict:
    """'(MA-B (2 A)) Möbel-Aktion Bilder' -> code 'MA-B (2 A)', name 'Möbel-Aktion Bilder'."""
    raw = norm_space(raw)
    code, rest = "", raw
    if raw.startswith("("):
        depth = 0
        for i, ch in enumerate(raw):
            depth += ch == "("
            depth -= ch == ")"
            if depth == 0:
                code, rest = raw[1:i], raw[i + 1 :].strip()
                break
    # The ERR project writes "Name--About the collection" or "Name-About the collection". Owner names
    # can contain hyphens too ("Louis-Hirsch", "Seligmann-Alphandery"), and the paragraph can contain
    # dashes ("three parts--the largest"), so pick the separator whose tail reads as the paragraph:
    # first one starting with a sentence word ("The", "Native"...), else one whose tail names the owner
    # again, else the first one followed by a sentence.
    name, about = rest, ""
    seps = [m for m in re.finditer(r"\s*(?:--|-|—)\s*(?=[A-Z\"„\[])", rest)
            if re.search(r"[.!?](\s|$)", rest[m.end():]) and len(rest[m.end():]) > 25]
    pick = None
    for m in seps:
        if re.match(ABOUT_STARTERS, rest[m.end():]):
            pick = m
            break
    if pick is None:
        for m in seps:
            last = re.split(r"[\s\-]", rest[: m.start()].strip())[-1]
            first_word = rest[m.end():].split(" ", 1)[0]
            if len(last) > 2 and "-" not in first_word and last in rest[m.end(): m.end() + 60]:
                pick = m
                break
    if pick is None and seps:
        pick = seps[0]
    if pick is not None:
        name, about = rest[: pick.start()], rest[pick.end():]
    elif len(rest) > 90 and re.search(r"[.!?]\s", rest):
        name, about = "", rest  # no name, only the paragraph
    code_main = re.split(r"[\s(]", code.strip())[0] if code else ""
    op = ERR_OPERATIONS.get(code_main, "")
    return {"code": code.strip(), "name": name.strip(), "about": about.strip(), "operation": op}


CARD_DATE_TAIL = re.compile(r"\s+(\d{4}-\d{2}-\d{2})$")


def err_place(v: str) -> tuple[str, str]:
    """Clean a place as scraped from the card. Some carry a date at the end ('Jeu de Paume 1942-01-00'),
    and one bank name repeats itself ('Banque Dreyfus, Parisanque Dreyfus, Paris')."""
    v = re.sub(r"Paris(?:anque Dreyfus, Paris)+", "Paris", v)
    m = CARD_DATE_TAIL.search(v)
    if m:
        return v[: m.start()].strip(), m.group(1)
    return v, ""


def err_moves(trans: list[dict]) -> list[dict]:
    """The card lists 'Transfer place' then 'Transfer date', in order. Keep each date with the place
    just before it; a place with no date, or a date with no place, is kept on its own."""
    moves: list[dict] = []
    for t in trans:
        v = norm_space(t.get("value", ""))
        if not v:
            continue
        if t["kind"] == "place":
            place, date = err_place(v)
            moves.append({"place": place, "date": date})
        elif moves and not moves[-1]["date"] and moves[-1]["place"]:
            moves[-1]["date"] = v
        else:
            moves.append({"place": "", "date": v})
    return moves


def err_status(c: dict) -> dict:
    restituted = (c.get("restituted") or "").strip().lower()
    comments = (c.get("comments") or "").lower()
    rep_fr = (c.get("repatriated_fr") or "").strip().lower()
    if restituted == "yes":
        return {"code": "restituted", "label": "Restituted", "detail": c.get("restitution_date", "")}
    if re.search(r"disappeared|missing|whereabouts|stolen|lost|destroyed|never (been )?recovered|not recovered", comments):
        return {"code": "missing", "label": "Lost or missing after 1945"}
    if rep_fr == "yes":
        return {"code": "repatriated", "label": "Returned to France; no restitution to the owner recorded",
                "detail": c.get("repatriation_date", "")}
    if restituted == "no":
        return {"code": "not_restituted", "label": "No restitution recorded"}
    return {"code": "unknown", "label": "Restitution status not recorded"}


def err_dims(c: dict) -> str:
    m = c.get("measurements") or ""
    desc = c.get("description") or ""
    found = re.findall(r"(\d+(?:,\d+)?\s*x\s*\d+(?:,\d+)?\s*(?:cm|mm)?|Durchm\.?\s*\d+(?:,\d+)?\s*(?:cm|mm))", desc)
    if found:
        return dims_en(found[0])
    return dims_en(m.split(";")[0]) if m else ""


def err_artist(a: str) -> tuple[str, str]:
    """ERR artist fields mix name, dates and attribution ('18.Jh., Franz.')."""
    a = norm_space(a).rstrip(".")
    a_en = re.sub(r"\b(\d{1,2})\.\s*Jh\.?", lambda m: f"{m.group(1)}th century", a)
    a_en = (a_en.replace("Franz", "French").replace("Holländisch", "Dutch").replace("Flämisch", "Flemish")
            .replace("Italienisch", "Italian").replace("Deutsch", "German").replace("Englisch", "English")
            .replace("Schule", "school").replace("Nachahmer des", "imitator of").replace("Umkreis", "circle")
            .replace("Art des", "manner of").replace("Kopie", "copy").replace("Werkstatt", "workshop").replace("geb.", "born").replace("gest.", "died"))
    return a, a_en if a_en != a else ""


# ---------------------------------------------------------------------------


def load_jsonl(path: Path, key: str) -> dict:
    out = {}
    if path.exists():
        with path.open(encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    d = json.loads(line)
                    out[d[key]] = d
    return out


def main() -> None:
    meta = json.loads((DATA_DIR / "meta.json").read_text(encoding="utf-8"))
    items, cats = meta["items"], meta["cats"]
    N = len(items)

    gs_ids = json.load(open(PILOT / "results_v5/v5_gs_lots_ids.json"))
    dhm_ids = json.load(open(PILOT / "results_v8/v8_dhm_ids.json"))
    lost_ids = json.load(open(PILOT / "results_v5/v5_lost_ids.json"))
    order = gs_ids + dhm_ids + lost_ids
    assert len(order) == N, (len(order), N)

    gs_meta = load_jsonl(PILOT / "results_v4/german_sales_lots.jsonl", "crop_id")
    gs_meta.update(load_jsonl(PILOT / "results_v5/german_sales_lots_v5.jsonl", "crop_id"))
    dhm_meta = load_jsonl(PILOT / "data_v8/dhm/manifest_v8_dhm.jsonl", "id")
    lost_meta: dict = {}
    for rel in ["data/targets/manifest.jsonl", "data/targets/manifest_v2.jsonl",
                "data_v3/err_paintings/manifest.jsonl", "data_v4/err_unrecovered_manifest.jsonl",
                "data_v5/err_v5_manifest.jsonl"]:
        lost_meta.update(load_jsonl(PILOT / rel, "id"))

    err_cards = load_jsonl(CACHE / "err_cards.jsonl", "card_id")
    captions = load_jsonl(CACHE / "gs_captions.jsonl", "crop_id")
    cats_en = load_jsonl(CACHE / "cats_en.jsonl", "id")
    # Corrections to the cached catalogue translations, checked on the title pages.
    for cid, fix in CAT_FIXES.items():
        cats_en.setdefault(cid, {}).update(fix)
    items_en = load_jsonl(CACHE / "items_en.jsonl", "idx")
    record_ai = load_jsonl(CACHE / "record_ai.jsonl", "idx")
    vis = load_jsonl(CACHE / "visual_descriptions.jsonl", "idx")
    replaced = load_jsonl(CACHE / "replaced_images.jsonl", "idx")
    # Summaries written by Claude Opus 5.5 subagents (scripts/prepare_summary_batches.py --merge)
    summaries = load_jsonl(CACHE / "summary_agents.jsonl", "idx")

    # Lot entries OCR'd from catalogue text pages (fetch_catalogue_text.py), keyed by (slug, lot)
    lot_text: dict[tuple, dict] = {}
    by_plate: dict[tuple, list] = {}
    lt_path = CACHE / "gs_lot_text.jsonl"
    if lt_path.exists():
        for line in lt_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                e = json.loads(line)
                lot_text[(e["slug"], e["lot"])] = e
                for pl in e.get("plates", []):
                    by_plate.setdefault((e["slug"], pl), []).append(e)
    crops_per_plate: Counter = Counter()
    for rec_, cid_ in zip(items, gs_ids):
        crops_per_plate[(rec_[1], rec_[3])] += 1

    records: list[dict] = []
    stats = Counter()

    for idx, (rec, cid) in enumerate(zip(items, order)):
        src = rec[0]
        r: dict = {"idx": idx, "src": src}
        v = vis.get(idx, {})
        ai = record_ai.get(idx)

        if src == 0:
            m = gs_meta.get(cid, {})
            cat_i = rec[1]
            slug, house_raw, cat_title_raw, year, handex = cats[cat_i]
            ce = cats_en.get(cat_i, {})
            cap = captions.get(cid, {})
            lot = cap.get("lot", "")
            caption = cap.get("caption", "")
            r.update({
                "kind_src": "sale",
                "lot": lot,
                "caption": caption,
                "caption_src": "ocr" if (lot or caption) else "",
                "plate": rec[3],
                "page": rec[2],
                "sale": {
                    "house": house_raw,
                    "house_en": ce.get("house_en", ""),
                    "title": norm_space(m.get("catalogue_title", "") or cat_title_raw).split("$")[0],
                    "title_en": ce.get("title_en", ""),
                    "date_en": ce.get("sale_date", ""),
                    "year": year,
                    "annotated": bool(handex),
                },
                "url": f"https://digi.ub.uni-heidelberg.de/diglit/{slug}/{rec[2]}" if rec[2] else "",
                "cat_url": f"https://digi.ub.uni-heidelberg.de/diglit/{slug}",
            })
            # Lot text: by lot number read from the plate; otherwise, when the plate holds a
            # single photograph and exactly one lot entry says "see plate N", use that entry.
            lt = lot_text.get((slug, lot)) if lot else None
            if lt is None and not lot and crops_per_plate[(cat_i, rec[3])] == 1:
                pnum = re.sub(r"\D", "", str(rec[3]))
                cands = by_plate.get((slug, pnum), [])
                if len(cands) == 1:
                    lt = cands[0]
                    r["lot"] = lt["lot"]
                    r["lot_via"] = "plate reference"
            if lt:
                r["lot_text"] = {"lot": lt["lot"], "text": lt["text"], "page": lt["page"],
                                 "page_label": lt.get("page_label", "")}
                stats["gs_lot_text"] += 1
            stats["gs_lot"] += bool(r["lot"])
            stats["gs_caption"] += bool(caption)
        elif src in (1, 2):
            m = dhm_meta.get(cid, {})
            title_raw = m.get("title") or rec[3]
            artist, title = split_artist_title(title_raw)
            events = parse_dhm_provenance(m.get("provenance") or rec[4] or "")
            ie = items_en.get(idx, {})
            if src == 1:
                material, dims = m.get("material", ""), m.get("dimensions", "")
            else:
                md = [p.strip() for p in (m.get("material_dims") or "").split(";")]
                material, dims = (md + ["", ""])[:2]
            mu = re.sub(r"\s*Mü\.-Nummer", "", m.get("mu_nr") or "").strip()
            ids = []
            if src == 1:
                ids.append(["Linz no.", m.get("linz_nr") or rec[2]])
            else:
                ids.append(["Göring inventory", m.get("accession_number") or rec[1]])
            if mu and "keine" not in mu.lower():
                ids.append(["Munich Central Collecting Point no.", mu])
            r.update({
                "artist": artist,
                "title_orig": title,
                "title_en_mt": ie.get("title_en", ""),
                "date": date_en(m.get("date", "")),
                "material": material,
                "material_en": material_en(material),
                "dims": dims_en(dims),
                "ids": ids,
                "events": events,
                "prov_orig": m.get("provenance") or rec[4],
                "prov_en_mt": ie.get("prov_en", ""),
                "status": dhm_status(events),
                "flags": dhm_flags(events),
                "url": m.get("page_url") or "",
            })
            stats[f"dhm_status_{r['status']['code']}"] += 1
        else:
            m = lost_meta.get(cid, {})
            if src == 3:
                card_m = re.search(r"CardId=(\d+)", rec[4] or m.get("page_url", ""))
                card_id = int(card_m.group(1)) if card_m else None
                c = err_cards.get(card_id, {}) if card_id else {}
                artist, artist_en = err_artist(c.get("artist") or m.get("artist", ""))
                coll = err_collection(c.get("collection", ""))
                trans = c.get("transfers", [])
                r.update({
                    "artist": artist,
                    "artist_en": artist_en,
                    "title_orig": norm_space(c.get("title") or m.get("raw_title") or rec[2]),
                    "title_en_mt": items_en.get(idx, {}).get("title_en", ""),
                    "description_orig": c.get("description", ""),
                    "dims": err_dims(c) or dims_en(m.get("dimensions", "")),
                    "owner": c.get("owner") or m.get("owner", ""),
                    "collection": coll,
                    "ids": [["ERR inventory", norm_space((c.get("inventory") or rec[1]).replace("\n", " · "))]]
                    + ([["Munich Central Collecting Point no.", c["munich_no."]]] if c.get("munich_no.") else []),
                    "intake": err_place(norm_space(c.get("intake_place", "")))[0],
                    "intake_date": norm_space(c.get("intake_date", "")) or err_place(norm_space(c.get("intake_place", "")))[1],
                    "moves": err_moves(trans),
                    "signed": c.get("signed", ""),
                    "medium": c.get("medium", ""),
                    "comments": c.get("comments", ""),
                    "literature": c.get("literature", ""),
                    "sources": [s.strip() for s in re.split(r";\s*(?=[A-Z])", c.get("sources", "")) if s.strip()],
                    "images": c.get("images", []),
                    "restitution": {k: c.get(k, "") for k in ("restituted", "restitution_date", "repatriated_fr",
                                                             "repatriated_be", "repatriated_nl", "repatriation_date",
                                                             "slated_destruction") if c.get(k)},
                    "status": err_status(c) if c else {"code": "unknown", "label": "Record not loaded"},
                    "flags": ["confiscated"],
                    "url": rec[4] or m.get("page_url", ""),
                    "card": bool(c),
                })
                stats["err_card"] += bool(c)
                stats[f"err_status_{r['status']['code']}"] += 1
            else:
                srcname = m.get("source", "")
                r.update({
                    "artist": norm_space(m.get("artist", "")),
                    "title_orig": re.sub(r"^File:|\.(jpe?g|png|tiff?)$", "", m.get("title") or rec[2], flags=re.I),
                    "date": m.get("date", ""),
                    "description_orig": norm_space(m.get("description", "")),
                    "collection": {"name": WIKI_SOURCES.get(srcname, "Wikimedia Commons"), "code": "", "about": "",
                                   "operation": ""},
                    "status": {"code": "missing", "label": "Lost from the Berlin Kaiser-Friedrich-Museum in 1945 (per Wikimedia Commons)"}
                    if srcname == "flakturm_kfm" else
                    {"code": "missing", "label": "Lost during the Second World War (per Wikimedia Commons)"}
                    if srcname == "wm_lost" else {"code": "unknown", "label": "Not in the index"},
                    "url": m.get("page_url") or rec[4],
                })
                gone = wiki_withdrawn(srcname, " ".join([r["title_orig"], r["description_orig"]]))
                if gone:
                    r["withdrawn"] = gone
                    r["status"] = {"code": "unknown", "label": "Withdrawn from the index", "detail": gone[len("Withdrawn: "):][:1].upper() + gone[len("Withdrawn: ") + 1:]}
                    stats["wiki_withdrawn"] += 1
                if r["artist"] and r["title_orig"].lower().startswith(r["artist"].lower()):
                    r["title_orig"] = r["title_orig"][len(r["artist"]):].lstrip(" -–—,:") or r["title_orig"]

        # AI fields: record-aware pass if present, else the old image-only pass (flagged)
        if ai:
            if any(real_title_problem(p_, ai) for p_ in ai.get("problems", [])):
                ai = dict(ai, title_en="")
            r["ai"] = {
                "pass": "record",
                "title_en": ai.get("title_en", ""),
                "desc": ai.get("description", ""),
                "kind": ai.get("object_type", ""),
                "subject": ai.get("subject", ""),
                "tags": ai.get("tags", []),
                "conflicts": ai.get("conflicts", []),
                "translation": ai.get("description_en", ""),
                "model": ai.get("model", ""),
            }
        elif v:
            r["ai"] = {
                "pass": "image",
                "desc": v.get("d", ""),
                "kind": v.get("t", ""),
                "subject": v.get("s", ""),
                "tags": v.get("tg", []),
                "short_title": v.get("ti", ""),
                "model": "gpt-6-luna",
            }
        rep = replaced.get(idx)
        if rep:
            r["image_note"] = (f"The original thumbnail showed a file slip rather than the object. The image shown "
                               f"is the {rep['source']} photograph from the ERR card.")
            if r.get("ai", {}).get("kind") == "no_artwork_placeholder":
                r["ai"] = {}
        summ = summaries.get(idx)
        if summ:
            # The new summary replaces the older AI description; conflicts came from the older pass and are dropped
            r["ai"] = dict(r.get("ai") or {}, desc=summ["summary"], summary_by="Claude Opus 5.5", conflicts=[])
        records.append(r)

    # ---- shards ----
    out_dir = DATA_DIR / "records"
    out_dir.mkdir(exist_ok=True)
    for old in out_dir.glob("r*.json"):
        old.unlink()
    for s in range(0, N, SHARD):
        (out_dir / f"r{s // SHARD:03d}.json").write_text(
            json.dumps(records[s : s + SHARD], ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )

    # ---- compact labels for grid / search ----
    STATUS_CODES = ["", "missing", "not_restituted", "repatriated", "restituted", "federal", "federal_sold",
                    "state", "unknown", "other"]
    labels = {"status_codes": STATUS_CODES, "types": OBJECT_TYPES, "items": []}
    for r in records:
        if r["src"] == 0:
            plate = re.sub(r"^Tafel[_\s]*", "Plate ", str(r["plate"])).replace("_", " ")
            if r["caption"]:
                title = r["caption"]
            elif r.get("lot_text"):
                title = r["lot_text"]["text"][:90]
            elif r["lot"]:
                title = f"Lot {r['lot']}"
            else:
                title = f"Unidentified lot, {plate}"
            s_ = r["sale"]
            sub = " · ".join(filter(None, [s_.get("house_en") or s_.get("house"), s_.get("date_en") or str(s_.get("year") or ""),
                                           f"lot {r['lot']}" if r["lot"] else plate]))
        else:
            title = r.get("ai", {}).get("title_en") or r.get("title_en_mt") or (
                f"{r.get('artist')} — {r.get('title_orig')}" if r.get("artist") else r.get("title_orig", ""))
            sub = (r.get("owner") or (r.get("collection") or {}).get("name") or "")[:80]
        st = (r.get("status") or {}).get("code", "")
        search = " ".join(filter(None, [
            title, r.get("caption", ""), (r.get("lot_text") or {}).get("text", "")[:400], r.get("artist", ""), r.get("artist_en", ""), r.get("title_orig", ""),
            r.get("title_en_mt", ""), r.get("owner", ""), (r.get("collection") or {}).get("name", ""),
            (r.get("collection") or {}).get("code", ""), r.get("description_orig", "")[:300],
            " ".join(e["value"] for e in r.get("events", [])), r.get("comments", "")[:200],
            r.get("ai", {}).get("desc", "") if r.get("ai", {}).get("pass") == "record" or r.get("ai", {}).get("summary_by") else "",
            " ".join(r.get("ai", {}).get("tags", [])) if r.get("ai", {}).get("pass") == "record" else "",
            "lot " + r["lot"] if r.get("lot") else "",
        ]))
        flags = r.get("flags", [])
        flag_bits = (1 if "prior_unrecorded" in flags else 0) | (2 if "confiscated" in flags else 0) | (
            4 if "forced_sale" in flags else 0)
        kind = r.get("ai", {}).get("kind", "")
        if kind == "no_artwork_placeholder":
            flag_bits |= 8  # no photograph of the object
        if r.get("withdrawn"):
            flag_bits |= 16  # withdrawn from the index: kept for old links, hidden everywhere else
            search = ""
        labels["items"].append([title[:140], sub, STATUS_CODES.index(st) if st in STATUS_CODES else 0, flag_bits,
                                norm_space(search).lower()[:900],
                                OBJECT_TYPES.index(kind) if kind in OBJECT_TYPES else -1])
    (DATA_DIR / "labels.json").write_text(json.dumps(labels, ensure_ascii=False, separators=(",", ":")),
                                          encoding="utf-8")

    # Mosaic wall tooltips use the same titles as the records
    mj_path = DATA_DIR / "mosaic.json"
    if mj_path.exists():
        mj = json.loads(mj_path.read_text(encoding="utf-8"))
        mj["tiles"] = [t for t in mj.get("tiles", []) if not labels["items"][t[0]][3] & 16]
        mj["count"] = len(mj["tiles"])
        for t in mj["tiles"]:
            if len(t) >= 6:
                lab = labels["items"][t[0]]
                t[5] = lab[0] + (f" — {lab[1]}" if lab[1] else "")
        mj_path.write_text(json.dumps(mj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    for k, val in sorted(stats.items()):
        print(f"  {k:32s} {val:,}")
    print(f"records: {N:,} in {len(list(out_dir.glob('r*.json')))} shards; "
          f"labels.json {(DATA_DIR / 'labels.json').stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
