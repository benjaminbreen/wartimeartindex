# The Wartime Art Index

A static, browser-local visual search index for **36,740 wartime art photographs** from 1933–1945 European provenance archives:

- **27,231** individual auction-lot photographs cropped from digitized 1933–1945 German auction catalogues (Heidelberg University Library / Getty Research Institute *German Sales*)
- **7,370** photographs from the Deutsches Historisches Museum databases for *Sonderauftrag Linz* and the Hermann Göring collection
- **2,026** photographs from the ERR's Jeu de Paume records of seized art
- **113** paintings lost in the war, from Wikimedia Commons: 110 from the category "Paintings lost from Kaiser-Friedrich-Museum" and 3 from "Lost paintings" whose Commons description says they were lost in the war

The data files still hold 137 more Wikimedia items, kept so old links work: the "Entartete Kunst" category set and the rest of "Lost paintings". They are marked withdrawn (labels flag 16) and left out of search, the walls and the atlas; their record pages say so and carry `noindex`. The rule is in `wiki_withdrawn` in `scripts/build_records.py`.

Everything runs locally in the user's web browser using `Xenova/dinov2-base` (`fp16` ONNX weights via `@huggingface/transformers` on WASM SIMD) against sharded `int8` embeddings and HTTP Range-fetched WebP thumbnails. No backend servers, no paid APIs, and uploaded images never leave the user's device.

## Research & Attribution

Research overseen by Benjamin Breen (Professor of History, University of California, Santa Cruz, contact: `bebreen@ucsc.edu`). The index and the visual-matching workflow were built with Gemini 4; the record pages, catalogue text and data pipeline below were built with Claude. Short descriptions and English titles are written by GPT-6 Luna from each record and its photograph, and are labelled as AI on the site.

The background research is described at <https://historyproblems.com/leads/forced-sales>.

## Local Development

```bash
npm install
npm run dev
```

Build the production static site:

```bash
npm run build
npm run preview
```

## Deploying to Vercel via GitHub

1. Initialize and push this directory to a GitHub repository.
2. In Vercel, click **Add New → Project** and import the repository.
3. Vercel automatically detects Vite (`npm run build`, output `dist/`) and applies `vercel.json` (immutable caching headers and `Accept-Ranges: bytes` for thumbnail shards).
4. The site's address, `https://www.wartimeartindex.app`, is used for `sitemap.xml`, canonical links and link-preview images. To build for another address, set the environment variable `SITE_URL`.

Every file in `public/data/` is under 31 MB (369 record shards of about 130 KB each, and about 15 MB for the all-photographs wall), below standard GitHub and Vercel static-asset limits.

Data URLs carry `?v=<hash of public/data>`, computed at build time in `vite.config.js`. `/data/*` is cached as immutable for a year, so any rebuilt data file reaches returning visitors under a new URL.

### Record pages

Each record has its own page at `/r/<idx>`, with its own title, description, link-preview tags and structured data, readable without JavaScript. Vercel renders it on first request with `api/record.js` and keeps it in the CDN cache until the next deployment; `/r/<idx>/image.webp` (`api/thumb.js`) cuts the thumbnail out of the packed shards. Both use `server/record-page.js`, which the dev and preview servers also use, so `npm run dev` serves the same pages. The functions read the deployment's own static files over HTTP, so they need the deployment to be publicly reachable (turn off Vercel Deployment Protection for previews, or test record pages on production).

## Rebuilding the Static Index

If you add new archives to the offline pilot workspace, rebuild the web data shards and homepage mosaic bundle:

```bash
python3 scripts/build_web_index.py
python3 scripts/build_mosaic.py
python3 scripts/build_search_files.py   # items.json and search.json, after any change to meta, labels or enrichment
python3 scripts/build_social_card.py    # public/og/home.jpg, the home page's link-preview image
```

The browser loads only what each feature needs: the wall loads `mosaic.json` and `mosaic.bin`; the first search or filtered wall loads `items.json` (result-card fields, about 1.5 MB compressed); keyword search adds `search.json` (about 8 MB compressed, half of it catalogue entries); visual search and "find similar" add the embeddings (about 28 MB) and, for an uploaded photo, the model.

## Building the records

Each item has a record (`public/data/records/rNNN.json`, 100 per file, loaded on demand) and a compact row in `public/data/labels.json` used for result titles, the status filter and keyword search. The records are assembled from cached source data in `scripts/cache/` (not committed). Run the steps in this order; each one can be stopped and resumed.

| Step | Script | What it does |
| --- | --- | --- |
| 1 | `scrape_err_cards.py` | Saves every ERR Jeu de Paume card (`errproject.org`, one request every 0.6 s) and parses all its fields: collection code, owner, movements, restitution, sources, image links. |
| 2 | `ocr_plate_captions.py` | OCRs the printed caption beside each auction-catalogue photograph on the locally stored plate pages (lot number, artist, title). No network. |
| 3 | `fetch_catalogue_text.py manifests`, `pages`, `parse` | Uses the Heidelberg IIIF manifests and page images (not the bot-checked HTML pages) to OCR catalogue text pages and split them into lot entries. A line counts as a lot start when it begins with a number ("57." or "57 Karl…"); the longest rising run of such numbers in each catalogue is kept, so years, prices and page numbers drop out. The `pages` phase is long (about 37,000 pages at one a second); `--annotated-first` does the annotated catalogues first. |
| 4 | `replace_err_placeholders.py fetch`, `pick`, `apply` | For ERR records whose photo was a file slip, downloads the Bundesarchiv scans linked from the card, picks the photograph of the object (check `scripts/cache/err_img_picks.jpg`; reject bad picks with `apply --reject idx,idx`), and writes its embedding and thumbnail into the index. `apply` needs the pilot's Python environment. |
| 5 | `build_records.py` | Builds the record shards and `labels.json`: splits the Linz/Göring provenance strings into events, derives a status (missing, restituted, held by the Federal Republic, etc.), translates fixed vocabularies, and attaches captions and catalogue text. |
| 6 | `enrich_records_ai.py --sources dhm,err,gs,wiki` | One request per record with the record text and one image. Answers are checked (fixed vocabularies, artist named in the title, no measurement tags) and stored with any problems found. Needs `OPENAI_API_KEY`. |
| 7 | `build_records.py` | Run again to merge the AI fields. |
| 8 | `build_search_files.py` | Rebuilds `items.json` and `search.json` from `meta.json`, `labels.json` and `enrichment.json`. |

Nothing from step 6 is shown as fact: the site places it last in each record under an AI label.

## The all-photographs wall

`atlas.html` shows every item on one zoomable wall, drawn with WebGL2. Visitors can arrange it by likeness, archive and sale year, post-war status, subject, object type, artist or tone, and can dim everything except one archive, one status, or titles containing a word. Its data comes from `scripts/build_atlas.py`, which needs `umap-learn`:

```bash
uv venv --python 3.12 scripts/cache/.venv-atlas
uv pip install --python scripts/cache/.venv-atlas/bin/python umap-learn pillow numpy
scripts/cache/.venv-atlas/bin/python scripts/build_atlas.py
```

It writes:
- a 16 px sprite sheet (about 2.9 MB) and three 32 px sheets (about 9 MB, loaded only on desktop);
- per-item sort keys (`atlas_keys.bin`);
- short titles for the hover captions (`atlas_titles.json`).

The "likeness" arrangement puts the same DINOv2 embeddings that visual search uses through UMAP and snaps the result to a grid. Grouped arrangements lay out each group as its own likeness map. Run it again after `build_records.py` so statuses, subjects and titles stay in step; `--skip-umap` reuses the cached layout. Past about 56 px per tile, the page lays the regular 180 px thumbnails over the tiles on screen.

## Journey maps on ERR records

ERR records show a small map under the photograph with the towns named in the card's Journey list, linked both ways: hovering a step lights its town, and hovering a town lights its steps. The map comes from `public/data/err_map.json`, built by `scripts/build_err_map.py` after `build_records.py`:

```bash
scripts/cache/.venv-atlas/bin/python scripts/build_err_map.py
```

The script holds a hand-made gazetteer at town level. Paris addresses, banks and depots become Paris; names of people or offices with no town (H.G., Dr. Lohse, DSK) are left off the map. The depot "Lager Peter" was the ERR's code name for its repository in the Altaussee salt mine and is placed at Altaussee. Their rows in the Journey list are not linked.

Land, coasts and borders are the states of 1 January 1939 from CShapes 2.0 (ETH Zurich, CC BY-NC-SA 4.0), downloaded from https://icr.ethz.ch/data/cshapes/ to `scripts/cache/cshapes/CShapes-2.0.geojson` (26 MB, not committed). CShapes keeps Austria separate through 1938–45, so the script drops the German–Austrian border; the Sudetenland is already inside Germany in CShapes from 30 September 1938. The border lines in `err_map.json` are derived from CShapes and carry the same licence; the site footer credits it.

The homepage wall starts with the bundled sample in `mosaic.bin`, then keeps adding random photographs from the whole collection as you scroll, up to 2,400.

## Matches across sources

The Matches page (`/matches`) lists photographs in different sources that look like the same object, for example an auction lot that later appears in the Linz records, or a work the ERR seized that entered Göring's collection. Records with a match show a "Possibly the same object" section. The data is `public/data/matches.json`, built after the embeddings and records:

```bash
scripts/cache/.venv-atlas/bin/python scripts/build_matches.py
```

How pairs are chosen:

- Every photograph is compared with every photograph in each other source (DINOv2 embeddings). A candidate is a pair where one photograph is the other's closest match.
- Raw similarity is high for all small grey catalogue photographs, so the script also uses how far the pair stands out from each photograph's ten nearest neighbours, whether each is the other's closest match, and the gap to the next-best match.
- The two records are then checked against each other: dimensions within 4%, shared title words, a shared artist surname, and, for Linz and Göring, an auction house named in the provenance before 1945 that matches the lot's sale. Dimensions that clearly differ count against a pair.
- Letters, manuscripts, "no image" sheets and withdrawn items are left out.

Every pair the rule proposes, and every rejected candidate scoring 0.92 or more, was then checked by eye from the thumbnails by Claude (December 2026), not by a person. The verdicts are in `scripts/match_review.tsv` and decide each pair's label: **same object**, **copy or version** (the same composition, but differences show a second painting), or **unclear**. Pairs judged different are left out. Pairs not in the file (for example after new records are added) are shown as unclear until they are reviewed; the script prints how many there are.

Of 643 pairs checked, 400 were the same object, 18 a copy or version, 2 unclear and 223 different. The 24 pairs first marked unclear were looked at again at a larger size after a reader pointed out an obvious match among them; 13 were the same object, 2 a copy or version and 7 different. A fourth column in the file holds a short note where a verdict needs one, such as a catalogue plate printed in mirror image. The rule's thresholds alone were not reliable: about one in five of the pairs it proposed with lower scores were different objects, and some near-identical pairs scored low on the measures above. A random sample of 45 rejected candidates scoring 0.88–0.92 contained no matches. Nine pairs were found not by this rule but by the point-by-point matching described under "Now in museums"; they are in the review file with a note, and `build_matches.py` keeps every reviewed pair it did not propose itself. The current build has 420 pairs among 808 photographs.

## Now in museums

The Museums page (`/museums`) shows records matched by image to paintings in museum and state collections today. The matching was done in the research workspace at `~/Code/Historical Mysteries/lost-art-photographs-pilot-2026-11-30` (rounds v4–v8, November–December 2026, run with Gemini): about 37,600 museum paintings were compared with the index's photographs by DINOv2 likeness, then point by point with LoFTR, a perspective fit and correlation of the aligned images. Two scripts bring the results here:

```
scripts/cache/.venv-atlas/bin/python scripts/collect_museum_matches.py   # reads the workspace; writes scripts/museum_candidates.json
scripts/cache/.venv-atlas/bin/python scripts/build_museum_matches.py     # writes public/data/museum_matches.json and public/data/museum/*.webp
```

`collect_museum_matches.py` keeps the pairs that passed the workspace's own bar (at least 95 matched points and a correlation of at least 0.65) and maps both sides onto record numbers; pairs where both photographs are in the index go to the Matches page instead. Each museum pair was checked by eye by Claude (AI) from side-by-side photographs (`scripts/museum_review.tsv`): of 240, 224 were the same painting; two museum objects were postcards of the painting, six another version, one a second entry for an object already listed under its current holder, four unclear, and three Berlin Gemäldegalerie entries recorded war losses rather than holdings. Only "same" is shown. Museum photographs are copied at 320 pixels with a link to the museum's record. The page marks pairs whose record does not name the museum.

The workspace's reports also claim that some museums' provenance omits the wartime history. Those claims compared against the provenance text the workspace had stored, which is often empty or just an accession year, so they are not repeated here.

## Leads

The Leads pages (`/leads`, `/leads/<slug>`) are hand-written write-ups of single matches. Each is a static page, `leads/<slug>.html`, with its images (crops of catalogue pages and the museum photograph, as WebP) in `public/leads/<slug>/`. The list of slugs is `src/leads-list.js`, which the build (`vite.config.js`) and the sitemap (`server/record-page.js`) both read; `leads.html` is the index. To add a lead, write the page, add its slug to the list and a card to `leads.html`. Every claim on a lead page should point to a catalogue scan or a published record.

## After the war: NK and MNR numbers

Many Linz and Göring records end with a post-war inventory number: "Nederlands Kunstbezit 1678" or "NK 1678" for works handed to the Netherlands, "MNR 123" (or "MNR OAR 456", "MNR RFR 9") for works handed to France. Records with one show a "Today" section after the provenance, saying what the Dutch or French database records about the work now. The data is `public/data/postwar.json`:

```bash
scripts/cache/.venv-atlas/bin/python scripts/fetch_postwar.py   # network; about 20 minutes; only when records change
scripts/cache/.venv-atlas/bin/python scripts/build_postwar.py   # before build_names.py, which reads its output
```

- `fetch_postwar.py` finds the numbers in the provenance text and looks each one up, writing `scripts/postwar_sources.json`. NK numbers come from Collectie Nederland's WO2 database (wo2.collectienederland.nl) through its OAI-PMH endpoint (`verb=GetRecord`), as that site asks automated users to do; its record pages refuse bulk requests. MNR numbers come from POP, the French Ministry of Culture's heritage platform (Rose-Valland base), one notice page per number. Requests are one a second. Only the fields used are kept: POP pages also carry the names and emails of staff who edited a notice, which are not stored.
- The NK database gives the restitution status (no claim, claim rejected, claim pending, restituted) and the Restitutions Committee cases with date and link. It does not say which museum a work is lent to. The French database gives the museum the work is assigned to, or the date and family it was restituted to.
- Each number is the record's own statement. The page shows the database's title and maker beside it so the two can be compared. `build_postwar.py` compares the pair by Munich Collecting Point number, artist and size and prints the pairs where none agree; Claude looked at all 81 (December 2026). Almost all are the same work under a later attribution or measured differently. Five plainly describe another object; the number is wrong in the source record (one marks it "(?)"), and these are listed in `WRONG_NUMBER` and shown as a warning only.

The outcomes also appear on Names pages and in search. Each name page with such works has an "After the war" section counting them by outcome (no claim, claim rejected, claim pending, restituted; in a French museum, restituted, stolen), counted by NK or MNR number since one work can have a Linz and a Göring record; each count filters the record list, and each record row shows its outcome. The search page's "Record status" menu has four of the outcomes, read from `postwar_index.json` (record numbers by outcome, written by `build_postwar.py`).

Lookups made December 2026: 846 NK numbers on 893 records (368 with no claim, 243 claims rejected, 25 pending, 210 restituted) and 120 French numbers (9 restituted, 1 recorded as stolen in 1977, the rest in French museums, 49 at the Louvre); 1,008 records in all.

## Names: collectors, dealers and auction houses

The Names pages (`/names`, `/names/<id>`) gather every record that names one collector, dealer, auction house or agency. The data is in `public/data/names/`, built after the records and `err_map.json`:

```bash
scripts/cache/.venv-atlas/bin/python scripts/fetch_name_images.py   # only when the Wikidata items change
scripts/cache/.venv-atlas/bin/python scripts/build_names.py
```

- `scripts/names_list.py` holds the names: an id, the name as shown, a kind, a main city, and a regular expression for the spellings. Optional fields: `not` (skip a match, for example another person with the same surname), `house` (the auction house of auction photographs) and `title` (the auction catalogue title).
- Matching runs on the Linz and Göring provenance steps (the step's label becomes the role), the owner and collection on ERR cards, and the auction house of auction photographs. Phrases recording post-war testimony ("Aussage Almas vom ...") are removed first, so a witness is not counted as an owner. For a step that lists several owners, the year comes from the part naming this person.
- Each page also has a map of the towns on these works' journeys, worked out as the record maps do (ERR card places, the `dhm` rules in `err_map.json` for Linz and Göring, and the Munich Central Collecting Point), with dots and lines scaled by the number of records.
- `names/by_record.json` lists the names on each record, for the "Names in this record" section, with each name's small picture and the ways the records write it (the matched words, taking in given names before a surname). Record cards use these to link each name where the provenance steps, the ERR owner and collection, or the auction house give it, with a small round picture before it (`src/names.js`).
- Pictures: `scripts/fetch_name_images.py` takes the image (P18) or logo (P154) of a Wikidata item chosen for each name, and asks Commons for thumbnails and the author and licence. It writes `scripts/name_images.json`, which `build_names.py` reads; run it before `build_names.py` when the list of items changes (it needs network access). Images are not downloaded: pages show Commons' own thumbnails (120px in the list, 330px on the page; Commons serves only set widths) with a credit line, and link to the Wikidata item. Where the item is a founder or a building rather than the firm (Frederik Muller, Rudolph Lepke, Christie's London saleroom), the caption says what is shown. Names without a usable picture show a photograph of a painting from their own records, preferring the Linz, Göring and ERR records.

The list was drawn up by Claude (December 2026) from the most frequent names in the records, and each pattern was checked against every spelling it matched; it was not checked by a person. It has 140 names (55 collectors, 56 dealers, 16 auction houses, 11 agencies, 2 museums), linked to 28,942 records. Names that appear in fewer than about eight records are not included. To add a name, add a line to `names_list.py`, rebuild, and check the spellings listed on its page.

The Wikidata items in `fetch_name_images.py` were also chosen by Claude, by checking each item's description and dates against the records, and each picture was looked at. 37 names have a picture and 18 more have a Wikidata link only. Some pictures were left out on purpose: the Fritz Mannheimer item's picture shows Josephine Baker; the Seligmann and Halphen portraits show family members who died before the war; the Wildenstein picture shows Nathan and Georges together; and the Nathan Katz and Pieter de Boer with pictures are other people of the same name.

Name pages are rendered on the server by `server/name-page.js` (through `api/name.js` on Vercel, and the dev server's middleware locally), so they read without JavaScript; `src/name-page.js` then adds photographs, filters and the map.

