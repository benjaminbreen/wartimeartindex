"""Build the journey map used on ERR, Linz and Göring records: public/data/err_map.json.

The file holds one fixed map of western and central Europe on 1 January 1939, drawn in a Lambert
conformal conic projection (standard parallels 44° and 50°, central meridian 7°E):

  mask     land as a packed bit mask; the page draws the stipple dots from it
  coast    coastlines, as SVG path data
  borders  state borders, as SVG path data
  labels   country names: [text, x, y]
  nodes    towns, keyed by a short id: [x, y, name]
  places   every place string on the ERR cards that names a findable town: {string: [node id, unsure]}
  dhm      town patterns for the Linz and Göring provenance events: [[regex, node id], ...]. The page
           takes the text after the first " / " (the town in "Galerie Wimmer / München 1938"), or the
           whole value if there is none, folds accents and case, and uses the earliest match.
  returns  where a post-war return leg ends, by country: {country: [x, y, label text or null]}

Run after build_records.py, which writes the ERR place strings into the record shards.

  scripts/cache/.venv-atlas/bin/python scripts/build_err_map.py

Land and borders come from CShapes 2.0 (Schvitz, Girardin, Rüegger, Weidmann, Cederman and
Gleditsch, ETH Zurich; CC BY-NC-SA 4.0), downloaded from https://icr.ethz.ch/data/cshapes/ to
scripts/cache/cshapes/CShapes-2.0.geojson. CShapes keeps Austria as a separate state through
1938-45, so the German-Austrian border is left out here: on 1 January 1939 Austria had been part of
the Reich since March 1938. The Sudetenland is already inside Germany in CShapes from 30 September
1938. The derived border lines in err_map.json are shared under the same licence.

The gazetteer below works at town level. Paris street addresses, banks and depots in Paris and its
inner suburbs all become Paris. Strings that name a person or an office with no stated town (H.G.,
Dr. Lohse, DSK) get no point. A question mark on the card marks the point as unsure.
"""
from __future__ import annotations

import base64
import glob
import json
import math
import re
import unicodedata
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "public" / "data"
CSHAPES = ROOT / "scripts" / "cache" / "cshapes" / "CShapes-2.0.geojson"
OUT = DATA / "err_map.json"

BORDER_DATE = "1939-01-01"  # after the Munich agreement, before the occupation of Bohemia and Moravia

# Map frame: lon/lat box to show, output width in px, stipple spacing.
LON0, LON1, LAT0, LAT1 = -6.0, 22.0, 40.3, 55.0
WIDTH = 900
MASK = 2.0  # land mask cell, in map units

# Towns: id -> (name, lat, lon)
NODES = {
    "paris": ("Paris", 48.857, 2.352),
    "nikolsburg": ("Nikolsburg", 48.805, 16.638),
    "kogl": ("Kogl", 47.935, 13.475),
    "neuschwanstein": ("Neuschwanstein", 47.557, 10.750),
    "fussen": ("Füssen", 47.571, 10.701),
    "buxheim": ("Buxheim", 47.999, 10.135),
    "munich": ("Munich", 48.145, 11.567),
    "seisenegg": ("Seisenegg", 48.120, 14.860),
    "altaussee": ("Altaussee", 47.638, 13.762),
    # Château de Villette, owned by the Stern banking family from 1900.
    "pont_sainte_maxence": ("Pont-Sainte-Maxence", 49.302, 2.605),
    "berchtesgaden": ("Berchtesgaden", 47.631, 13.002),
    "neuwied": ("Neuwied", 50.430, 7.470),
    "nuremberg": ("Nuremberg", 49.452, 11.077),
    "wiesbaden": ("Wiesbaden", 50.078, 8.240),
    "bad_kissingen": ("Bad Kissingen", 50.199, 10.078),
    "meersburg": ("Mühlhofen", 47.725, 9.260),
    "essen": ("Essen", 51.456, 7.012),
    "berlin": ("Berlin", 52.520, 13.405),
    "laguenne": ("Laguenne", 45.243, 1.783),
    "mareil": ("Mareil-le-Guyon", 48.790, 1.860),
    "sourches": ("Sourches", 48.127, 0.031),
    "saint_germain": ("Saint-Germain-en-Laye", 48.898, 2.094),
    "draveil": ("Draveil", 48.685, 2.410),
    "ferrieres": ("Ferrières", 48.823, 2.705),
    "armainvilliers": ("Armainvilliers", 48.712, 2.730),
    "laversine": ("Laversine", 49.231, 2.457),
    "chambord": ("Chambord", 47.616, 1.517),
    "brissac": ("Brissac", 47.354, -0.448),
    "reux": ("Reux", 49.273, 0.146),
    "beaumesnil": ("Beaumesnil", 48.982, 0.700),
    "brinon": ("Brinon-sur-Sauldre", 47.568, 2.254),
    "meslay": ("Meslay-le-Vidame", 48.283, 1.460),
    "tours": ("Tours", 47.394, 0.685),
    "nantes": ("Nantes", 47.218, -1.554),
    "bordeaux": ("Bordeaux", 44.838, -0.579),
    "libourne": ("Libourne", 44.915, -0.244),
    "mont_de_marsan": ("Mont-de-Marsan", 43.890, -0.500),
    "nice": ("Nice", 43.703, 7.266),
    "brussels": ("Brussels", 50.850, 4.352),
    "amsterdam": ("Amsterdam", 52.370, 4.895),
    "heemstede": ("Heemstede", 52.350, 4.620),
    "the_hague": ("The Hague", 52.078, 4.300),
    "tilburg": ("Tilburg", 51.560, 5.091),
    "london": ("London", 51.507, -0.128),
    "florence": ("Florence", 43.770, 11.255),
    # Towns in the Linz and Göring records (Deutsches Historisches Museum).
    "vienna": ("Vienna", 48.208, 16.373),
    "dresden": ("Dresden", 51.050, 13.738),
    "hamburg": ("Hamburg", 53.551, 9.994),
    "dieren": ("Dieren", 52.052, 6.100),
    "cologne": ("Cologne", 50.938, 6.960),
    "lucerne": ("Lucerne", 47.050, 8.309),
    "rome": ("Rome", 41.903, 12.496),
    "naples": ("Naples", 40.852, 14.268),
    "frankfurt": ("Frankfurt", 50.110, 8.682),
    "leipzig": ("Leipzig", 51.340, 12.375),
    "dusseldorf": ("Düsseldorf", 51.227, 6.773),
    "carinhall": ("Carinhall", 52.990, 13.570),
    "rotterdam": ("Rotterdam", 51.924, 4.478),
    "turin": ("Turin", 45.070, 7.687),
    "heidelberg": ("Heidelberg", 49.399, 8.672),
    "nyenrode": ("Nyenrode", 52.170, 4.999),
    "bremen": ("Bremen", 53.079, 8.802),
    "stuttgart": ("Stuttgart", 48.776, 9.183),
    "wassenaar": ("Wassenaar", 52.143, 4.401),
    "salzburg": ("Salzburg", 47.809, 13.055),
    "haarlem": ("Haarlem", 52.387, 4.646),
    "utrecht": ("Utrecht", 52.091, 5.122),
    "darmstadt": ("Darmstadt", 49.873, 8.651),
    "zurich": ("Zurich", 47.377, 8.540),
    "antwerp": ("Antwerp", 51.219, 4.402),
    "gustrow": ("Güstrow", 53.793, 12.172),
    "aachen": ("Aachen", 50.776, 6.084),
    "karlsruhe": ("Karlsruhe", 49.007, 8.404),
    "prague": ("Prague", 50.075, 14.438),
    "basel": ("Basel", 47.560, 7.588),
    "milan": ("Milan", 45.464, 9.190),
    "arnhem": ("Arnhem", 51.985, 5.899),
    "venice": ("Venice", 45.440, 12.316),
    "hilversum": ("Hilversum", 52.223, 5.176),
    "budapest": ("Budapest", 47.498, 19.040),
    "braunschweig": ("Braunschweig", 52.269, 10.521),
    "regensburg": ("Regensburg", 49.013, 12.102),
    "genoa": ("Genoa", 44.405, 8.946),
    "leiden": ("Leiden", 52.160, 4.497),
    "luxembourg": ("Luxembourg", 49.611, 6.130),
    "chemnitz": ("Chemnitz", 50.828, 12.921),
    "otterlo": ("Otterlo", 52.100, 5.773),
    "mannheim": ("Mannheim", 49.487, 8.466),
    "hannover": ("Hanover", 52.375, 9.732),
    "mauterndorf": ("Mauterndorf", 47.135, 13.678),
    "mainz": ("Mainz", 50.000, 8.271),
    "konigsberg": ("Königsberg", 54.710, 20.452),
    "garmisch": ("Garmisch", 47.492, 11.095),
    "potsdam": ("Potsdam", 52.391, 13.065),
    "magdeburg": ("Magdeburg", 52.120, 11.628),
    "bologna": ("Bologna", 44.494, 11.343),
    "cannes": ("Cannes", 43.552, 7.017),
    "monaco": ("Monte Carlo", 43.740, 7.427),
    "graz": ("Graz", 47.071, 15.439),
    "innsbruck": ("Innsbruck", 47.269, 11.404),
    "warsaw": ("Warsaw", 52.230, 21.012),
    "breslau": ("Breslau", 51.108, 17.039),
    "posen": ("Posen", 52.406, 16.925),
    "brunn": ("Brünn", 49.195, 16.608),
    "troppau": ("Troppau", 49.938, 17.903),
    "strasbourg": ("Strasbourg", 48.573, 7.752),
    "bern": ("Bern", 46.948, 7.447),
    "lausanne": ("Lausanne", 46.520, 6.633),
    "kiel": ("Kiel", 54.323, 10.123),
    "lubeck": ("Lübeck", 53.866, 10.687),
    "dortmund": ("Dortmund", 51.514, 7.468),
    "duisburg": ("Duisburg", 51.435, 6.763),
    "wuppertal": ("Wuppertal", 51.256, 7.150),
    "krefeld": ("Krefeld", 51.339, 6.586),
    "trier": ("Trier", 49.750, 6.637),
    "bad_ischl": ("Bad Ischl", 47.711, 13.620),
    "starnberg": ("Starnberg", 47.999, 11.340),
    "tegernsee": ("Tegernsee", 47.712, 11.758),
    "kremsmunster": ("Kremsmünster", 48.054, 14.130),
    "laren": ("Laren", 52.257, 5.226),
    "amersfoort": ("Amersfoort", 52.156, 5.388),
    "eindhoven": ("Eindhoven", 51.441, 5.470),
    "deventer": ("Deventer", 52.255, 6.163),
    "enschede": ("Enschede", 52.221, 6.893),
    "bruges": ("Bruges", 51.209, 3.225),
    "jena": ("Jena", 50.927, 11.589),
    "dessau": ("Dessau", 51.835, 12.246),
    "meissen": ("Meissen", 51.163, 13.473),
    "kaiserslautern": ("Kaiserslautern", 49.444, 7.769),
    "kassel": ("Kassel", 51.312, 9.479),
    "wurzburg": ("Würzburg", 49.791, 9.953),
    "coburg": ("Coburg", 50.258, 10.964),
    "augsburg": ("Augsburg", 48.371, 10.898),
    "belgrade": ("Belgrade", 44.787, 20.457),
}

# Linz and Göring events: (regex on folded text, node). Folding keeps ß, so patterns avoid it.
DHM_RULES: list[tuple[str, str]] = [
    (r"munchen|muenchen|munich|fuhrerbau|central collecting point|bay(?:\.|erische)? staatsgem", "munich"),
    (r"\bwien\b|vienna", "vienna"), (r"berlin", "berlin"), (r"paris|neuilly|boulogne", "paris"),
    (r"amsterdam", "amsterdam"), (r"den haag|\bhaag\b|gravenhage|the hague|scheveningen", "the_hague"),
    (r"dresden", "dresden"), (r"hamburg", "hamburg"), (r"dieren", "dieren"), (r"florenz|florence", "florence"),
    (r"koln|cologne", "cologne"), (r"brussel|bruxelles|uccle", "brussels"), (r"luzern|lucerne", "lucerne"),
    (r"\brom\b|\brome\b", "rome"), (r"wiesbaden", "wiesbaden"), (r"neapel|naples", "naples"),
    (r"london", "london"), (r"nyenrode", "nyenrode"), (r"frankfurt", "frankfurt"), (r"bordeaux", "bordeaux"),
    (r"leipzig", "leipzig"), (r"dusseldorf", "dusseldorf"), (r"carinhall|carinahll", "carinhall"),
    (r"rotterdam", "rotterdam"), (r"turin|torino", "turin"), (r"heidelberg", "heidelberg"), (r"bremen", "bremen"),
    (r"stuttgart", "stuttgart"), (r"wassenaar", "wassenaar"), (r"salzburg", "salzburg"), (r"haarlem|haarmlem", "haarlem"),
    (r"utrecht", "utrecht"), (r"nizza|\bnice\b", "nice"), (r"darmstadt", "darmstadt"), (r"zurich", "zurich"),
    (r"antwerpen|antwerp", "antwerp"), (r"gustrow", "gustrow"), (r"aachen", "aachen"), (r"karlsruhe", "karlsruhe"),
    (r"\bprag\b|prague", "prague"), (r"\bbasel\b", "basel"), (r"mailand|milan", "milan"), (r"arnhem", "arnhem"),
    (r"venedig|venice", "venice"), (r"hilversum", "hilversum"), (r"budapest", "budapest"),
    (r"braunschweig", "braunschweig"), (r"regensburg", "regensburg"), (r"genua|genoa", "genoa"), (r"leiden", "leiden"),
    (r"luxemburg", "luxembourg"), (r"chemnitz", "chemnitz"), (r"otterlo", "otterlo"), (r"mannheim", "mannheim"),
    (r"hannover", "hannover"), (r"mauterndorf", "mauterndorf"), (r"\bmainz\b", "mainz"), (r"konigsberg", "konigsberg"),
    (r"garmisch", "garmisch"), (r"potsdam", "potsdam"), (r"magdeburg", "magdeburg"), (r"bologna", "bologna"),
    (r"cannes", "cannes"), (r"monte carlo|monaco", "monaco"), (r"\bgraz\b", "graz"), (r"innsbruck", "innsbruck"),
    (r"warschau|warsaw", "warsaw"), (r"breslau", "breslau"), (r"\bposen\b", "posen"),
    (r"brunn\b", "brunn"), (r"troppau", "troppau"), (r"stra.{0,2}burg|strasbourg", "strasbourg"), (r"\bbern\b", "bern"),
    (r"lausanne", "lausanne"), (r"\bkiel\b", "kiel"), (r"lubeck", "lubeck"), (r"dortmund", "dortmund"),
    (r"duisburg", "duisburg"), (r"wuppertal|barmen|elberfeld", "wuppertal"), (r"krefeld", "krefeld"), (r"\btrier\b", "trier"),
    (r"\bischl\b", "bad_ischl"), (r"starnberg", "starnberg"), (r"tegernsee", "tegernsee"), (r"kremsmunster", "kremsmunster"),
    (r"\blaren\b", "laren"), (r"amersfoort", "amersfoort"), (r"eindhoven", "eindhoven"), (r"deventer", "deventer"),
    (r"enschede", "enschede"), (r"brugge|bruges", "bruges"), (r"\bjena\b", "jena"), (r"dessau", "dessau"),
    (r"meissen|mei.en\b", "meissen"), (r"kaiserslautern", "kaiserslautern"), (r"kassel", "kassel"), (r"wurzburg", "wurzburg"),
    (r"bei coburg|^coburg\b", "coburg"), (r"augsburg", "augsburg"), (r"belgrad", "belgrade"), (r"heemstede|heemstde|hemmstede", "heemstede"),
    (r"aussee", "altaussee"), (r"berchtesgaden|obersalzberg", "berchtesgaden"), (r"draveil", "draveil"),
    (r"brissac", "brissac"), (r"armainvilliers|araimvillers", "armainvilliers"), (r"chateau de villette", "pont_sainte_maxence"),
    (r"nurnberg|nuremberg", "nuremberg"), (r"bad kissingen", "bad_kissingen"), (r"\bessen\b", "essen"),
]
DHM_RE = [(re.compile(p), n) for p, n in DHM_RULES]


def fold_js(s: str) -> str:
    """Fold as the page does: NFKD, drop combining marks, lower case."""
    s = unicodedata.normalize("NFKD", s)
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


def resolve_dhm(value: str) -> str | None:
    text = value.split(" / ", 1)[1] if " / " in value else value
    f = fold_js(text)
    best = None
    for rx, node in DHM_RE:
        m = rx.search(f)
        if m and (best is None or m.start() < best[0]):
            best = (m.start(), node)
    return best[1] if best else None


# Where a post-war return leg ends: (lon, lat, the map's label for that country or None).
RETURNS = {
    "France": (2.2, 46.4, "FRANCE"),
    "Belgium": (4.6, 50.55, "BELGIUM"),
    "the Netherlands": (5.7, 52.75, "NETHERLANDS"),
    "Luxembourg": (6.1, 49.62, "LUX."),
    "Austria": (14.6, 47.45, None),
    "Italy": (12.4, 43.3, "ITALY"),
    "Czechoslovakia": (15.6, 49.45, "CZECHO-SLOVAKIA"),
    "Yugoslavia": (17.0, 44.6, "YUGOSLAVIA"),
    "Poland": (18.8, 52.3, "POLAND"),
    "Hungary": (19.2, 47.2, "HUNGARY"),
    "Switzerland": (8.1, 46.75, "SWITZERLAND"),
}

# Place string -> town. First match wins, so towns named inside a Paris-looking string come first.
RULES: list[tuple[str, str]] = [
    (r"nikolsburg", "nikolsburg"),
    (r"\bkogl\b", "kogl"),
    (r"neuschwanstein|hohenschwangau|hofenschwangau", "neuschwanstein"),
    (r"fussen|fuessen", "fussen"),
    (r"buxheim", "buxheim"),
    (r"fu\w*rerbau|munich|munchen|central collecting point|\bccp\b", "munich"),
    (r"seiss?enegg", "seisenegg"),
    # "Lager Peter" was the ERR's code name for its repository in the Altaussee salt mine.
    (r"\b(?:alt|bad )?aussee\b|lager peter", "altaussee"),
    # Not Paris's La Villette: the cards add "(Oise)".
    (r"villette \(oise\)", "pont_sainte_maxence"),
    (r"berchtesgaden", "berchtesgaden"),
    (r"neuwied", "neuwied"),
    (r"nurnberg|nuremberg", "nuremberg"),
    (r"wiesbaden", "wiesbaden"),
    (r"bad kissingen", "bad_kissingen"),
    (r"meersburg", "meersburg"),
    (r"\bessen\b", "essen"),
    (r"berlin", "berlin"),
    (r"laguenne|chambon", "laguenne"),
    (r"sourches", "sourches"),
    (r"mareil", "mareil"),
    (r"saint-germain-en-laye", "saint_germain"),
    (r"draveil", "draveil"),
    (r"ferrieres", "ferrieres"),
    (r"armainvilliers", "armainvilliers"),
    (r"laversine", "laversine"),
    (r"chambord", "chambord"),
    (r"brissac", "brissac"),
    (r"\breux\b", "reux"),
    (r"beaumesnil", "beaumesnil"),
    (r"brinon", "brinon"),
    (r"meslay", "meslay"),
    (r"^tours$", "tours"),
    (r"nantes", "nantes"),
    (r"libourne", "libourne"),
    (r"bordeaux|floirac", "bordeaux"),
    (r"mont-de-marsan", "mont_de_marsan"),
    (r"\bnice\b|nizza", "nice"),
    (r"brux|brussel|brussels|uccle|einsatzstab rr belg", "brussels"),
    (r"heemstede", "heemstede"),
    (r"amsterdam", "amsterdam"),
    (r"den haag|the hague", "the_hague"),
    (r"tilburg", "tilburg"),
    (r"london", "london"),
    (r"florence", "florence"),
    # Paris last: the city itself, its inner suburbs, and the Paris depots and offices named without a town.
    (r"paris|neuilly|boulogne|pantin|jeu de paume|louvre|dienststelle westen|german embassy|m-aktion"
     r"|banque de france|\bchase\b|hotel commodore|gare de l.est|bedel|maison chenue|avenue d.?iena"
     r"|galerie kramer|rue de la faisanderie|avenue de friedland|rue de la terrasse", "paris"),
]
RULES_RE = [(re.compile(p), n) for p, n in RULES]


def fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s).strip()


def resolve(place: str) -> tuple[str, bool] | None:
    f = fold(place)
    for rx, node in RULES_RE:
        if rx.search(f):
            return node, "?" in place
    return None


# Projection: Lambert conformal conic on a sphere.
P1, P2, LAM0, PHI0 = map(math.radians, (44.0, 50.0, 7.0, 48.0))
N = math.log(math.cos(P1) / math.cos(P2)) / math.log(math.tan(math.pi / 4 + P2 / 2) / math.tan(math.pi / 4 + P1 / 2))
F = math.cos(P1) * math.tan(math.pi / 4 + P1 / 2) ** N / N
RHO0 = F / math.tan(math.pi / 4 + PHI0 / 2) ** N


def lcc(lon: float, lat: float) -> tuple[float, float]:
    rho = F / math.tan(math.pi / 4 + math.radians(lat) / 2) ** N
    th = N * (math.radians(lon) - LAM0)
    return rho * math.sin(th), RHO0 - rho * math.cos(th)


def frame():
    # The box's edges in projected units. Land outside the lon/lat box is drawn too, so the corners fill.
    x0 = max(lcc(LON0, LAT0)[0], lcc(LON0, LAT1)[0])
    x1 = min(lcc(LON1, LAT0)[0], lcc(LON1, LAT1)[0])
    y0 = max(lcc(LON0, LAT0)[1], lcc(LON1, LAT0)[1])
    y1 = lcc((LON0 + LON1) / 2, LAT1)[1]
    k = WIDTH / (x1 - x0)
    height = round((y1 - y0) * k)

    def to_px(lon, lat):
        x, y = lcc(lon, lat)
        return (x - x0) * k, (y1 - y) * k

    return to_px, height


def states_on(date: str) -> list[tuple[str, list[list[list[tuple[float, float]]]]]]:
    """(name, polygons) for each state on `date` whose outline reaches the map box."""
    gj = json.loads(CSHAPES.read_text())
    out = []
    for f in gj["features"]:
        p = f["properties"]
        start = f"{p['gwsyear']:04d}-{p['gwsmonth']:02d}-{p['gwsday']:02d}"
        end = f"{p['gweyear']:04d}-{p['gwemonth']:02d}-{p['gweday']:02d}"
        if not (start <= date <= end):
            continue
        g = f["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        polys = [[[(float(x), float(y)) for x, y in r] for r in poly] for poly in polys]
        if any(LON0 - 4 < x < LON1 + 4 and LAT0 - 4 < y < LAT1 + 4 for poly in polys for x, y in poly[0]):
            out.append((p["cntry_name"], polys))
    return out


# States drawn as one: Austria was part of the Reich from March 1938.
MERGED = {"Austria": "Germany (Prussia)"}


def land_mask(states, to_px, height):
    """Land as a bit mask with one cell per MASK map units, row by row, packed and base64-encoded.
    The page spaces the stipple dots itself, so they stay the same size on screen at any zoom."""
    ss = 4
    img = Image.new("L", (WIDTH * ss, height * ss), 0)
    d = ImageDraw.Draw(img)
    for _, polys in states:
        for poly in polys:
            for j, r in enumerate(poly):
                d.polygon([tuple(v * ss for v in to_px(x, y)) for x, y in r], fill=255 if j == 0 else 0)
    a = np.asarray(img)
    cols, rows = math.ceil(WIDTH / MASK), math.ceil(height / MASK)
    ys = np.minimum(((np.arange(rows) + 0.5) * MASK * ss).astype(int), a.shape[0] - 1)
    xs = np.minimum(((np.arange(cols) + 0.5) * MASK * ss).astype(int), a.shape[1] - 1)
    bits = (a[np.ix_(ys, xs)] > 0).astype(np.uint8).ravel()
    return cols, rows, base64.b64encode(np.packbits(bits).tobytes()).decode()


def simplify(pts, tol):
    """Douglas-Peucker on projected points."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x1, y1), (x2, y2) = pts[i], pts[j]
        dx, dy = x2 - x1, y2 - y1
        n = math.hypot(dx, dy) or 1e-9
        best, bi = 0.0, -1
        for k in range(i + 1, j):
            x, y = pts[k]
            dist = abs(dy * (x - x1) - dx * (y - y1)) / n if n > 1e-9 else math.hypot(x - x1, y - y1)
            if dist > best:
                best, bi = dist, k
        if best > tol and bi > 0:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


def lines(states, to_px, height):
    """Split every outline into coast (one state) and border (two states) runs, as SVG path data."""
    key = lambda a, b: (a, b) if a <= b else (b, a)
    rnd = lambda p: (round(p[0], 4), round(p[1], 4))
    owners: dict = {}
    for name, polys in states:
        for poly in polys:
            for r in poly:
                for a, b in zip(r, r[1:]):
                    owners.setdefault(key(rnd(a), rnd(b)), set()).add(name)
    seen = set()
    coast, border = [], []

    def emit(run, kind):
        if len(run) < 2:
            return
        pts = [to_px(x, y) for x, y in run]
        if not any(-20 < x < WIDTH + 20 and -20 < y < height + 20 for x, y in pts):
            return
        pts = simplify(pts, 0.35)
        (coast if kind == "coast" else border).append("M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in pts))

    for name, polys in states:
        for poly in polys:
            for r in poly:
                run, kind = [], None
                for a, b in zip(r, r[1:]):
                    k = key(rnd(a), rnd(b))
                    raw = owners[k]
                    merged = {MERGED.get(n, n) for n in raw}
                    if k in seen:
                        c = None
                    elif len(merged) >= 2:
                        c = "border"
                    elif len(raw) >= 2:
                        c = None  # the old German-Austrian border
                    else:
                        c = "coast"
                    seen.add(k)
                    if c != kind:
                        emit(run, kind) if kind else None
                        run, kind = ([a] if c else []), c
                    if c:
                        run.append(b)
                emit(run, kind) if kind else None
    return "".join(coast), "".join(border)


# Country labels for the border date, placed by hand: (text, lon, lat)
LABELS = [
    ("FRANCE", 2.2, 46.4),
    ("BELGIUM", 4.6, 50.55),
    ("NETHERLANDS", 5.7, 52.75),
    ("GERMAN REICH", 10.4, 51.0),
    ("SWITZERLAND", 8.1, 46.75),
    ("ITALY", 12.4, 43.3),
    ("CZECHO-SLOVAKIA", 15.6, 49.45),
    ("UNITED KINGDOM", -1.6, 52.4),
    ("POLAND", 18.8, 52.3),
    ("HUNGARY", 19.2, 47.2),
    ("YUGOSLAVIA", 17.0, 44.6),
    ("SPAIN", -3.5, 42.3),
    ("LUX.", 6.1, 49.62),
]


def main():
    to_px, height = frame()
    states = states_on(BORDER_DATE)
    print("States on", BORDER_DATE, ":", ", ".join(sorted(n for n, _ in states)))
    mcols, mrows, mask = land_mask(states, to_px, height)
    coast, bd = lines(states, to_px, height)

    places = {}
    counts = {}
    for f in sorted(glob.glob(str(DATA / "records" / "r*.json"))):
        for r in json.loads(Path(f).read_text()):
            if r.get("src") != 3:
                continue
            for s in [r.get("intake", "")] + [m.get("place", "") for m in r.get("moves", [])]:
                if s and s not in places:
                    hit = resolve(s)
                    places[s] = [hit[0], 1 if hit[1] else 0] if hit else None
                if s:
                    counts[s] = counts.get(s, 0) + 1
    mapped = {k: v for k, v in places.items() if v}

    # Linz and Göring: coverage of the town patterns, for the report only.
    dhm_hits, dhm_total, dhm_used, dhm_miss = 0, 0, set(), {}
    for f in sorted(glob.glob(str(DATA / "records" / "r*.json"))):
        for r in json.loads(Path(f).read_text()):
            if r.get("src") not in (1, 2):
                continue
            for e in r.get("events") or []:
                if e["k"] not in ("prior", "delivery", "confiscation", "forced_sale", "last_location", "today") or not e["value"]:
                    continue
                dhm_total += 1
                node = resolve_dhm(e["value"])
                if node:
                    dhm_hits += 1
                    dhm_used.add(node)
                else:
                    dhm_miss[e["value"]] = dhm_miss.get(e["value"], 0) + 1
    print(f"Linz/Göring: {dhm_hits} of {dhm_total} place-bearing events placed; {len(dhm_used)} towns")
    print("Most frequent unplaced:", "; ".join(f"{s} ({n})" for s, n in sorted(dhm_miss.items(), key=lambda x: -x[1])[:20]))

    used = sorted({v[0] for v in mapped.values()} | {n for _, n in DHM_RULES})
    total = sum(counts.values())
    covered = sum(n for s, n in counts.items() if places.get(s))
    print(f"{len(mapped)} of {len(places)} place strings mapped; {covered} of {total} mentions; {len(used)} towns")
    unmapped = sorted(((n, s) for s, n in counts.items() if not places.get(s)), reverse=True)
    print("Most frequent unmapped:", "; ".join(f"{s} ({n})" for n, s in unmapped[:25]))

    nodes = {}
    for k in used:
        name, lat, lon = NODES[k]
        x, y = to_px(lon, lat)
        nodes[k] = [round(x, 1), round(y, 1), name]
    labels = []
    for text, lon, lat in LABELS:
        x, y = to_px(lon, lat)
        if 0 < x < WIDTH and 0 < y < height:
            labels.append([text, round(x), round(y)])

    out = {
        "w": WIDTH,
        "h": height,
        "mask": {"cell": MASK, "cols": mcols, "rows": mrows, "bits": mask},
        "coast": coast,
        "borders": bd,
        "border_date": BORDER_DATE,
        "labels": labels,
        "nodes": nodes,
        "places": mapped,
        "dhm": DHM_RULES,
        "returns": {c: [*map(lambda v: round(v), to_px(lon, lat)), lab] for c, (lon, lat, lab) in RETURNS.items()},
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"Wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB, {WIDTH}x{height})")


if __name__ == "__main__":
    main()
