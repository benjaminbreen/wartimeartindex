#!/usr/bin/env python3
"""Draw the 1200×630 link-preview card for the home page (public/og/home.jpg) from the
wall thumbnails in mosaic.bin, with the site name on a paper band."""

import io
import json
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "public" / "data"
W, H, TILE, GAP = 1200, 630, 96, 6
PAPER, INK, MUTED = (244, 241, 234), (24, 23, 19), (104, 98, 88)


def main():
    meta = json.loads((DATA / "mosaic.json").read_text(encoding="utf-8"))
    buf = (DATA / "mosaic.bin").read_bytes()
    tiles = meta["tiles"]
    random.Random(1945).shuffle(tiles)

    card = Image.new("RGB", (W, H), PAPER)
    cols, rows = W // (TILE + GAP) + 1, H // (TILE + GAP) + 1
    it = iter(tiles)
    for r in range(rows):
        for c in range(cols):
            row = next(it)
            im = Image.open(io.BytesIO(buf[row[1] : row[1] + row[2]])).convert("RGB")
            im = ImageOps.fit(im, (TILE, TILE))
            card.paste(im, (c * (TILE + GAP) - 20, r * (TILE + GAP) - 30))

    band = Image.new("RGB", (W, 196), PAPER)
    card.paste(band, (0, H - 196))
    d = ImageDraw.Draw(card)
    d.line([(0, H - 196), (W, H - 196)], fill=INK, width=3)
    try:
        title = ImageFont.truetype("/System/Library/Fonts/Supplemental/Georgia.ttf", 62)
        small = ImageFont.truetype("/System/Library/Fonts/Supplemental/Courier New.ttf", 22)
    except OSError:
        title = small = ImageFont.load_default()
    d.text((56, H - 168), "The Wartime Art Index", font=title, fill=INK)
    d.text((58, H - 74), "36,877 PHOTOGRAPHS · AUCTIONS, LINZ, GÖRING, ERR · 1933–1945", font=small, fill=MUTED)
    d.rectangle([W - 84, H - 160, W - 56, H - 132], fill=(143, 47, 36))

    out = ROOT / "public" / "og" / "home.jpg"
    out.parent.mkdir(parents=True, exist_ok=True)
    card.save(out, quality=84, optimize=True, progressive=True)
    print(f"{out.relative_to(ROOT)}: {out.stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
