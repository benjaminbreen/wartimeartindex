/**
 * Dedicated Web Worker for client-side DINOv2-Base (fp16) inference and int8 cosine search.
 * Runs 100% locally in the user's browser; uploaded images never leave the device.
 */

import { AutoImageProcessor, AutoModel, RawImage, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const DATA_CACHE = "pvi-data-v2";
const INV_127 = 1.0 / 127.0;

let dataBase = "/data";
let manifest = null;
let meta = null;
let embBytes = null; // Int8Array of length N * 768
let scales = null; // Float32Array of length N
let dim = 768;
let count = 0;

let processor = null;
let model = null;
let modelBackend = "wasm";
let modelReady = false;
let indexReady = false;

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

async function loadIndex(base) {
  if (indexReady) return;
  dataBase = base.replace(/\/$/, "");

  const manBuf = await fetchCachedWithProgress(`${dataBase}/manifest.json`);
  manifest = JSON.parse(new TextDecoder().decode(manBuf));
  dim = manifest.dim;
  count = manifest.count;

  const metaBuf = await fetchCachedWithProgress(`${dataBase}/meta.json`);
  meta = JSON.parse(new TextDecoder().decode(metaBuf));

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

  // NOTE:
  // 1) Do NOT use dtype: "q8" for Xenova/dinov2-base — dynamic uint8 quantization
  //    corrupts DINOv2 ViT patch embeddings.
  // 2) Do NOT run fp16 activations on WebGPU shader-f16 — half-precision LayerNorm/Attention
  //    drops cosine similarity ~0.12 (0.91 -> 0.78). Running fp16 weights on WASM SIMD keeps
  //    the half-size ~173 MB download while evaluating activations in fp32 for exact parity
  //    with PyTorch facebook/dinov2-base (~0.91 Rank #1 on verified matches).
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
  const hidden = outputs.last_hidden_state; // shape [1, 1 + numPatches, 768]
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

function hydrateItem(idx, score = 1.0) {
  const rec = meta.items[idx];
  const src = rec[0];
  if (src === 0) {
    const [, catIdx, pageNum, plateLabel, aspect100] = rec;
    const [slug, house, catTitle, year, isHandex] = meta.cats[catIdx];
    const pageUrl = pageNum
      ? `https://digi.ub.uni-heidelberg.de/diglit/${slug}/${pageNum}`
      : `https://digi.ub.uni-heidelberg.de/diglit/${slug}`;
    const plateClean = formatPlateLabel(plateLabel);
    return {
      idx,
      score,
      src,
      archiveName: "German Sales Catalogue",
      sourceLabel: year ? `German Sales · ${year}` : "German Sales · 1933–45",
      title: house || catTitle || slug,
      subtitle: catTitle || "",
      detail: [plateClean, isHandex ? "Annotated copy" : ""].filter(Boolean).join(" · "),
      year,
      isHandex: Boolean(isHandex),
      aspect: aspect100 / 100,
      url: pageUrl,
      catUrl: `https://digi.ub.uni-heidelberg.de/diglit/${slug}`,
    };
  }
  if (src === 1 || src === 2) {
    const [, code, acc, title, prov, dims, aspect100] = rec;
    const isLinz = src === 1;
    const url = isLinz
      ? `https://www.dhm.de/datenbank/linzdbv2/queryresult.php?single_obj=${encodeURIComponent(code)}`
      : `https://www.dhm.de/datenbank/goering/dhm_goering.php?seite=5&fld_0=${encodeURIComponent(code)}`;
    return {
      idx,
      score,
      src,
      archiveName: isLinz ? "Linz Collection (DHM)" : "Göring Collection (DHM)",
      sourceLabel: isLinz ? `Linz Collection · ${acc}` : `Göring Collection · ${code}`,
      title: title || acc,
      subtitle: prov || "",
      detail: dims ? `Size: ${dims}` : "",
      year: 0,
      isHandex: false,
      aspect: aspect100 / 100,
      url,
      catUrl: "",
    };
  }
  const [, inv, title, note, url, aspect100] = rec;
  return {
    idx,
    score,
    src,
    archiveName: src === 3 ? "ERR Jeu de Paume" : "Wartime Loss Archive",
    sourceLabel: src === 3 ? `ERR Archive · ${inv}` : "Wartime Loss List",
    title: title || inv,
    subtitle: note || "",
    detail: src === 3 ? `Record ${inv}` : "",
    year: 0,
    isHandex: false,
    aspect: aspect100 / 100,
    url: url || "",
    catUrl: "",
  };
}

function runSearch(filters, excludeIdx = -1) {
  if (!indexReady || !lastQueryVec) return;

  const t0 = performance.now();
  const q = lastQueryVec;
  const sourceFilter = filters?.source || "all";
  const aspectFilter = filters?.aspectFilter !== false;
  const handexOnly = Boolean(filters?.handexOnly);
  const yearMin = Number(filters?.yearMin || 1933);
  const yearMax = Number(filters?.yearMax || 1945);
  const topK = Number(filters?.topK || 24);
  const qAsp = lastQueryAspect || 1.0;

  const topIdx = new Int32Array(topK);
  const topScores = new Float32Array(topK);
  topScores.fill(-2.0);
  let minScore = -2.0;
  let minPos = 0;
  let scanned = 0;

  const items = meta.items;
  const cats = meta.cats;
  const emb = embBytes;
  const sc = scales;

  for (let i = 0; i < count; i++) {
    if (i === excludeIdx) continue;
    const rec = items[i];
    const src = rec[0];

    if (sourceFilter === "gs" && src !== 0) continue;
    if (sourceFilter === "dhm" && src !== 1 && src !== 2) continue;
    if (sourceFilter === "err" && src !== 3 && src !== 4) continue;

    if (src === 0) {
      const cat = cats[rec[1]];
      const yr = cat[3];
      if (yr && (yr < yearMin || yr > yearMax)) continue;
      if (handexOnly && !cat[4]) continue;
    } else if (handexOnly) {
      continue;
    }

    if (aspectFilter) {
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
    results,
    scanned,
    elapsedMs,
    backend: modelBackend,
  });
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === "init") {
      await loadIndex(msg.dataBase || "/data");
    } else if (msg.type === "get-item") {
      if (!indexReady) {
        await loadIndex(msg.dataBase || "/data");
      }
      const item = hydrateItem(msg.idx, 1.0);
      post({ type: "item-detail", reqId: msg.reqId, item });
    } else if (msg.type === "search-by-idx") {
      // Instant zero-model visual search using an existing archive painting's precomputed vector
      if (!indexReady) {
        await loadIndex(msg.dataBase || "/data");
      }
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
      runSearch(msg.filters, idx);
    } else if (msg.type === "embed-and-search") {
      if (!indexReady) {
        await loadIndex(msg.dataBase || "/data");
      }
      await ensureModel();

      post({ type: "status", stage: "embed", text: "Analyzing painting photograph…", pct: 70 });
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
      runSearch(msg.filters);
    } else if (msg.type === "filter") {
      runSearch(msg.filters, msg.excludeIdx ?? -1);
    }
  } catch (err) {
    post({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
