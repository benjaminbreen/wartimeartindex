"""Portraits and logos for the Names pages, from Wikidata and Wikimedia Commons.

Reads the Wikidata item chosen for each name in NAME_QIDS below, takes the item's image (P18) or logo (P154),
and asks Commons for thumbnails (330px for the name's page, 120px for the list) and the file's author and licence. Writes scripts/name_images.json, which
build_names.py reads. Images are not downloaded: pages show Commons' own thumbnails, with a credit line.

Each Wikidata item below was chosen by Claude (AI) from a search on the name, by checking the item's
description and dates against the records (December 2026), and each image was looked at. Some were left
out on purpose: the Fritz Mannheimer item's picture shows Josephine Baker; the Seligmann and Halphen
portraits show family members who died before the war, not the owners named in these records; and the
Nathan Katz and Pieter de Boer with pictures are other people of the same name. Names not listed
have no item with an image, or no item that could be told apart from someone else of the same name; their
pages show a photograph of a work from their records instead.

Run (needs network access)
  scripts/cache/.venv-atlas/bin/python scripts/fetch_name_images.py
"""

import html as htmllib
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "scripts" / "name_images.json"
UA = {"User-Agent": "WartimeArtIndex/1.0 (provenance research site; https://www.wartimeartindex.app)"}

# name id -> Wikidata item
NAME_QIDS = {
    # with a portrait, building or logo
    "walter-andreas-hofer": "Q18602666",
    "karl-haberstock": "Q1731388",
    "hildebrand-gurlitt": "Q15126735",
    "erhard-goepel": "Q1350820",
    "heinrich-hoffmann": "Q57437",  # Hitler's photographer, not the psychiatrist of the same name
    "erich-gritzbach": "Q108943",
    "kurt-walter-bachstitz": "Q16185206",
    "hans-wendland": "Q19661388",
    "paul-cassirer": "Q65351",
    "hermann-goering": "Q47906",
    "emmy-goering": "Q60763",
    "adolf-hitler": "Q352",
    "gerdy-troost": "Q89820",
    "david-david-weill": "Q1174166",
    "fritz-gutmann": "Q5503811",
    "rothschild-paris": "Q159386",
    "alois-miedl": "Q18639521",
    "kajetan-muehlmann": "Q93890",
    "alessandro-contini-bonacossi": "Q3609940",
    "bruno-lohse": "Q89582",
    "jacques-goudstikker": "Q127564",
    "alphonse-kann": "Q4735374",
    "frits-lugt": "Q1465270",
    "lanz": "Q117732",  # Otto Lanz (1865-1935); his heirs sold the collection
    "van-beuningen": "Q2274956",
    "franz-koenigs": "Q89260",
    "kuehlmann": "Q216109",
    "dorotheum": "Q668545",
    "hugo-helbing": "Q15550099",
    "lempertz": "Q1272748",
    "rudolph-lepke": "Q2174442",  # the founder; the firm's own item has no picture
    "frederik-muller": "Q2379463",  # the founder
    "christies": "Q15712734",  # the King Street saleroom
    "hotel-drouot": "Q3145483",
    "museo-nazionale-naples": "Q637248",
    "uffizi": "Q51252",
    "wolfgang-gurlitt": "Q89304",  # Corinth's 1917 portrait of him
    # a Wikidata item but no picture: linked from the page only
    "maria-almas-dietrich": "Q1308305",
    "theo-hermsen": "Q66619234",
    "d-a-hoogendijk": "Q55747441",
    "louis-rothschild-vienna": "Q87392",
    "georges-wildenstein": "Q215626",  # its picture shows Nathan and Georges together; not used
    "caroline-stern": "Q75527116",
    "paul-graupe": "Q30010447",
    "oskar-bondy": "Q15428578",
    "xaver-scheidwimmer": "Q125165289",
    "victor-mandl": "Q48013799",
    "gustav-cramer": "Q97393718",
    "nathan-and-benjamin-katz": "Q54957364",
    "hugo-engel": "Q69010980",
    "st-lucas": "Q53678062",
    "c-g-boerner": "Q47035200",
    "heinrich-hahn": "Q63633720",
    "s-kende": "Q15843906",
    "err": "Q673751",
}

# Items whose picture is not used, though Wikidata has one.
SKIP_PICTURE = {"georges-wildenstein"}


def get(url):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                return json.load(r)
        except Exception:
            time.sleep(2 + attempt * 2)
    raise RuntimeError(f"could not fetch {url}")


def plain(text):
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", "", text or ""))).strip()


def clean_artist(a):
    """Commons' author field, tidied for a one-line credit."""
    if re.match(r"Bundesarchiv[ _]Bild", a):
        return "Bundesarchiv"
    if not a or re.fullmatch(r"(?i)((unknown|anonymous)( author| photographer)?|unidentified photographer|ohne fotograf|unknown \(.*\)|anonymous photographer.*)+", a):
        return "author unknown"
    return a


def main():
    out = {}
    for nid, qid in NAME_QIDS.items():
        ent = get(
            "https://www.wikidata.org/w/api.php?"
            + urllib.parse.urlencode({"action": "wbgetentities", "ids": qid, "props": "claims|labels|descriptions", "languages": "en", "format": "json"})
        )["entities"][qid]
        claims = ent.get("claims", {})
        file = kind = None
        for prop, k in (("P18", "image"), ("P154", "logo")):
            if prop in claims and nid not in SKIP_PICTURE:
                file = claims[prop][0]["mainsnak"]["datavalue"]["value"]
                kind = k
                break
        base = {
            "qid": qid,
            "label": ent.get("labels", {}).get("en", {}).get("value", ""),
            "description": ent.get("descriptions", {}).get("en", {}).get("value", ""),
        }
        if not file:
            out[nid] = base
            print(f"  {nid}: {qid} (no picture)")
            continue
        info = get(
            "https://commons.wikimedia.org/w/api.php?"
            + urllib.parse.urlencode(
                {
                    "action": "query",
                    "titles": f"File:{file}",
                    "prop": "imageinfo",
                    "iiprop": "url|extmetadata",
                    "iiurlwidth": 330,  # Commons serves only set widths: 120, 250, 330, 500, 960…
                    "format": "json",
                }
            )
        )
        page = next(iter(info["query"]["pages"].values()))
        ii = page["imageinfo"][0]
        meta = ii.get("extmetadata", {})
        large = ii["thumburl"]
        out[nid] = {
            **base,
            "kind": kind,
            "file": file,
            "page": ii["descriptionurl"],
            "large": large,
            "thumb": re.sub(r"/\d+px-", "/120px-", large) if "/thumb/" in large else large,
            "artist": clean_artist(plain(meta.get("Artist", {}).get("value"))),
            "license": plain(meta.get("LicenseShortName", {}).get("value")),
            "license_url": plain(meta.get("LicenseUrl", {}).get("value")),
        }
        print(f"  {nid}: {file} ({out[nid]['license']})")
        time.sleep(0.3)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {len(out)} images to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
