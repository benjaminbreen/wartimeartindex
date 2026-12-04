/**
 * Dedicated Web Worker for:
 *  1) Client-side DINOv2-Base (fp16 on WASM SIMD) visual search across 36,877 wartime artworks
 *  2) Instant multi-word keyword search over AI visual descriptions, tags, and translated metadata
 *  3) Object-type, archive, year, and aspect-ratio filtering (auto-hiding placeholder slips)
 *
 * Runs 100% locally in the user's browser; uploaded images never leave the device.
 */

import { AutoImageProcessor, AutoModel, RawImage, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const DATA_CACHE = "pvi-data-v5";
const INV_127 = 1.0 / 127.0;

const TYPE_LABELS = {
  painting: "Painting",
  drawing_print: "Drawing / Print",
  sculpture: "Sculpture",
  furniture: "Furniture",
  ceramics_porcelain: "Ceramics & Porcelain",
  silver_metalwork: "Silver & Metalwork",
  textile_tapestry: "Textile & Tapestry",
  coins_medals: "Coins & Medals",
  jewelry_miniature: "Jewelry & Miniature",
  decorative_other: "Decorative Arts",
  no_artwork_placeholder: "No Artwork Image",
};

const SUBJECT_LABELS = {
  portrait: "Portrait",
  landscape: "Landscape",
  still_life: "Still life",
  religious: "Religious",
  genre_interior: "Genre & interior",
  marine: "Marine",
  cityscape: "Cityscape",
  mythology_history: "Mythology & history",
  animal: "Animals",
  decorative_object: "Decorative object",
  other: "Other",
};

const DECORATIVE_TYPES = new Set([
  "ceramics_porcelain",
  "silver_metalwork",
  "textile_tapestry",
  "coins_medals",
  "jewelry_miniature",
  "decorative_other",
]);

let dataBase = "/data";
let manifest = null;
let meta = null;
let enrichment = null; // Optional enrichment.json (image-only AI descriptions; low trust)
let labels = null; // labels.json: per-item title, subtitle, status, flags, search text (built from the records)
let embBytes = null; // Int8Array of length N * 768
let scales = null; // Float32Array of length N
let searchCorpus = null; // Pre-lowercased concatenated strings for instant keyword search
let dim = 768;
let count = 0;
let placeholderTypeId = -1;

let processor = null;
let model = null;
let modelBackend = "wasm";
let modelReady = false;
let indexReady = false;
let metaReady = false;

let lastQueryVec = null;
let lastQueryAspect = 1.0;

function post(msg) {
  self.postMessage(msg);
}

async function fetchCachedWithProgress(url, onProgress) {
  if ("caches" in self) {
    try {
      const cache = await caches.open(DATA_CACHE);
      const cached = await cache.match(url);
      if (cached) {
        const buf = await cached.arrayBuffer();
        if (onProgress) onProgress(buf.byteLength, buf.byteLength);
        return buf;
      }
    } catch {
      // Ignore cache read errors (e.g., private browsing)
    }
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Could not load archive file (${res.status})`);
  }

  const total = Number(res.headers.get("Content-Length") || 0);
  if (!res.body || !onProgress) {
    const buf = await res.arrayBuffer();
    if ("caches" in self) {
      caches.open(DATA_CACHE).then((c) => c.put(url, new Response(buf.slice(0)))).catch(() => {});
    }
    if (onProgress) onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(loaded, total || loaded);
  }

  const out = new Uint8Array(loaded);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.byteLength;
  }

  if ("caches" in self) {
    caches
      .open(DATA_CACHE)
      .then((c) => c.put(url, new Response(out.buffer.slice(0))))
      .catch(() => {});
  }
  return out.buffer;
}

function buildSearchCorpus() {
  searchCorpus = new Array(count);
  const vis = enrichment ? enrichment.vis : null;
  for (let i = 0; i < count; i++) {
    const parts = [];
    if (labels && labels.items[i]) parts.push(labels.items[i][4]);
    // Image-only AI text helps find visual motifs ("horse", "ship"); it ranks below record text.
    if (vis && vis[i]) {
      const [, , , ti, desc, tagsStr] = vis[i];
      parts.push(ti, desc, tagsStr);
    }
    const src = meta.items[i][0];
    if (src === 0) {
      const cat = meta.cats[meta.items[i][1]];
      parts.push(cat[1], cat[2], String(cat[3] || ""), "auction");
    } else if (src === 1) parts.push("linz");
    else if (src === 2) parts.push("goering göring");
    else if (src === 3) parts.push("err jeu de paume");
    searchCorpus[i] = parts.filter(Boolean).join(" ").toLowerCase();
  }
}

async function loadMetadata(base) {
  if (metaReady) return;
  dataBase = base.replace(/\/$/, "");

  const [manBuf, metaBuf, enrBuf, labBuf] = await Promise.all([
    fetchCachedWithProgress(`${dataBase}/manifest.json`),
    fetchCachedWithProgress(`${dataBase}/meta.json`),
    fetchCachedWithProgress(`${dataBase}/enrichment.json`).catch(() => null),
    fetchCachedWithProgress(`${dataBase}/labels.json`).catch(() => null),
  ]);

  manifest = JSON.parse(new TextDecoder().decode(manBuf));
  meta = JSON.parse(new TextDecoder().decode(metaBuf));
  if (enrBuf) {
    enrichment = JSON.parse(new TextDecoder().decode(enrBuf));
    placeholderTypeId = enrichment.types.indexOf("no_artwork_placeholder");
  }
  if (labBuf) labels = JSON.parse(new TextDecoder().decode(labBuf));

  dim = manifest.dim;
  count = manifest.count;
  buildSearchCorpus();
  metaReady = true;

  post({
    type: "meta-ready",
    manifest,
    typeCounts: enrichment ? enrichment.type_counts : null,
  });
}

async function loadIndex(base) {
  await loadMetadata(base);
  if (indexReady) return;

  const scalesBuf = await fetchCachedWithProgress(`${dataBase}/${manifest.scales_file}`);
  scales = new Float32Array(scalesBuf);

  embBytes = new Int8Array(count * dim);
  const shardTotals = manifest.emb_shards.map((s) => s.rows * dim);
  const totalBytes = shardTotals.reduce((a, b) => a + b, 0);
  const shardLoaded = manifest.emb_shards.map(() => 0);

  let rowOffset = 0;
  const tasks = manifest.emb_shards.map((shard, idx) => {
    const destByteOffset = rowOffset * dim;
    rowOffset += shard.rows;
    return fetchCachedWithProgress(`${dataBase}/${shard.file}`, (loaded) => {
      shardLoaded[idx] = loaded;
      const sum = shardLoaded.reduce((a, b) => a + b, 0);
      const pct = Math.min(99, Math.round((sum / totalBytes) * 100));
      post({
        type: "index-progress",
        pct,
        loadedMb: (sum / 1e6).toFixed(1),
        totalMb: (totalBytes / 1e6).toFixed(1),
      });
    }).then((buf) => {
      embBytes.set(new Int8Array(buf), destByteOffset);
    });
  });

  await Promise.all(tasks);
  indexReady = true;

  post({
    type: "index-ready",
    manifest,
    counts: manifest.counts,
  });
}

async function ensureModel() {
  if (modelReady) return;
  const modelId = (manifest && manifest.model_id) || "Xenova/dinov2-base";

  post({
    type: "status",
    stage: "model",
    text: "Preparing visual search model (saved in your browser after first visit)…",
    pct: 8,
  });

  const progressCb = (p) => {
    if (p && p.status === "progress" && p.total) {
      const pct = Math.max(8, Math.min(96, Math.round((p.loaded / p.total) * 100)));
      const mbLoaded = (p.loaded / 1e6).toFixed(0);
      const mbTotal = (p.total / 1e6).toFixed(0);
      post({
        type: "status",
        stage: "model",
        text: `Downloading visual search model (${mbLoaded} / ${mbTotal} MB, cached locally)…`,
        pct,
      });
    }
  };

  processor = await AutoImageProcessor.from_pretrained(modelId);

  // Use fp16 weights on WASM SIMD (fp32 activations -> exact ~0.91 Rank #1 parity with PyTorch)
  try {
    model = await AutoModel.from_pretrained(modelId, {
      device: "wasm",
      dtype: "fp16",
      progress_callback: progressCb,
    });
    modelBackend = "wasm (fp16)";
  } catch {
    model = await AutoModel.from_pretrained(modelId, {
      device: "wasm",
      dtype: "fp32",
      progress_callback: progressCb,
    });
    modelBackend = "wasm (fp32)";
  }

  modelReady = true;
  post({ type: "model-ready", backend: modelBackend });
}

async function embedSingleRaw(rgbaBuf, width, height) {
  const rawImg = new RawImage(new Uint8ClampedArray(rgbaBuf), width, height, 4);
  const inputs = await processor(rawImg.rgb());
  const outputs = await model(inputs);
  const hidden = outputs.last_hidden_state;
  const seqLen = hidden.dims[1];
  const hiddenDim = hidden.dims[2];
  const data = hidden.data;
  const numPatches = seqLen - 1;

  const vec = new Float32Array(hiddenDim);
  for (let p = 1; p < seqLen; p++) {
    const off = p * hiddenDim;
    for (let d = 0; d < hiddenDim; d++) {
      vec[d] += data[off + d];
    }
  }
  const invP = 1.0 / Math.max(1, numPatches);
  let normSq = 0;
  for (let d = 0; d < hiddenDim; d++) {
    vec[d] *= invP;
    normSq += vec[d] * vec[d];
  }
  const invNorm = 1.0 / (Math.sqrt(normSq) + 1e-8);
  for (let d = 0; d < hiddenDim; d++) {
    vec[d] *= invNorm;
  }
  return vec;
}

function formatPlateLabel(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return `Page ${s}`;
  return s
    .replace(/^Tafel[_\s]+/i, "Plate ")
    .replace(/^Tafel\b/i, "Plate")
    .replace(/^Abb\.?[_\s]*/i, "Illus. ")
    .replace(/_/g, " ")
    .trim();
}

// Object type: from the record-aware pass (labels.json) when present, else the older image-only pass.
function objectTypeOf(idx) {
  const lab = labels && labels.items[idx];
  if (lab && lab.length > 5 && labels.types) {
    if (lab[3] & 8) return "no_artwork_placeholder";
    if (lab[5] >= 0) return labels.types[lab[5]];
    {
      // no type from the records: use the image-only pass, unless that only said "placeholder"
      const t = enrichment && enrichment.vis && enrichment.vis[idx] ? enrichment.types[enrichment.vis[idx][0]] : "";
      return t === "no_artwork_placeholder" ? "" : t || "";
    }
  }
  if (enrichment && enrichment.vis && enrichment.vis[idx]) return enrichment.types[enrichment.vis[idx][0]] || "";
  return "";
}

function passesCommonFilters(idx, filters) {
  const rec = meta.items[idx];
  const src = rec[0];

  // Hide photographs that are not the artwork ("Kein Bild" sheets, file slips) from visual
  // search. Keyword and status searches still list them, since the record itself is useful.
  {
    const tKey = objectTypeOf(idx);
    if (tKey === "no_artwork_placeholder" && !filters?.allowNoImage) return false;

    const objFilter = filters?.objectType || "all";
    if (objFilter !== "all") {
      if (objFilter === "decorative") {
        if (!DECORATIVE_TYPES.has(tKey)) return false;
      } else if (tKey !== objFilter) {
        return false;
      }
    }
  }

  const statusFilter = filters?.status || "any";
  if (statusFilter !== "any" && labels) {
    const row = labels.items[idx];
    const st = labels.status_codes[row[2]] || "";
    const fl = row[3];
    if (statusFilter === "missing" && st !== "missing") return false;
    if (statusFilter === "not_restituted" && st !== "not_restituted" && st !== "repatriated") return false;
    if (statusFilter === "federal" && st !== "federal" && st !== "federal_sold") return false;
    if (statusFilter === "prior_unrecorded" && !(fl & 1)) return false;
    if (statusFilter === "persecution" && !(fl & 6)) return false;
  }

  const sourceFilter = filters?.source || "all";
  if (sourceFilter === "gs" && src !== 0) return false;
  if (sourceFilter === "dhm" && src !== 1 && src !== 2) return false;
  if (sourceFilter === "err" && src !== 3 && src !== 4) return false;

  const handexOnly = Boolean(filters?.handexOnly);
  const yearMin = Number(filters?.yearMin || 1933);
  const yearMax = Number(filters?.yearMax || 1945);

  if (src === 0) {
    const cat = meta.cats[rec[1]];
    const yr = cat[3];
    if (yr && (yr < yearMin || yr > yearMax)) return false;
    if (handexOnly && !cat[4]) return false;
  } else if (handexOnly) {
    return false;
  }

  return true;
}

function hydrateItem(idx, score = null) {
  const rec = meta.items[idx];
  const src = rec[0];
  const lab = labels ? labels.items[idx] : null;
  const statusCode = lab ? labels.status_codes[lab[2]] || "" : "";
  const flagBits = lab ? lab[3] : 0;
  const flags = [];
  if (flagBits & 1) flags.push("prior_unrecorded");
  if (flagBits & 2) flags.push("confiscated");
  if (flagBits & 4) flags.push("forced_sale");

  const objectType = objectTypeOf(idx);
  let visTitle = "";
  if (enrichment && enrichment.vis && enrichment.vis[idx]) {
    visTitle = enrichment.vis[idx][3] || "";
  }
  const noImage = objectType === "no_artwork_placeholder";
  const aspect = rec[rec.length - 1] / 100;
  const base = { idx, score, src, statusCode, flags, noImage, aspect, objectType };

  if (src === 0) {
    const [, catIdx, pageNum, plateLabel] = rec;
    const [slug, houseRaw, , year, isHandex] = meta.cats[catIdx];
    const ce = enrichment && enrichment.cats_en ? enrichment.cats_en[catIdx] : null;
    const houseEn = (ce && ce[0]) || houseRaw || slug;
    const saleDate = (ce && ce[2]) || (year ? String(year) : "");
    const plateClean = formatPlateLabel(plateLabel);
    const title = (lab && lab[0]) || `Unidentified lot, ${plateClean || "plate"}`;
    return {
      ...base,
      sourceLabel: `Auction catalogue · ${year || "1933–45"}`,
      title,
      subtitle: [houseEn, saleDate, plateClean, isHandex ? "annotated copy" : ""].filter(Boolean).join(" · "),
      detail: [houseEn, plateClean].filter(Boolean).join(" · "),
      year,
      isHandex: Boolean(isHandex),
      url: pageNum
        ? `https://digi.ub.uni-heidelberg.de/diglit/${slug}/${pageNum}`
        : `https://digi.ub.uni-heidelberg.de/diglit/${slug}`,
      catUrl: `https://digi.ub.uni-heidelberg.de/diglit/${slug}`,
    };
  }

  if (src === 1 || src === 2) {
    const [, code, acc, titleRaw] = rec;
    const isLinz = src === 1;
    return {
      ...base,
      sourceLabel: isLinz ? `Sonderauftrag Linz · ${acc}` : `Göring collection · ${code}`,
      title: (lab && lab[0]) || titleRaw || acc,
      subtitle: "",
      detail: isLinz ? acc : code,
      year: 0,
      isHandex: false,
      url: isLinz
        ? `https://www.dhm.de/datenbank/linzdbv2/queryresult.php?single_obj=${encodeURIComponent(code)}`
        : `https://www.dhm.de/datenbank/goering/dhm_goering.php?seite=5&fld_0=${encodeURIComponent(code)}`,
      catUrl: "",
    };
  }

  const [, inv, titleRaw, , url] = rec;
  return {
    ...base,
    sourceLabel: src === 3 ? `ERR Jeu de Paume · ${String(inv).split(" Kiste")[0]}` : "Wikimedia Commons",
    title: (lab && lab[0]) || titleRaw || inv || visTitle,
    subtitle: lab ? lab[1] : "",
    detail: src === 3 ? String(inv).split(" Kiste")[0] : "",
    year: 0,
    isHandex: false,
    url: url || "",
    catUrl: "",
  };
}

function runVisualSearch(filters, excludeIdx = -1) {
  if (!indexReady || !lastQueryVec) return;

  const t0 = performance.now();
  const q = lastQueryVec;
  const aspectFilter = filters?.aspectFilter !== false;
  const topK = Number(filters?.topK || 24);
  const qAsp = lastQueryAspect || 1.0;

  const topIdx = new Int32Array(topK);
  const topScores = new Float32Array(topK);
  topScores.fill(-2.0);
  let minScore = -2.0;
  let minPos = 0;
  let scanned = 0;

  const items = meta.items;
  const emb = embBytes;
  const sc = scales;

  for (let i = 0; i < count; i++) {
    if (i === excludeIdx) continue;
    if (!passesCommonFilters(i, filters)) continue;

    if (aspectFilter) {
      const rec = items[i];
      const itemAsp = rec[rec.length - 1] * 0.01;
      const ratio = qAsp > itemAsp ? qAsp / itemAsp : itemAsp / qAsp;
      if (ratio > 1.75) continue;
    }

    scanned++;
    const base = i * 768;
    let dot = 0;
    for (let d = 0; d < 768; d += 4) {
      dot +=
        emb[base + d] * q[d] +
        emb[base + d + 1] * q[d + 1] +
        emb[base + d + 2] * q[d + 2] +
        emb[base + d + 3] * q[d + 3];
    }
    const score = dot * sc[i] * INV_127;

    if (score > minScore) {
      topScores[minPos] = score;
      topIdx[minPos] = i;
      let newMin = topScores[0];
      let newPos = 0;
      for (let k = 1; k < topK; k++) {
        if (topScores[k] < newMin) {
          newMin = topScores[k];
          newPos = k;
        }
      }
      minScore = newMin;
      minPos = newPos;
    }
  }

  const pairs = [];
  for (let k = 0; k < topK; k++) {
    if (topScores[k] > -1.5) {
      pairs.push([topIdx[k], topScores[k]]);
    }
  }
  pairs.sort((a, b) => b[1] - a[1]);

  const results = pairs.map(([idx, score]) => hydrateItem(idx, score));
  const elapsedMs = Math.round(performance.now() - t0);

  post({
    type: "results",
    mode: "visual",
    results,
    totalMatches: scanned,
    scanned,
    elapsedMs,
    backend: modelBackend,
  });
}

function runKeywordSearch(query, filters) {
  if (!metaReady || !searchCorpus) return;

  const t0 = performance.now();
  const terms = String(query || "")
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const browsing = !terms.length && filters?.status && filters.status !== "any";
  if (!terms.length && !browsing) {
    post({ type: "results", mode: "keyword", query: "", results: [], totalMatches: 0, scanned: 0, elapsedMs: 0 });
    return;
  }
  filters = { ...filters, allowNoImage: true };

  const limit = Number(filters?.limit || 48);
  const matched = [];
  let totalMatches = 0;

  for (let i = 0; i < count; i++) {
    if (!passesCommonFilters(i, filters)) continue;
    const text = searchCorpus[i];
    let ok = true;
    for (let t = 0; t < terms.length; t++) {
      if (text.indexOf(terms[t]) === -1) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    totalMatches++;
    // Rank hits in the record title above hits in other record text, and both above
    // hits that only appear in the image-only AI description.
    let rankScore = 1;
    if (labels && labels.items[i]) {
      const titleLow = (labels.items[i][0] || "").toLowerCase();
      const recLow = labels.items[i][4] || "";
      for (let t = 0; t < terms.length; t++) {
        if (titleLow.includes(terms[t])) rankScore += 6;
        else if (recLow.includes(terms[t])) rankScore += 3;
      }
      if (labels.items[i][2]) rankScore += 0.5;
    }
    if (objectTypeOf(i) === "no_artwork_placeholder") rankScore -= 3;
    matched.push([i, rankScore]);
  }

  matched.sort((a, b) => b[1] - a[1]);
  const topSlice = matched.slice(0, limit);
  const results = topSlice.map(([idx]) => hydrateItem(idx, null));
  const elapsedMs = Math.round(performance.now() - t0);

  post({
    type: "results",
    mode: "keyword",
    query,
    results,
    totalMatches,
    scanned: count,
    elapsedMs,
  });
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      await loadIndex(msg.dataBase || "/data");
    } else if (msg.type === "get-item") {
      await loadMetadata(msg.dataBase || "/data");
      const item = hydrateItem(msg.idx, null);
      post({ type: "item-detail", reqId: msg.reqId, item });
    } else if (msg.type === "sample") {
      // random items for the endless homepage wall: archive and object-type filters only
      await loadMetadata(msg.dataBase || "/data");
      const n = meta.items.length;
      const seen = new Set(msg.exclude || []);
      const f = { source: msg.filters?.source, objectType: msg.filters?.objectType, yearMin: 0, yearMax: 9999 };
      const items = [];
      for (let tries = 0; items.length < msg.count && tries < msg.count * 80; tries++) {
        const idx = Math.floor(Math.random() * n);
        if (seen.has(idx) || !passesCommonFilters(idx, f)) continue;
        seen.add(idx);
        const lab = labels ? labels.items[idx] : null;
        items.push({ idx, src: meta.items[idx][0], label: lab ? [lab[0], lab[1]].filter(Boolean).join(" — ") : `Record ${idx}` });
      }
      post({ type: "sample", reqId: msg.reqId, items });
    } else if (msg.type === "keyword-search") {
      await loadMetadata(msg.dataBase || "/data");
      runKeywordSearch(msg.query, msg.filters);
    } else if (msg.type === "search-by-idx") {
      await loadIndex(msg.dataBase || "/data");
      const idx = msg.idx;
      const base = idx * 768;
      const s = scales[idx] * INV_127;
      const vec = new Float32Array(768);
      let normSq = 0;
      for (let d = 0; d < 768; d++) {
        const v = embBytes[base + d] * s;
        vec[d] = v;
        normSq += v * v;
      }
      const inv = 1.0 / (Math.sqrt(normSq) + 1e-8);
      for (let d = 0; d < 768; d++) vec[d] *= inv;

      lastQueryVec = vec;
      const rec = meta.items[idx];
      lastQueryAspect = rec[rec.length - 1] * 0.01;
      post({ type: "embedded", embedMs: 0, backend: "indexed" });
      runVisualSearch(msg.filters, idx);
    } else if (msg.type === "embed-and-search") {
      await loadIndex(msg.dataBase || "/data");
      await ensureModel();

      post({ type: "status", stage: "embed", text: "Analyzing photograph…", pct: 70 });
      const tEmbed = performance.now();
      const vOuter = await embedSingleRaw(msg.outerRgba, msg.outerW, msg.outerH);
      const vInner = await embedSingleRaw(msg.innerRgba, msg.innerW, msg.innerH);

      const comb = new Float32Array(dim);
      let normSq = 0;
      for (let d = 0; d < dim; d++) {
        const val = vOuter[d] + vInner[d];
        comb[d] = val;
        normSq += val * val;
      }
      const invNorm = 1.0 / (Math.sqrt(normSq) + 1e-8);
      for (let d = 0; d < dim; d++) {
        comb[d] *= invNorm;
      }

      lastQueryVec = comb;
      lastQueryAspect = msg.aspect || 1.0;
      const embedMs = Math.round(performance.now() - tEmbed);

      post({ type: "embedded", embedMs, backend: modelBackend });
      runVisualSearch(msg.filters);
    } else if (msg.type === "filter") {
      if (msg.mode === "keyword") {
        await loadMetadata(msg.dataBase || "/data");
        runKeywordSearch(msg.query, msg.filters);
      } else {
        runVisualSearch(msg.filters, msg.excludeIdx ?? -1);
      }
    }
  } catch (err) {
    post({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
