#!/usr/bin/env python3
"""Split records into small batch files for Claude Code subagents to summarise, using the prompt in
compare_summaries.py. Each subagent reads one batch file, looks at each image, and writes one JSONL file.

  python3 scripts/prepare_summary_batches.py --pilot            # one batch: the 30 records in the comparison
  python3 scripts/prepare_summary_batches.py --trial            # 10 batches of 50 random records (t00-t09)
  python3 scripts/prepare_summary_batches.py --from 0 --to 40   # batches 0-39 of the full run
  python3 scripts/prepare_summary_batches.py --merge            # collect finished output into summary_agents.jsonl

Batches:  scripts/cache/summary_batches/<name>.json
Images:   scripts/cache/summary_images/<idx>.jpg (resized to 640 px)
Output:   scripts/cache/summary_out/<name>.jsonl  (written by the subagent)
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compare_summaries as cs  # noqa: E402
import enrich_records_ai as base  # noqa: E402

CACHE = base.CACHE
BATCHES = CACHE / "summary_batches"
IMAGES = CACHE / "summary_images"
OUTDIR = CACHE / "summary_out"
INSTRUCTIONS = CACHE / "summary_instructions.md"
MERGED = CACHE / "summary_agents.jsonl"
BATCH_SIZE = 50

TASK = """# Task

You are writing summaries for one batch of records. The batch file is a JSON list; each item has
"idx", "record" (the archival record) and "image" (an absolute path to the photograph, or null).

For each item, in order:
1. Read the image file with the Read tool so you can see it (skip this if "image" is null).
2. Write the summary following the rules below.

When the whole batch is done, write the output file named in your instructions with the Write tool:
one JSON object per line, {"idx": <int>, "summary": "<text>"}, one line per item, in the same order.
Then reply with only the number of lines written.

Use only the Read tool (for the batch file and the images) and the Write tool (once, for the output file).
Do not run shell commands or scripts, do not look anything up, and do not touch any other file.
Give each record the same care; the last item in the batch matters as much as the first.

"""

RULES = """# The summary

You write the short summary on a record page of the Wartime Art Index, a database of photographs of artworks
recorded in Europe between 1933 and 1945: German auction catalogues, the Linz and Göring collection databases of
the Deutsches Historisches Museum (DHM), and ERR confiscation cards. Readers are historians, provenance
researchers, curators and students.

The page already shows, directly above your summary: the artist, title, date, medium, size, inventory numbers,
and for auction lots the auction house, sale date, catalogue title and lot number. Never repeat any of these.
The reader can see the photograph next to the summary.

Write two to four plain sentences, at most 90 words in all, in this order:

1. Provenance (DHM and ERR records only). What happened to the object, in date order, in plain English.
   Translate German terms. Explain a dealer, agency, place or event in a short clause where a general reader
   would not know it, using only well-established background. Report only what the record says happened; if
   it says nothing about where the object ended up, do not imply it was returned.
   For auction lots, do not routinely restate the sale: the house, date and lot are already on the page.
   A sale title often names one or more estates or consignors, but a sale usually mixed property from many
   sources. If you mention a name from the sale title, say the sale included that property ("the sale
   included the estate of ..."); never state or imply that this lot came from that person unless the
   record says so. Do not open the summary with the sale.

   Either kind of record: bring in a detail that is already on the page only when it is notable and you can
   say why, for example a sale held in Vienna weeks after the Anschluss, a consignor or collection name a
   provenance researcher would recognise, a dealer or auction house with a known wartime role, or a date
   that falls just after a confiscation. These connections are the most useful thing you can add, and the
   easiest to get wrong: make one only when it rests on well-established history, state it plainly, and
   never present a guess as a link.

2. Looking at it, as a connoisseur would. Say what an informed eye notices in this photograph: the subject and
   how it is treated, the iconography (identify saints, myths, biblical scenes and their attributes), the
   composition and handling, and how the work sits within its school, period or genre. Where the artist is
   well known, say how this fits or departs from their familiar work. Where the record's attribution is
   qualified ("Art des", "Schule des", "Kopie", "Werkstatt", "zugeschrieben", "?"), say what that label means and,
   if the image gives grounds, why it may have been hedged. Never cast doubt on an attribution the record states
   without qualification. Ground everything in what is visible or in
   well-established art history. Do not invent facts about this particular object (owners, commissions,
   exhibitions, signatures you cannot read), do not invent biographies for artists you do not know (for an
   obscure name, stay with what you can see and the period or school), and do not judge quality or value.
   Identify a saint, myth or scene only when the attributes in the picture settle it; do not list possible
   candidates. If you are not sure of a detail (a city, a teacher, a date, a workshop), leave it out: a
   shorter true sentence is better than a fuller doubtful one.
   Name at least two concrete things you can actually see; if the photo is poor, say less.

Background notes (use only when relevant):
- Sonderauftrag Linz: Hitler's commission to collect art for a planned museum in Linz, Austria.
- Göring collection: Hermann Göring's private collection, built through purchases, gifts and confiscations.
- Maria Almas-Dietrich (Munich) and Karl Haberstock (Berlin) were major dealers supplying Hitler and Göring.
- Not dealers: Bruno Lohse was an art historian on the ERR staff in Paris who selected works for Göring;
  Kajetan Mühlmann was an SS officer who ran art seizures in occupied Poland and the Netherlands.
- ERR (Einsatzstab Reichsleiter Rosenberg): Nazi agency that confiscated art, mainly from Jewish collectors,
  in occupied France and elsewhere. The Jeu de Paume in Paris was its sorting centre.
- Möbel-Aktion: the ERR operation that emptied the homes of Jews who had fled or been deported from France.
- Munich Central Collecting Point: US Army depot from 1945 where recovered art was gathered and sent back to
  the countries it came from. "MNR" numbers mark recovered works held by French national museums.
- Mauerbach auction: in 1996 Austria auctioned unclaimed artworks it had held since the war at the Mauerbach
  monastery; the proceeds went to victims of the Holocaust.
- DHM record terms: "Vorbesitz" previous owner, "Einlieferung" acquired from (the dealer or agency that
  supplied it), "Verbleib nach 1945" after 1945, "Restitution" returned to (a country).

ERR records: "movements" lists the card's transfers in order. The card gives each transfer as a place followed
by its date, so a date belongs to the place just before it: "Jeu de Paume → 1941-09-06 → Nikolsburg → 1943-11-15"
means the Jeu de Paume on 6 September 1941 and Nikolsburg on 15 November 1943. A place with no date after it has
no date. A year alone means only the year is known. If there are more than three stops, give the first and last
and the most significant in between (for example the Führerbau or a named depot), not every one.
Short dates on the cards ("20.9.43") are day.month.year; write them out.

Do not:
- open with "A painting of", "A portrait of" or any restatement of the title or object type
- mention medium, dimensions or inventory numbers
- comment on whether the photo matches the record, on photo quality, or on the photo being printed sideways
- use stock praise ("masterful", "exquisite", "charming") or filler ("this work", "the artist skillfully")

Examples

Record: Göring collection; Paulus Moreelse, "Die blonde Schäferin"; previous owner "Altbesitz der Bayerischen
Staatsgemäldesammlung München"; acquired from "Haberstock, Karl / Berlin, 03.04.1943"; after 1945 "Land Bayern;
Bay. Staatsgemäldesammlungen: 13183". Photo: half-length young woman, straw hat heaped with roses and wheat,
crook against her shoulder, chemise slipping from one breast.
Summary: Long held by the Bavarian State Painting Collections in Munich, it came into Hermann Göring's
collection through the Berlin dealer Karl Haberstock in April 1943, and after the war went back to the State
of Bavaria. Moreelse made a speciality of these half-length Arcadian shepherdesses, a fashion in 1620s Utrecht
for pastoral fancy dress with an erotic edge: the flower-heaped straw hat, the crook and the slipped chemise
are the standard props, and the direct, knowing glance is typical of the type.

Record: ERR card; Jean-Baptiste Pater, "Galante Gesellschaft im Park vor einer Treppe"; owner Edouard de
Rothschild, Château de Reux; movements "Jeu de Paume → Lager Peter"; status "Returned to France; no restitution
to the owner recorded", 1946-03-27. Photo: silk-clad couples in a park by a colonnade, mandolin player at left,
girl seen from behind at right watching a couple walk away.
Summary: The ERR took it from Edouard de Rothschild's Château de Reux in Normandy, processed it at the Jeu de
Paume and stored it at the depot called Lager Peter; it was sent back to France in March 1946, but the record
shows no return to the Rothschild family. Pater was Watteau's pupil, and this is a fête galante in his master's
manner: couples idle by a colonnade, a mandolin player sets the mood at left, and the girl seen from behind,
watching a pair drift away, gives the scene its wistful note.

Record: auction lot captioned "Italien. 14. Jahrhundert". Photo: Virgin in a dark mantle with star ornaments,
child upright on her arm, tooled haloes.
Summary: A Virgin and Child of the icon-derived type that Italian painters took from Byzantine models: the
child sits upright on her arm rather than nestling, the haloes are tooled into the gold ground, and the star on
the Virgin's dark mantle is the traditional sign of Mary as Star of the Sea. The catalogue's broad label
"Italian, 14th century" gives no painter or centre, which is usual for panels of this kind on the market.
"""


def load_records() -> list[dict]:
    records = []
    for shard in sorted((base.DATA_DIR / "records").glob("r*.json")):
        records += json.loads(shard.read_text(encoding="utf-8"))
    return records


def full_run_order(records: list[dict]) -> list[dict]:
    """The same set of records the earlier AI pass covered."""
    todo = [r for s in (3, 1, 2, 0, 4) for r in records if r["src"] == s]
    return [r for r in todo if r["src"] != 0 or r.get("caption") or r.get("lot_text")]


def resized(idx: int, src: str | None) -> str | None:
    if not src or not Path(src).exists():
        return None
    out = IMAGES / f"{idx}.jpg"
    if not out.exists():
        with Image.open(src) as im:
            im = im.convert("RGB")
            im.thumbnail((640, 640))
            im.save(out, format="JPEG", quality=80)
    return str(out)


_transfers: dict[int, list] | None = None


def movements(r: dict) -> str | None:
    """ERR cards list places and dates in one ordered sequence. The site record splits them apart and sorts the
    dates, which loses which date goes with which place, so rebuild the sequence from the scraped cards."""
    global _transfers
    if r["src"] != 3:
        return None
    if _transfers is None:
        _transfers = {}
        for line in (CACHE / "err_cards.jsonl").read_text(encoding="utf-8").splitlines():
            if line.strip():
                c = json.loads(line)
                _transfers[int(c["card_id"])] = c.get("transfers", [])
    m = re.search(r"CardId=(\d+)", r.get("url", ""))
    seq = _transfers.get(int(m.group(1)), []) if m else []
    if not seq:
        return None
    return " → ".join(t["value"].replace("-00-00", "").replace("-00", "") for t in seq)


def item_record(r: dict) -> dict:
    rec = cs.record_input(r)
    mv = movements(r)
    if mv:
        rec.pop("places", None)
        rec.pop("dates", None)
        rec["movements"] = mv
    return rec


def write_batch(name: str, recs: list[dict], paths: list) -> None:
    items = [{"idx": r["idx"], "record": item_record(r), "image": resized(r["idx"], paths[r["idx"]])}
             for r in recs]
    (BATCHES / f"{name}.json").write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")


def merge() -> None:
    # Only runs made with the final prompt: the full run (b), the check run (g) and re-runs of gaps (x).
    # Trial and comparison outputs (t, c, e, f, pilot) used earlier prompts and are left out.
    final = [f for f in sorted(OUTDIR.glob("*.jsonl")) if f.name[0] in "bgx"]
    seen, bad = {}, []
    for f in final:
        for n, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            try:
                d = json.loads(line)
                assert isinstance(d["idx"], int) and isinstance(d["summary"], str) and d["summary"].strip()
                seen[d["idx"]] = {"idx": d["idx"], "summary": d["summary"].strip(),                                   "batch": f.stem}
            except Exception:
                bad.append(f"{f.name}:{n}")
    with MERGED.open("w", encoding="utf-8") as out:
        for d in seen.values():
            out.write(json.dumps(d, ensure_ascii=False) + "\n")
    # Batches whose output is missing or short
    short = []
    for b in sorted(BATCHES.glob("*.json")):
        if b.name[0] not in "bgx":
            continue
        want = {i["idx"] for i in json.loads(b.read_text())}
        got = sum(1 for i in want if i in seen)
        if got < len(want):
            short.append(f"{b.stem} ({got}/{len(want)})")
    print(f"{len(seen):,} summaries merged into {MERGED}")
    print(f"unparseable lines: {len(bad)} {bad[:10]}")
    print(f"incomplete batches: {len(short)} {short[:20]}")


def main() -> None:
    argv = sys.argv[1:]
    for d in (BATCHES, IMAGES, OUTDIR):
        d.mkdir(parents=True, exist_ok=True)
    INSTRUCTIONS.write_text(TASK + RULES, encoding="utf-8")
    if "--merge" in argv:
        merge()
        return
    records = load_records()
    paths = base.image_paths()
    if "--trial" in argv:
        # 500 records drawn at random across the full run, excluding the 30 comparison records
        import random
        skip = {r["idx"] for r in cs.pick_sample(records, 30)}
        pool = [r for r in full_run_order(records) if r["idx"] not in skip]
        picked = sorted(random.Random(11).sample(pool, 500), key=lambda r: r["idx"])
        random.Random(12).shuffle(picked)
        for b in range(10):
            write_batch(f"t{b:02d}", picked[b * 50:(b + 1) * 50], paths)
        print("wrote 10 trial batches")
        return
    if "--pilot" in argv:
        write_batch("pilot", cs.pick_sample(records, 30), paths)
        print("wrote pilot batch")
        return
    # Records already summarised with the final prompt (the g check run) are left out of the full run;
    # everything done with earlier prompt versions is redone so the whole set is consistent.
    final = set()
    for f in OUTDIR.glob("g*.jsonl"):
        final |= {json.loads(l)["idx"] for l in f.read_text(encoding="utf-8").splitlines() if l.strip()}
    order = [r for r in full_run_order(records) if r["idx"] not in final]
    start = int(argv[argv.index("--from") + 1]) if "--from" in argv else 0
    stop = int(argv[argv.index("--to") + 1]) if "--to" in argv else -(-len(order) // BATCH_SIZE)
    for b in range(start, stop):
        chunk = order[b * BATCH_SIZE:(b + 1) * BATCH_SIZE]
        if chunk:
            write_batch(f"b{b:04d}", chunk, paths)
    print(f"{len(order):,} records in {-(-len(order) // BATCH_SIZE)} batches; wrote batches {start}-{stop - 1}")


if __name__ == "__main__":
    main()
