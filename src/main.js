import { ThumbnailStore } from "./thumbs.js";

const DATA_BASE = (import.meta.env.VITE_DATA_BASE_URL || "/data").replace(/\/$/, "");
const MOSAIC_DISPLAY_COUNT = 216;

const thumbs = new ThumbnailStore(DATA_BASE);
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

// Header & Navigation
const brandHome = document.getElementById("brand-home");
const navSearch = document.getElementById("nav-search");
const navArchive = document.getElementById("nav-archive");
const navAbout = document.getElementById("nav-about");
const themeToggle = document.getElementById("theme-toggle");

// Hero & Search Panel
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const uploadPlaceholder = document.getElementById("upload-placeholder");
const sourceButtons = document.querySelectorAll(".seg-btn[data-source]");
const exampleChips = document.querySelectorAll(".example-chip");
const inlineArchiveLinks = document.querySelectorAll("[data-jump-archive]");

// Status banner
const statusBanner = document.getElementById("status-banner");
const statusText = document.getElementById("status-text");
const progressTrack = document.getElementById("progress-track");
const progressFill = document.getElementById("progress-fill");

// Mosaic Wall
const mosaicSection = document.getElementById("mosaic-section");
const mosaicGrid = document.getElementById("mosaic-grid");
const mosaicCaption = document.getElementById("mosaic-caption");
const mosaicSummary = document.getElementById("mosaic-summary");
const shuffleBtn = document.getElementById("shuffle-btn");
const shuffleMoreBtn = document.getElementById("shuffle-more-btn");

// Results Section
const resultsSection = document.getElementById("results-section");
const queryThumb = document.getElementById("query-thumb");
const queryNameEl = document.getElementById("query-name");
const backToArchiveBtn = document.getElementById("back-to-archive");
const cropFrameWrap = document.getElementById("crop-frame-wrap");
const extraTrimCheckbox = document.getElementById("extra-trim");
const aspectFilterEl = document.getElementById("aspect-filter");
const handexOnlyEl = document.getElementById("handex-only");
const handexWrap = document.getElementById("handex-wrap");
const yearWrap = document.getElementById("year-wrap");
const yearMinEl = document.getElementById("year-min");
const yearMaxEl = document.getElementById("year-max");
const resultsEyebrow = document.getElementById("results-eyebrow");
const resultsHeading = document.getElementById("results-heading");
const resultsGrid = document.getElementById("results-grid");

// Compare / Inspect Modal
const compareDialog = document.getElementById("compare-dialog");
const compareEyebrow = document.getElementById("compare-eyebrow");
const compareTitle = document.getElementById("compare-title");
const dialogClose = document.getElementById("dialog-close");
const compareControls = document.getElementById("compare-controls");
const modeSideBtn = document.getElementById("mode-side");
const modeOverlayBtn = document.getElementById("mode-overlay");
const compareGrayEl = document.getElementById("compare-gray");
const blendSliderWrap = document.getElementById("blend-slider-wrap");
const blendSlider = document.getElementById("blend-slider");
const compareSideView = document.getElementById("compare-side-view");
const compareOverlayView = document.getElementById("compare-overlay-view");
const inspectSingleView = document.getElementById("inspect-single-view");
const inspectImg = document.getElementById("inspect-img");
const cmpQueryImg = document.getElementById("cmp-query-img");
const cmpMatchImg = document.getElementById("cmp-match-img");
const cmpQueryCap = document.getElementById("cmp-query-cap");
const cmpMatchCap = document.getElementById("cmp-match-cap");
const cmpOvBase = document.getElementById("cmp-ov-base");
const cmpOvTop = document.getElementById("cmp-ov-top");
const compareMeta = document.getElementById("compare-meta");
const findSimilarBtn = document.getElementById("find-similar-btn");
const cmpExtLink = document.getElementById("cmp-ext-link");
const cmpCatLink = document.getElementById("cmp-cat-link");

// About Modal
const aboutDialog = document.getElementById("about-dialog");
const aboutClose = document.getElementById("about-close");

// App State
let currentSource = "all";
let currentImageBitmap = null;
let currentQueryUrl = null;
let currentQueryLabel = "";
let currentQueryIdx = -1; // >= 0 when searching from an existing archive painting
let currentRenderToken = 0;
let indexReady = false;
let totalRecords = 36877;

// Mosaic Pool State (loaded in one single ~750 KB fetch)
let mosaicTiles = []; // Array of { idx, src, label, url }
let pendingItemRequests = new Map();
let nextReqId = 1;
let activeInspectItem = null;
let activeInspectThumbUrl = "";

// Theme persistence
(function initTheme() {
  const saved = localStorage.getItem("wartime-art-theme");
  if (saved === "dark") {
    document.documentElement.classList.add("dark");
  }
})();

themeToggle.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

function showStatus(text, pct = null) {
  statusText.textContent = text;
  statusBanner.classList.remove("hidden");
  if (pct === null) {
    progressTrack.classList.add("hidden");
  } else {
    progressTrack.classList.remove("hidden");
    progressFill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
  }
}

function hideStatus() {
  statusBanner.classList.add("hidden");
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getFilters() {
  return {
    source: currentSource,
    aspectFilter: aspectFilterEl.checked,
    handexOnly: handexOnlyEl.checked,
    yearMin: Number(yearMinEl.value),
    yearMax: Number(yearMaxEl.value),
    topK: 24,
  };
}

function updateFilterVisibility() {
  const showGs = currentSource === "all" || currentSource === "gs";
  handexWrap.classList.toggle("hidden", !showGs);
  yearWrap.classList.toggle("hidden", !showGs);
}

function setActiveSource(source) {
  currentSource = source;
  sourceButtons.forEach((b) => {
    const on = b.dataset.source === source;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  updateFilterVisibility();
  if (!resultsSection.classList.contains("hidden")) {
    worker.postMessage({ type: "filter", filters: getFilters(), excludeIdx: currentQueryIdx });
  } else if (mosaicTiles.length) {
    renderMosaicWall(false);
  }
}

function showArchiveWall() {
  resultsSection.classList.add("hidden");
  mosaicSection.classList.remove("hidden");
  navArchive.classList.add("active");
  navSearch.classList.remove("active");
}

function showResultsView() {
  mosaicSection.classList.add("hidden");
  resultsSection.classList.remove("hidden");
  navSearch.classList.add("active");
  navArchive.classList.remove("active");
}

/* ---------------- Instant Archive Mosaic Wall ---------------- */

async function loadMosaicWall() {
  try {
    const [metaRes, binRes] = await Promise.all([
      fetch(`${DATA_BASE}/mosaic.json`),
      fetch(`${DATA_BASE}/mosaic.bin`),
    ]);
    if (!metaRes.ok || !binRes.ok) return;
    const metaJson = await metaRes.json();
    const buf = await binRes.arrayBuffer();

    mosaicTiles = metaJson.tiles.map(([idx, offset, length, src, label]) => {
      const blob = new Blob([buf.slice(offset, offset + length)], { type: "image/webp" });
      return {
        idx,
        src,
        label,
        url: URL.createObjectURL(blob),
      };
    });

    renderMosaicWall(true);
  } catch {
    // Mosaic is progressive enhancement; fail silently if missing
  }
}

function filterMosaicPool() {
  if (currentSource === "all") return mosaicTiles;
  if (currentSource === "gs") return mosaicTiles.filter((t) => t.src === 0);
  if (currentSource === "dhm") return mosaicTiles.filter((t) => t.src === 1 || t.src === 2);
  if (currentSource === "err") return mosaicTiles.filter((t) => t.src === 3 || t.src === 4);
  return mosaicTiles;
}

function renderMosaicWall(shuffle = true) {
  const pool = filterMosaicPool().slice();
  if (!pool.length) return;

  if (shuffle) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }

  const shown = pool.slice(0, Math.min(MOSAIC_DISPLAY_COUNT, pool.length));
  const frag = document.createDocumentFragment();

  for (const tile of shown) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mosaic-tile";
    btn.title = tile.label;
    btn.setAttribute("aria-label", tile.label);

    const img = document.createElement("img");
    img.src = tile.url;
    img.alt = tile.label;
    img.decoding = "async";
    btn.appendChild(img);

    btn.addEventListener("mouseenter", () => {
      mosaicCaption.textContent = tile.label;
    });
    btn.addEventListener("focus", () => {
      mosaicCaption.textContent = tile.label;
    });
    btn.addEventListener("click", () => openArchiveTileModal(tile));

    frag.appendChild(btn);
  }

  mosaicGrid.innerHTML = "";
  mosaicGrid.appendChild(frag);
  mosaicCaption.textContent = "Click any painting to inspect or find visual matches";

  const sourceNames = {
    all: `${totalRecords.toLocaleString()} indexed wartime photographs`,
    gs: "27,231 German auction catalogue photographs (1933–1945)",
    dhm: "7,370 Linz & Göring archive photographs",
    err: "2,276 ERR & wartime loss photographs",
  };
  mosaicSummary.textContent = `Showing ${shown.length} random photographs from ${sourceNames[currentSource] || sourceNames.all}.`;
}

function fetchItemDetail(idx) {
  return new Promise((resolve, reject) => {
    const reqId = nextReqId++;
    pendingItemRequests.set(reqId, { resolve, reject });
    worker.postMessage({ type: "get-item", reqId, idx, dataBase: DATA_BASE });
  });
}

async function openArchiveTileModal(tile) {
  // Show modal immediately with mosaic tile, then upgrade to crisp 180px archive thumb & full metadata
  activeInspectItem = null;
  activeInspectThumbUrl = tile.url;

  compareEyebrow.textContent = "ARCHIVE RECORD";
  compareTitle.textContent = tile.label;
  compareControls.classList.add("hidden");
  compareSideView.classList.add("hidden");
  compareOverlayView.classList.add("hidden");
  inspectSingleView.classList.remove("hidden");
  inspectImg.src = tile.url;
  compareMeta.innerHTML = `<p style="margin:0;color:var(--muted)">Loading archive citation…</p>`;
  findSimilarBtn.classList.add("hidden");
  cmpExtLink.classList.add("hidden");
  cmpCatLink.classList.add("hidden");

  compareDialog.showModal();

  try {
    const [item, hiUrl] = await Promise.all([
      fetchItemDetail(tile.idx),
      thumbs.init().then(() => thumbs.getUrl(tile.idx)).catch(() => null),
    ]);
    activeInspectItem = item;
    if (hiUrl) {
      activeInspectThumbUrl = hiUrl;
      inspectImg.src = hiUrl;
    }
    compareEyebrow.textContent = item.sourceLabel.toUpperCase();
    compareTitle.textContent = item.title;
    renderMetaTable(item, false);
    findSimilarBtn.classList.remove("hidden");
    setModalLinks(item);
  } catch {
    compareMeta.innerHTML = `<p style="margin:0;color:var(--muted)">Could not load full record details.</p>`;
  }
}

/* ---------------- Visual Search & Preprocessing ---------------- */

function renderGrayCropRgba(bitmap, insetFrac = 0, maxSide = 512) {
  const bw = bitmap.width;
  const bh = bitmap.height;
  const sx = Math.round(bw * insetFrac);
  const sy = Math.round(bh * insetFrac);
  const sw = Math.max(16, bw - 2 * sx);
  const sh = Math.max(16, bh - 2 * sy);

  const scale = Math.min(1.0, maxSide / Math.max(sw, sh));
  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
  const imgData = ctx.getImageData(0, 0, dw, dh);
  const d = imgData.data;

  // ITU-R BT.601 luminance (matches PIL Image.convert('L'))
  for (let i = 0; i < d.length; i += 4) {
    const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    d[i] = lum;
    d[i + 1] = lum;
    d[i + 2] = lum;
    d[i + 3] = 255;
  }

  return { rgba: d.buffer, w: dw, h: dh };
}

function submitCurrentPhotoQuery() {
  if (!currentImageBitmap) return;
  const baseInset = extraTrimCheckbox.checked ? 0.12 : 0.0;
  const outer = renderGrayCropRgba(currentImageBitmap, baseInset, 512);
  const inner = renderGrayCropRgba(currentImageBitmap, baseInset + 0.10, 512);
  const aspect = outer.w / Math.max(1, outer.h);

  showStatus("Searching 36,877 wartime photographs…", 20);
  worker.postMessage(
    {
      type: "embed-and-search",
      dataBase: DATA_BASE,
      outerRgba: outer.rgba,
      outerW: outer.w,
      outerH: outer.h,
      innerRgba: inner.rgba,
      innerW: inner.w,
      innerH: inner.h,
      aspect,
      filters: getFilters(),
    },
    [outer.rgba, inner.rgba]
  );
}

async function handleQueryBlob(blob, label) {
  if (currentQueryUrl && currentQueryUrl.startsWith("blob:")) {
    URL.revokeObjectURL(currentQueryUrl);
  }
  currentQueryUrl = URL.createObjectURL(blob);
  currentQueryLabel = label;
  currentQueryIdx = -1;

  const bitmap = await createImageBitmap(blob);
  if (currentImageBitmap) currentImageBitmap.close();
  currentImageBitmap = bitmap;

  uploadPlaceholder.textContent = label;
  queryThumb.src = currentQueryUrl;
  queryNameEl.textContent = label;
  cropFrameWrap.classList.remove("hidden");

  showResultsView();
  submitCurrentPhotoQuery();
}

async function handleFile(file) {
  if (!file || !file.type.startsWith("image/")) {
    showStatus("Please choose an image file (JPEG, PNG, or WebP).", null);
    return;
  }
  exampleChips.forEach((b) => b.classList.remove("active"));
  extraTrimCheckbox.checked = false;
  await handleQueryBlob(file, file.name);
}

async function handleExampleClick(btn) {
  exampleChips.forEach((b) => b.classList.toggle("active", b === btn));
  const url = btn.dataset.sample;
  const label = btn.dataset.label || url;
  showStatus(`Loading ${label}…`, 10);
  const res = await fetch(url);
  if (!res.ok) {
    showStatus("Could not load example photograph.", null);
    return;
  }
  const blob = await res.blob();
  extraTrimCheckbox.checked = false;
  await handleQueryBlob(blob, label);
}

function searchFromArchiveItem(item, thumbUrl) {
  exampleChips.forEach((b) => b.classList.remove("active"));
  currentQueryIdx = item.idx;
  currentQueryLabel = item.title;
  currentQueryUrl = thumbUrl;
  if (currentImageBitmap) {
    currentImageBitmap.close();
    currentImageBitmap = null;
  }

  uploadPlaceholder.textContent = item.title;
  queryThumb.src = thumbUrl;
  queryNameEl.textContent = item.title;
  cropFrameWrap.classList.add("hidden");

  compareDialog.close();
  showResultsView();
  showStatus("Finding visually similar wartime photographs…", 50);

  worker.postMessage({
    type: "search-by-idx",
    idx: item.idx,
    dataBase: DATA_BASE,
    filters: getFilters(),
  });
}

/* ---------------- Results Rendering & Modals ---------------- */

function formatPercent(score) {
  const pct = Math.max(0, Math.min(100, Math.round(score * 100)));
  return `${pct}%`;
}

function renderMetaTable(item, showScore = true) {
  const rows = [
    ["Archive", item.sourceLabel],
    ["Record", item.title],
  ];
  if (item.subtitle) rows.push(["Details", item.subtitle]);
  if (item.detail) rows.push(["Plate / Info", item.detail]);
  if (showScore) {
    rows.push(["Visual match", `${formatPercent(item.score)} similarity`]);
  }
  if (item.url) {
    rows.push([
      "Source URL",
      `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.url)}</a>`,
    ]);
  }

  compareMeta.innerHTML = `<dl>${rows
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${k === "Source URL" ? v : escapeHtml(v)}</dd>`)
    .join("")}</dl>`;
}

function setModalLinks(item) {
  if (item.url) {
    cmpExtLink.href = item.url;
    cmpExtLink.classList.remove("hidden");
  } else {
    cmpExtLink.classList.add("hidden");
  }
  if (item.catUrl && item.catUrl !== item.url) {
    cmpCatLink.href = item.catUrl;
    cmpCatLink.classList.remove("hidden");
  } else {
    cmpCatLink.classList.add("hidden");
  }
}

function openCompareModal(item, thumbUrl) {
  activeInspectItem = item;
  activeInspectThumbUrl = thumbUrl;

  compareEyebrow.textContent = `${item.sourceLabel.toUpperCase()} · ${formatPercent(item.score)} VISUAL MATCH`;
  compareTitle.textContent = item.title;

  compareControls.classList.remove("hidden");
  inspectSingleView.classList.add("hidden");
  modeSideBtn.classList.add("active");
  modeOverlayBtn.classList.remove("active");
  compareSideView.classList.remove("hidden");
  compareOverlayView.classList.add("hidden");
  blendSliderWrap.classList.add("hidden");

  cmpQueryImg.src = currentQueryUrl || "";
  cmpMatchImg.src = thumbUrl || "";
  cmpQueryCap.textContent = currentQueryLabel;
  cmpMatchCap.textContent = [item.sourceLabel, item.detail].filter(Boolean).join(" · ");

  cmpOvBase.src = currentQueryUrl || "";
  cmpOvTop.src = thumbUrl || "";
  cmpOvTop.style.opacity = String(Number(blendSlider.value) / 100);
  cmpQueryImg.classList.toggle("grayscale", compareGrayEl.checked);
  cmpOvBase.classList.toggle("grayscale", compareGrayEl.checked);

  renderMetaTable(item, true);
  findSimilarBtn.classList.remove("hidden");
  setModalLinks(item);
  compareDialog.showModal();
}

async function renderResults(results, scanned) {
  const token = ++currentRenderToken;
  hideStatus();
  showResultsView();

  resultsEyebrow.textContent = `SEARCHED ${scanned.toLocaleString()} PHOTOGRAPHS`;
  resultsHeading.textContent = results.length
    ? `Closest matches`
    : "No matches for these filters";

  resultsGrid.innerHTML = "";
  if (!results.length) {
    resultsGrid.innerHTML = `<p style="grid-column:1/-1;color:var(--muted)">Try switching to All archives, widening the year range, or turning off "Similar shape".</p>`;
    return;
  }

  const cardRefs = [];
  const frag = document.createDocumentFragment();

  results.forEach((item) => {
    const isStrong = item.score >= 0.85;
    const card = document.createElement("article");
    card.className = "result-card";

    const frame = document.createElement("div");
    frame.className = "card-frame";
    frame.title = "Compare side by side";

    const img = document.createElement("img");
    img.alt = item.title;
    img.loading = "lazy";
    frame.appendChild(img);

    const stamp = document.createElement("span");
    stamp.className = `match-stamp${isStrong ? " strong" : ""}`;
    stamp.textContent = formatPercent(item.score);
    frame.appendChild(stamp);

    const text = document.createElement("div");
    text.className = "card-text";
    const captionParts = [item.subtitle, item.detail].filter(Boolean).join(" · ");
    text.innerHTML = `
      <div class="card-archive">${escapeHtml(item.sourceLabel)}</div>
      <h3 class="card-title">${escapeHtml(item.title)}</h3>
      ${captionParts ? `<p class="card-caption">${escapeHtml(captionParts)}</p>` : ""}
      <div class="card-links">
        <button type="button" class="compare-btn">Compare</button>
        ${
          item.url
            ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">Original archive ↗</a>`
            : ""
        }
      </div>
    `;

    card.appendChild(frame);
    card.appendChild(text);
    frag.appendChild(card);

    const openHandler = () => openCompareModal(item, img.src);
    frame.addEventListener("click", openHandler);
    text.querySelector(".compare-btn").addEventListener("click", openHandler);

    cardRefs.push({ item, img });
  });

  resultsGrid.appendChild(frag);

  // Range-fetch only the visible top-24 thumbnails (~3 KB each)
  await thumbs.init();
  await Promise.all(
    cardRefs.map(async ({ item, img }) => {
      try {
        const url = await thumbs.getUrl(item.idx);
        if (token === currentRenderToken && url) {
          img.src = url;
        }
      } catch {
        // Leave clean frame on individual fetch failure
      }
    })
  );
}

/* ---------------- Worker Messages ---------------- */

worker.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === "index-progress") {
    // Only show index loading progress if user has already started a query
    if (!resultsSection.classList.contains("hidden")) {
      showStatus(`Loading wartime index (${msg.loadedMb} / ${msg.totalMb} MB)…`, msg.pct);
    }
  } else if (msg.type === "index-ready") {
    indexReady = true;
    totalRecords = msg.manifest.count;
    thumbs.init(msg.manifest.thumb_idx_file).catch(() => {});
  } else if (msg.type === "status") {
    showStatus(msg.text, msg.pct ?? null);
  } else if (msg.type === "model-ready") {
    showStatus("Analyzing painting photograph…", 80);
  } else if (msg.type === "item-detail") {
    const req = pendingItemRequests.get(msg.reqId);
    if (req) {
      pendingItemRequests.delete(msg.reqId);
      req.resolve(msg.item);
    }
  } else if (msg.type === "results") {
    renderResults(msg.results, msg.scanned);
  } else if (msg.type === "error") {
    showStatus(`Something went wrong: ${msg.message}`, null);
  }
};

/* ---------------- Event Listeners ---------------- */

dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files[0]) {
    handleFile(fileInput.files[0]);
  }
});

// Drag & drop directly onto capsule OR anywhere on the window
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  if (e.dataTransfer?.files?.[0]) {
    handleFile(e.dataTransfer.files[0]);
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.target !== dropzone && !dropzone.contains(e.target) && e.dataTransfer?.files?.[0]) {
    handleFile(e.dataTransfer.files[0]);
  }
});

sourceButtons.forEach((btn) => {
  btn.addEventListener("click", () => setActiveSource(btn.dataset.source));
});

inlineArchiveLinks.forEach((btn) => {
  btn.addEventListener("click", () => {
    setActiveSource(btn.dataset.jumpArchive);
    showArchiveWall();
    mosaicSection.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});

exampleChips.forEach((btn) => btn.addEventListener("click", () => handleExampleClick(btn)));

shuffleBtn.addEventListener("click", () => renderMosaicWall(true));
shuffleMoreBtn.addEventListener("click", () => renderMosaicWall(true));

backToArchiveBtn.addEventListener("click", () => {
  showArchiveWall();
});

brandHome.addEventListener("click", (e) => {
  e.preventDefault();
  exampleChips.forEach((b) => b.classList.remove("active"));
  uploadPlaceholder.textContent = "Drop a painting photo here…";
  showArchiveWall();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

navArchive.addEventListener("click", () => {
  showArchiveWall();
  mosaicSection.scrollIntoView({ behavior: "smooth", block: "start" });
});

navSearch.addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: "smooth" });
  dropzone.focus();
});

navAbout.addEventListener("click", () => aboutDialog.showModal());
aboutClose.addEventListener("click", () => aboutDialog.close());
aboutDialog.addEventListener("click", (e) => {
  if (e.target === aboutDialog) aboutDialog.close();
});

extraTrimCheckbox.addEventListener("change", () => {
  if (currentImageBitmap) submitCurrentPhotoQuery();
});

function triggerRefilter() {
  updateFilterVisibility();
  if (!resultsSection.classList.contains("hidden")) {
    worker.postMessage({ type: "filter", filters: getFilters(), excludeIdx: currentQueryIdx });
  }
}

aspectFilterEl.addEventListener("change", triggerRefilter);
handexOnlyEl.addEventListener("change", triggerRefilter);
yearMinEl.addEventListener("change", triggerRefilter);
yearMaxEl.addEventListener("change", triggerRefilter);

// Compare / Inspect modal controls
dialogClose.addEventListener("click", () => compareDialog.close());
compareDialog.addEventListener("click", (e) => {
  if (e.target === compareDialog) compareDialog.close();
});

modeSideBtn.addEventListener("click", () => {
  modeSideBtn.classList.add("active");
  modeOverlayBtn.classList.remove("active");
  compareSideView.classList.remove("hidden");
  compareOverlayView.classList.add("hidden");
  blendSliderWrap.classList.add("hidden");
});

modeOverlayBtn.addEventListener("click", () => {
  modeOverlayBtn.classList.add("active");
  modeSideBtn.classList.remove("active");
  compareSideView.classList.add("hidden");
  compareOverlayView.classList.remove("hidden");
  blendSliderWrap.classList.remove("hidden");
});

compareGrayEl.addEventListener("change", () => {
  cmpQueryImg.classList.toggle("grayscale", compareGrayEl.checked);
  cmpOvBase.classList.toggle("grayscale", compareGrayEl.checked);
});

blendSlider.addEventListener("input", () => {
  cmpOvTop.style.opacity = String(Number(blendSlider.value) / 100);
});

findSimilarBtn.addEventListener("click", () => {
  if (activeInspectItem) {
    searchFromArchiveItem(activeInspectItem, activeInspectThumbUrl);
  }
});

// Boot: immediately load the 216-painting archive mosaic AND preload the 36,877-record index in background
updateFilterVisibility();
navArchive.classList.add("active");
loadMosaicWall();
worker.postMessage({ type: "init", dataBase: DATA_BASE });
