# The Wartime Art Index

A static, browser-local visual search index for **36,877 wartime art photographs** from 1933–1945 European provenance archives:

- **27,231** individual auction-lot photographs cropped from digitized 1933–1945 German auction catalogues (Heidelberg University Library / Getty Research Institute *German Sales*)
- **7,370** photographs from the Deutsches Historisches Museum databases for *Sonderauftrag Linz* and the Hermann Göring collection
- **2,276** wartime confiscation and loss photographs, primarily from the ERR Jeu de Paume inventory

Everything runs locally in the user's web browser using `Xenova/dinov2-base` (`fp16` ONNX weights via `@huggingface/transformers` on WASM SIMD) against sharded `int8` embeddings and HTTP Range-fetched WebP thumbnails. No backend servers, no paid APIs, and uploaded images never leave the user's device.

## Research & Attribution

Research overseen by Benjamin Breen (Professor of History, University of California, Santa Cruz, contact: `bebreen@ucsc.edu`). This index and the underlying visual-matching workflow were compiled by Gemini 4.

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

Every file in `public/data/` is under 18 MB (total ~162 MB across 16 static files), well below standard GitHub and Vercel static-asset limits.

## Rebuilding the Static Index

If you add new archives to the offline pilot workspace, rebuild the web data shards and homepage mosaic bundle:

```bash
python3 scripts/build_web_index.py
python3 scripts/build_mosaic.py
```
