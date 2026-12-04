# The Wartime Art Index

A static, browser-local visual search index for **36,877 wartime art photographs** from 1933–1945 European provenance archives:

- **27,231** individual auction-lot photographs cropped from digitized 1933–1945 German auction catalogues (Heidelberg University Library / Getty Research Institute *German Sales*)
- **7,370** photographs from the Deutsches Historisches Museum databases for *Sonderauftrag Linz* and the Hermann Göring collection
- **2,276** wartime confiscation and loss photographs, primarily from the ERR Jeu de Paume inventory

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

Every file in `public/data/` is under 18 MB (about 238 MB in total, including 37 record shards of about 1.3 MB each and about 15 MB for the all-photographs wall), below standard GitHub and Vercel static-asset limits.

## Rebuilding the Static Index

If you add new archives to the offline pilot workspace, rebuild the web data shards and homepage mosaic bundle:

```bash
python3 scripts/build_web_index.py
python3 scripts/build_mosaic.py
```

## Building the records

Each item has a record (`public/data/records/rNNN.json`, 1,000 per file, loaded on demand) and a compact row in `public/data/labels.json` used for result titles, the status filter and keyword search. The records are assembled from cached source data in `scripts/cache/` (not committed). Run the steps in this order; each one can be stopped and resumed.

| Step | Script | What it does |
| --- | --- | --- |
| 1 | `scrape_err_cards.py` | Saves every ERR Jeu de Paume card (`errproject.org`, one request every 0.6 s) and parses all its fields: collection code, owner, movements, restitution, sources, image links. |
| 2 | `ocr_plate_captions.py` | OCRs the printed caption beside each auction-catalogue photograph on the locally stored plate pages (lot number, artist, title). No network. |
| 3 | `fetch_catalogue_text.py manifests`, `pages`, `parse` | Uses the Heidelberg IIIF manifests and page images (not the bot-checked HTML pages) to OCR catalogue text pages and split them into lot entries. The `pages` phase is long; `--annotated-first` does the annotated catalogues first. |
| 4 | `replace_err_placeholders.py fetch`, `pick`, `apply` | For ERR records whose photo was a file slip, downloads the Bundesarchiv scans linked from the card, picks the photograph of the object (check `scripts/cache/err_img_picks.jpg`; reject bad picks with `apply --reject idx,idx`), and writes its embedding and thumbnail into the index. `apply` needs the pilot's Python environment. |
| 5 | `build_records.py` | Builds the record shards and `labels.json`: splits the Linz/Göring provenance strings into events, derives a status (missing, restituted, held by the Federal Republic, etc.), translates fixed vocabularies, and attaches captions and catalogue text. |
| 6 | `enrich_records_ai.py --sources dhm,err,gs,wiki` | One request per record with the record text and one image. Answers are checked (fixed vocabularies, artist named in the title, no measurement tags) and stored with any problems found. Needs `OPENAI_API_KEY`. |
| 7 | `build_records.py` | Run again to merge the AI fields. |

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

The homepage wall starts with the bundled sample in `mosaic.bin`, then keeps adding random photographs from the whole collection as you scroll, up to 2,400.
