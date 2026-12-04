import { ThumbnailStore } from "./thumbs.js";
import { loadRecord, renderRecord, recordTitle, recordEyebrow, recordCitation } from "./records.js";

const DATA_BASE = (import.meta.env.VITE_DATA_BASE_URL || "/data").replace(/\/$/, "");
const MOSAIC_DISPLAY_COUNT = 216;
const DECORATIVE_TYPE_NAMES = new Set([
  "ceramics_porcelain",
  "silver_metalwork",
  "textile_tapestry",
  "coins_medals",
  "jewelry_miniature",
  "decorative_other",
]);

const thumbs = new ThumbnailStore(DATA_BASE);
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

// Header & Navigation
const brandHome = document.getElementById("brand-home");
const navSearch = document.getElementById("nav-search");
const navArchive = document.getElementById("nav-archive");
const navAbout = document.getElementById("nav-about");
const themeToggle = document.getElementById("theme-toggle");

// Hero & Search Panel
const searchForm = document.getElementById("search-form");
const keywordInput = document.getElementById("keyword-input");
const choosePhotoBtn = document.getElementById("choose-photo-btn");
const fileInput = document.getElementById("file-input");
const sourceButtons = document.querySelectorAll(".seg-btn[data-source]");
const objTypeButtons = document.querySelectorAll(".seg-btn[data-objtype]");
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
const mosaicMore = document.getElementById("mosaic-more");

// Results Section
const resultsSection = document.getElementById("results-section");
const queryThumb = document.getElementById("query-thumb");
const queryKicker = document.getElementById("query-kicker");
const queryNameEl = document.getElementById("query-name");
const backToArchiveBtn = document.getElementById("back-to-archive");
const cropFrameWrap = document.getElementById("crop-frame-wrap");
const aspectWrap = document.getElementById("aspect-wrap");
const extraTrimCheckbox = document.getElementById("extra-trim");
const aspectFilterEl = document.getElementById("aspect-filter");
const handexOnlyEl = document.getElementById("handex-only");
const handexWrap = document.getElementById("handex-wrap");
const yearWrap = document.getElementById("year-wrap");
const yearMinEl = document.getElementById("year-min");
const yearMaxEl = document.getElementById("year-max");
const statusFilterEl = document.getElementById("status-filter");
const resultsEyebrow = document.getElementById("results-eyebrow");
const resultsHeading = document.getElementById("results-heading");
const resultsHint = document.getElementById("results-hint");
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
const inspectSplitView = document.getElementById("inspect-split-view");
const inspectImg = document.getElementById("inspect-img");
const inspectRail = document.getElementById("inspect-rail");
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
let currentMode = "archive"; // 'archive' | 'visual' | 'keyword'
let currentSource = "all";
let currentObjType = "all";
let currentKeyword = "";
let currentImageBitmap = null;
let currentQueryUrl = null;
let currentQueryLabel = "";
let currentQueryIdx = -1;
let currentRenderToken = 0;
let totalRecords = 36877;

let mosaicTypes = [];
let mosaicTiles = [];
let pendingItemRequests = new Map();
let nextReqId = 1;
let activeInspectItem = null;
let activeInspectThumbUrl = "";
let keywordDebounce = null;
let resultLimit = 48;

// Theme persistence
(function initTheme() {
  if (localStorage.getItem("wartime-art-theme") === "dark") {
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
    objectType: currentObjType,
    aspectFilter: aspectFilterEl.checked,
    handexOnly: handexOnlyEl.checked,
    yearMin: Number(yearMinEl.value),
    yearMax: Number(yearMaxEl.value),
    status: statusFilterEl.value,
    topK: 24,
    limit: resultLimit,
  };
}

function updateFilterVisibility() {
  const showGs = currentSource === "all" || currentSource === "gs";
  handexWrap.classList.toggle("hidden", !showGs);
  yearWrap.classList.toggle("hidden", !showGs);
  const isVisual = currentMode === "visual";
  aspectWrap.classList.toggle("hidden", !isVisual);
  cropFrameWrap.classList.toggle("hidden", !(isVisual && currentImageBitmap));
}

function triggerRefilter() {
  updateFilterVisibility();
  if (currentMode === "keyword" && !currentKeyword.trim() && statusFilterEl.value === "any") {
    showArchiveWall();
  } else if (currentMode === "keyword") {
    worker.postMessage({
      type: "filter",
      mode: "keyword",
      query: currentKeyword,
      dataBase: DATA_BASE,
      filters: getFilters(),
    });
  } else if (currentMode === "visual") {
    worker.postMessage({
      type: "filter",
      mode: "visual",
      dataBase: DATA_BASE,
      filters: getFilters(),
      excludeIdx: currentQueryIdx,
    });
  } else if (mosaicTiles.length) {
    renderMosaicWall(false);
  }
}

function setActiveSource(source) {
  currentSource = source;
  sourceButtons.forEach((b) => {
    const on = b.dataset.source === source;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  triggerRefilter();
}

function setActiveObjType(objType) {
  currentObjType = objType;
  objTypeButtons.forEach((b) => {
    const on = b.dataset.objtype === objType;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  triggerRefilter();
}

function showArchiveWall() {
  currentMode = "archive";
  resultsSection.classList.add("hidden");
  mosaicSection.classList.remove("hidden");
  navArchive.classList.add("active");
  navSearch.classList.remove("active");
  if (mosaicTiles.length) renderMosaicWall(false);
}

function showResultsView(mode) {
  currentMode = mode;
  mosaicSection.classList.add("hidden");
  resultsSection.classList.remove("hidden");
  navSearch.classList.add("active");
  navArchive.classList.remove("active");
  updateFilterVisibility();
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
    mosaicTypes = metaJson.types || [];

    mosaicTiles = metaJson.tiles.map((row) => {
      // Support both enriched 6-tuple [idx, off, len, src, typeId, label] and legacy 5-tuple
      const hasType = row.length >= 6;
      const idx = row[0];
      const offset = row[1];
      const length = row[2];
      const src = row[3];
      const typeName = hasType ? mosaicTypes[row[4]] || "" : "";
      const label = hasType ? row[5] : row[4];
      const blob = new Blob([buf.slice(offset, offset + length)], { type: "image/webp" });
      return {
        idx,
        src,
        typeName,
        label,
        url: URL.createObjectURL(blob),
      };
    });

    renderMosaicWall(true);
  } catch {
    // Progressive enhancement
  }
}

function filterMosaicPool() {
  return mosaicTiles.filter((t) => {
    if (currentSource === "gs" && t.src !== 0) return false;
    if (currentSource === "dhm" && t.src !== 1 && t.src !== 2) return false;
    if (currentSource === "err" && t.src !== 3 && t.src !== 4) return false;
    if (currentObjType !== "all" && t.typeName) {
      if (currentObjType === "decorative") {
        if (!DECORATIVE_TYPE_NAMES.has(t.typeName)) return false;
      } else if (t.typeName !== currentObjType) {
        return false;
      }
    }
    return true;
  });
}

function makeMosaicTile(tile) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "mosaic-tile";
  btn.title = tile.label;
  btn.setAttribute("aria-label", tile.label);

  const img = document.createElement("img");
  img.alt = tile.label;
  img.decoding = "async";
  if (tile.url) img.src = tile.url;
  else {
    btn.classList.add("loading");
    thumbs
      .getUrl(tile.idx)
      .then((u) => {
        if (u) {
          tile.url = u;
          img.src = u;
        }
      })
      .catch(() => {})
      .finally(() => btn.classList.remove("loading"));
  }
  btn.appendChild(img);

  btn.addEventListener("mouseenter", () => {
    mosaicCaption.textContent = tile.label;
  });
  btn.addEventListener("focus", () => {
    mosaicCaption.textContent = tile.label;
  });
  btn.addEventListener("click", () => openArchiveTileModal(tile));
  return btn;
}

/* Endless wall: past the instant first screen, keep adding random photographs from the whole
   collection (thumbnails fetched by byte range) until WALL_MAX, then point to the full wall. */
const WALL_BATCH = 120;
const WALL_MAX = 2400;
let wallShown = new Set();
let wallLoading = false;
let wallExhausted = false;
let wallGeneration = 0;
const pendingSamples = new Map();

function requestSample(count) {
  return new Promise((resolve) => {
    const reqId = nextReqId++;
    pendingSamples.set(reqId, resolve);
    worker.postMessage({
      type: "sample",
      reqId,
      count,
      exclude: [...wallShown],
      filters: { source: currentSource, objectType: currentObjType },
      dataBase: DATA_BASE,
    });
  });
}

async function loadMoreWall() {
  if (wallLoading || wallExhausted || currentMode !== "archive" || wallShown.size >= WALL_MAX || !mosaicTiles.length) return;
  wallLoading = true;
  const gen = wallGeneration;
  mosaicMore.classList.add("busy");
  try {
    const items = await requestSample(Math.min(WALL_BATCH, WALL_MAX - wallShown.size));
    if (gen !== wallGeneration) return;
    const frag = document.createDocumentFragment();
    for (const it of items) {
      wallShown.add(it.idx);
      frag.appendChild(makeMosaicTile({ idx: it.idx, src: it.src, label: it.label, url: "" }));
    }
    mosaicGrid.appendChild(frag);
    updateWallSummary();
    if (!items.length) wallExhausted = true;
  } finally {
    wallLoading = false;
    mosaicMore.classList.remove("busy");
    const done = wallExhausted || wallShown.size >= WALL_MAX;
    mosaicMore.classList.toggle("done", done);
    // keep filling if the sentinel is still on screen
    if (gen === wallGeneration && !done) {
      const r = mosaicMore.getBoundingClientRect();
      if (r.top < window.innerHeight + 600) setTimeout(loadMoreWall, 50);
    }
  }
}

function updateWallSummary() {
  const sourceNames = {
    all: `${totalRecords.toLocaleString()} indexed wartime photographs`,
    gs: "German auction catalogues (1933–1945)",
    dhm: "Linz & Göring archives",
    err: "ERR & wartime loss lists",
  };
  const typeSuffix = currentObjType === "all" ? "" : ` · ${currentObjType}`;
  mosaicSummary.textContent = `Showing ${mosaicGrid.querySelectorAll(".mosaic-tile").length.toLocaleString()} random objects from ${sourceNames[currentSource] || sourceNames.all}${typeSuffix}.`;
}

function renderMosaicWall(shuffle = true) {
  const pool = filterMosaicPool().slice();
  if (!pool.length) {
    mosaicGrid.innerHTML = `<p style="grid-column:1/-1;color:var(--muted)">No wall samples match this filter combination.</p>`;
    return;
  }

  if (shuffle) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }

  const shown = pool.slice(0, Math.min(MOSAIC_DISPLAY_COUNT, pool.length));
  const frag = document.createDocumentFragment();
  for (const tile of shown) frag.appendChild(makeMosaicTile(tile));

  wallGeneration++;
  wallLoading = false;
  wallExhausted = false;
  wallShown = new Set(shown.map((t) => t.idx));
  mosaicMore.classList.remove("done");
  mosaicGrid.innerHTML = "";
  mosaicGrid.appendChild(frag);
  mosaicCaption.textContent = "Click any object to read its visual analysis or find similar works";
  updateWallSummary();
}

function fetchItemDetail(idx) {
  return new Promise((resolve, reject) => {
    const reqId = nextReqId++;
    pendingItemRequests.set(reqId, { resolve, reject });
    worker.postMessage({ type: "get-item", reqId, idx, dataBase: DATA_BASE });
  });
}

/* ---------------- Record panel ---------------- */

const STATUS_SHORT = {
  missing: "Lost or missing",
  not_restituted: "No restitution recorded",
  repatriated: "Returned to France only",
  restituted: "Restituted",
  federal: "German federal holdings",
  federal_sold: "Sold by German government",
  state: "Bavarian state holdings",
};

let activeRecord = null;

function recordLink(idx) {
  const u = new URL(window.location.href);
  u.hash = `record=${idx}`;
  return u.toString();
}

async function copyText(text, container) {
  const note = container.querySelector(".rec-copied");
  try {
    await navigator.clipboard.writeText(text);
    if (note) note.textContent = "Copied";
  } catch {
    if (note) note.textContent = text;
  }
  if (note) setTimeout(() => (note.textContent = ""), 2500);
}

function wireRecordActions(container) {
  container.querySelectorAll(".tag-chip[data-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      compareDialog.close();
      runKeywordQuery(btn.dataset.tag);
    });
  });
  container.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!activeRecord) return;
      if (btn.dataset.action === "copy-citation") {
        copyText(recordCitation(activeRecord, recordLink(activeRecord.idx)), container);
      } else if (btn.dataset.action === "copy-link") {
        copyText(recordLink(activeRecord.idx), container);
      }
    });
  });
}

/** Load the full record for idx and render it into container; sets the dialog heading. */
async function fillRecord(idx, container, score = null) {
  container.innerHTML = `<p class="rec-note">Loading the archival record…</p>`;
  try {
    const rec = await loadRecord(DATA_BASE, idx);
    activeRecord = rec;
    compareEyebrow.textContent = recordEyebrow(rec, score).toUpperCase();
    compareTitle.textContent = recordTitle(rec);
    container.innerHTML = renderRecord(rec);
    wireRecordActions(container);
    if (history.replaceState) history.replaceState(null, "", `#record=${idx}`);
    return rec;
  } catch {
    container.innerHTML = `<p class="rec-note">Could not load the full record.</p>`;
    return null;
  }
}

async function openArchiveTileModal(tile) {
  activeInspectItem = null;
  if (compareDialog.open) compareDialog.close();
  activeInspectThumbUrl = tile.url;

  compareEyebrow.textContent = "ARCHIVE RECORD";
  compareTitle.textContent = tile.label;
  compareControls.classList.add("hidden");
  compareSideView.classList.add("hidden");
  compareOverlayView.classList.add("hidden");
  compareMeta.classList.add("hidden");
  inspectSplitView.classList.remove("hidden");

  if (tile.url) inspectImg.src = tile.url;
  else inspectImg.removeAttribute("src");
  findSimilarBtn.classList.add("hidden");
  cmpExtLink.classList.add("hidden");
  cmpCatLink.classList.add("hidden");
  compareDialog.showModal();

  const [item, hiUrl] = await Promise.all([
    fetchItemDetail(tile.idx).catch(() => null),
    thumbs.init().then(() => thumbs.getUrl(tile.idx)).catch(() => null),
    fillRecord(tile.idx, inspectRail),
  ]);
  if (hiUrl) {
    activeInspectThumbUrl = hiUrl;
    inspectImg.src = hiUrl;
  }
  if (item) {
    activeInspectItem = item;
    findSimilarBtn.classList.toggle("hidden", Boolean(item.noImage));
    setModalLinks(item);
  }
}

async function openRecordByIdx(idx) {
  if (!Number.isInteger(idx) || idx < 0) return;
  await openArchiveTileModal({ idx, url: "", label: "Archive record" });
}

function openInspectRecordModal(item, thumbUrl) {
  activeInspectItem = item;
  activeInspectThumbUrl = thumbUrl;
  compareEyebrow.textContent = "ARCHIVE RECORD";
  compareTitle.textContent = item.title;

  compareControls.classList.add("hidden");
  compareSideView.classList.add("hidden");
  compareOverlayView.classList.add("hidden");
  compareMeta.classList.add("hidden");
  inspectSplitView.classList.remove("hidden");

  inspectImg.src = thumbUrl || "";
  findSimilarBtn.classList.toggle("hidden", Boolean(item.noImage));
  setModalLinks(item);
  compareDialog.showModal();
  fillRecord(item.idx, inspectRail);
}

function openCompareModal(item, thumbUrl) {
  activeInspectItem = item;
  activeInspectThumbUrl = thumbUrl;
  compareEyebrow.textContent = `${formatPercent(item.score)} VISUAL MATCH`;
  compareTitle.textContent = item.title;

  inspectSplitView.classList.add("hidden");
  compareControls.classList.remove("hidden");
  compareMeta.classList.remove("hidden");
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

  findSimilarBtn.classList.remove("hidden");
  setModalLinks(item);
  compareDialog.showModal();
  fillRecord(item.idx, compareMeta, item.score);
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

/* ---------------- Keyword Search ---------------- */

function runKeywordQuery(rawQuery) {
  const q = String(rawQuery || "").trim();
  currentKeyword = q;
  resultLimit = 48;
  keywordInput.value = q;
  exampleChips.forEach((b) => b.classList.remove("active"));

  const browsing = !q && statusFilterEl.value !== "any";
  if (!q && !browsing) {
    showArchiveWall();
    return;
  }

  queryThumb.classList.add("hidden");
  queryKicker.textContent = browsing ? "BROWSING BY STATUS" : "KEYWORD SEARCH";
  queryNameEl.textContent = browsing ? statusFilterEl.options[statusFilterEl.selectedIndex].text : `“${q}”`;
  showResultsView("keyword");
  showStatus(browsing ? "Listing matching records…" : `Searching 36,877 wartime records for “${q}”…`, 40);

  worker.postMessage({
    type: "keyword-search",
    query: q,
    dataBase: DATA_BASE,
    filters: getFilters(),
  });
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
  currentKeyword = "";
  keywordInput.value = "";

  const bitmap = await createImageBitmap(blob);
  if (currentImageBitmap) currentImageBitmap.close();
  currentImageBitmap = bitmap;

  queryThumb.src = currentQueryUrl;
  queryThumb.classList.remove("hidden");
  queryKicker.textContent = "YOUR PHOTOGRAPH";
  queryNameEl.textContent = label;

  showResultsView("visual");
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
  currentKeyword = "";
  keywordInput.value = "";
  if (currentImageBitmap) {
    currentImageBitmap.close();
    currentImageBitmap = null;
  }

  queryThumb.src = thumbUrl;
  queryThumb.classList.remove("hidden");
  queryKicker.textContent = "VISUALLY SIMILAR TO";
  queryNameEl.textContent = item.title;

  compareDialog.close();
  showResultsView("visual");
  showStatus("Finding visually similar wartime photographs…", 50);

  worker.postMessage({
    type: "search-by-idx",
    idx: item.idx,
    dataBase: DATA_BASE,
    filters: getFilters(),
  });
}

/* ---------------- Results Rendering ---------------- */

function formatPercent(score) {
  const pct = Math.max(0, Math.min(100, Math.round(score * 100)));
  return `${pct}%`;
}

async function renderResults(msg) {
  const token = ++currentRenderToken;
  const { mode, results, totalMatches, scanned } = msg;
  hideStatus();
  showResultsView(mode);

  if (mode === "keyword") {
    resultsEyebrow.textContent = `${totalMatches.toLocaleString()} MATCHING RECORDS`;
    resultsHeading.textContent = results.length
      ? `Showing top ${results.length} of ${totalMatches.toLocaleString()}`
      : "No matching records";
    resultsHint.textContent = "Open a record to read its provenance, sale or seizure details, and sources.";
  } else {
    resultsEyebrow.textContent = `SEARCHED ${scanned.toLocaleString()} PHOTOGRAPHS`;
    resultsHeading.textContent = results.length ? "Closest matches" : "No matches for these filters";
    resultsHint.textContent = "Open a match to compare the photographs and read the archival record.";
  }

  resultsGrid.innerHTML = "";
  if (!results.length) {
    resultsGrid.innerHTML = `<p style="grid-column:1/-1;color:var(--muted)">Try switching filters to All archives or All object types, or broadening your search terms.</p>`;
    return;
  }

  const cardRefs = [];
  const frag = document.createDocumentFragment();

  results.forEach((item) => {
    const card = document.createElement("article");
    card.className = "result-card";

    const frame = document.createElement("div");
    frame.className = "card-frame";
    frame.title = mode === "visual" ? "Compare side by side" : "Inspect visual analysis";

    const img = document.createElement("img");
    img.alt = item.title;
    img.loading = "lazy";
    if (item.noImage) {
      frame.classList.add("no-image");
      frame.innerHTML = `<span>No photograph of the object in the source database</span>`;
    } else {
      frame.appendChild(img);
    }

    if (mode === "visual" && item.score !== null) {
      const stamp = document.createElement("span");
      stamp.className = `match-stamp${item.score >= 0.85 ? " strong" : ""}`;
      stamp.textContent = formatPercent(item.score);
      frame.appendChild(stamp);
    }

    const statusText = STATUS_SHORT[item.statusCode] || "";
    const flagText = item.flags && item.flags.includes("prior_unrecorded") ? "Prior owner unrecorded" : "";

    const text = document.createElement("div");
    text.className = "card-text";
    text.innerHTML = `
      <div class="card-archive">${escapeHtml(item.sourceLabel)}</div>
      <h3 class="card-title">${escapeHtml(item.title)}</h3>
      ${item.subtitle ? `<p class="card-caption">${escapeHtml(item.subtitle)}</p>` : ""}
      ${
        statusText || flagText
          ? `<p class="card-status">${statusText ? `<span class="st-dot st-${escapeHtml(item.statusCode)}"></span>${escapeHtml(statusText)}` : ""}${
              statusText && flagText ? " · " : ""
            }${escapeHtml(flagText)}</p>`
          : ""
      }
      <div class="card-links">
        <button type="button" class="compare-btn">${mode === "visual" ? "Compare" : "Open record"}</button>
        ${
          item.url
            ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener">Source ↗</a>`
            : ""
        }
      </div>
    `;

    card.appendChild(frame);
    card.appendChild(text);
    frag.appendChild(card);

    const openHandler = () => {
      if (mode === "visual") {
        openCompareModal(item, img.src);
      } else {
        openInspectRecordModal(item, img.src);
      }
    };
    frame.addEventListener("click", openHandler);
    text.querySelector(".compare-btn").addEventListener("click", openHandler);

    if (!item.noImage) cardRefs.push({ item, img });
  });

  resultsGrid.appendChild(frag);

  if (mode === "keyword" && totalMatches > results.length) {
    const more = document.createElement("div");
    more.className = "results-more";
    more.innerHTML = `<button type="button" class="btn-subtle">Show more (${(totalMatches - results.length).toLocaleString()} left)</button>`;
    more.querySelector("button").addEventListener("click", () => {
      resultLimit += 96;
      worker.postMessage({ type: "filter", mode: "keyword", query: currentKeyword, dataBase: DATA_BASE, filters: getFilters() });
    });
    resultsGrid.appendChild(more);
  }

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
  if (msg.type === "meta-ready") {
    totalRecords = msg.manifest.count;
    thumbs.init(msg.manifest.thumb_idx_file).catch(() => {});
  } else if (msg.type === "index-progress") {
    if (currentMode === "visual") {
      showStatus(`Loading visual index (${msg.loadedMb} / ${msg.totalMb} MB)…`, msg.pct);
    }
  } else if (msg.type === "index-ready") {
    totalRecords = msg.manifest.count;
    thumbs.init(msg.manifest.thumb_idx_file).catch(() => {});
  } else if (msg.type === "status") {
    showStatus(msg.text, msg.pct ?? null);
  } else if (msg.type === "model-ready") {
    showStatus("Analyzing photograph…", 80);
  } else if (msg.type === "sample") {
    const done = pendingSamples.get(msg.reqId);
    if (done) {
      pendingSamples.delete(msg.reqId);
      done(msg.items || []);
    }
  } else if (msg.type === "item-detail") {
    const req = pendingItemRequests.get(msg.reqId);
    if (req) {
      pendingItemRequests.delete(msg.reqId);
      req.resolve(msg.item);
    }
  } else if (msg.type === "results") {
    renderResults(msg);
  } else if (msg.type === "error") {
    showStatus(`Something went wrong: ${msg.message}`, null);
  }
};

/* ---------------- Event Listeners ---------------- */

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(keywordDebounce);
  runKeywordQuery(keywordInput.value);
});

keywordInput.addEventListener("input", () => {
  clearTimeout(keywordDebounce);
  const val = keywordInput.value.trim();
  if (!val) {
    if (currentMode === "keyword") showArchiveWall();
    return;
  }
  keywordDebounce = setTimeout(() => {
    runKeywordQuery(val);
  }, 240);
});

choosePhotoBtn.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files[0]) {
    handleFile(fileInput.files[0]);
  }
});

// Drag & drop directly onto capsule OR anywhere on the window
searchForm.addEventListener("dragover", (e) => {
  e.preventDefault();
  searchForm.classList.add("dragover");
});
searchForm.addEventListener("dragleave", () => searchForm.classList.remove("dragover"));
searchForm.addEventListener("drop", (e) => {
  e.preventDefault();
  searchForm.classList.remove("dragover");
  if (e.dataTransfer?.files?.[0]) {
    handleFile(e.dataTransfer.files[0]);
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.target !== searchForm && !searchForm.contains(e.target) && e.dataTransfer?.files?.[0]) {
    handleFile(e.dataTransfer.files[0]);
  }
});

sourceButtons.forEach((btn) => btn.addEventListener("click", () => setActiveSource(btn.dataset.source)));
objTypeButtons.forEach((btn) => btn.addEventListener("click", () => setActiveObjType(btn.dataset.objtype)));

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

backToArchiveBtn.addEventListener("click", () => showArchiveWall());

brandHome.addEventListener("click", (e) => {
  e.preventDefault();
  exampleChips.forEach((b) => b.classList.remove("active"));
  keywordInput.value = "";
  currentKeyword = "";
  showArchiveWall();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

navArchive.addEventListener("click", () => {
  showArchiveWall();
  mosaicSection.scrollIntoView({ behavior: "smooth", block: "start" });
});

navSearch.addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: "smooth" });
  keywordInput.focus();
});

navAbout.addEventListener("click", () => aboutDialog.showModal());
aboutClose.addEventListener("click", () => aboutDialog.close());
aboutDialog.addEventListener("click", (e) => {
  if (e.target === aboutDialog) aboutDialog.close();
});

extraTrimCheckbox.addEventListener("change", () => {
  if (currentImageBitmap) submitCurrentPhotoQuery();
});

aspectFilterEl.addEventListener("change", triggerRefilter);
handexOnlyEl.addEventListener("change", triggerRefilter);
yearMinEl.addEventListener("change", triggerRefilter);
yearMaxEl.addEventListener("change", triggerRefilter);
statusFilterEl.addEventListener("change", () => {
  // With no query or photo, a status choice lists every matching record.
  if (currentMode === "archive" && statusFilterEl.value !== "any") {
    runKeywordQuery("");
  } else {
    triggerRefilter();
  }
});

// Compare / Inspect modal controls
dialogClose.addEventListener("click", () => compareDialog.close());
compareDialog.addEventListener("close", () => {
  if (compareDialog.open) return; // reopened for another record before this event fired
  activeRecord = null;
  if (location.hash.startsWith("#record=") && history.replaceState) {
    history.replaceState(null, "", location.pathname + location.search);
  }
});
function openFromHash() {
  const m = location.hash.match(/^#record=(\d+)$/);
  if (!m) return;
  const idx = Number(m[1]);
  if (compareDialog.open && activeRecord && activeRecord.idx === idx) return;
  openRecordByIdx(idx);
}
window.addEventListener("hashchange", openFromHash);
openFromHash();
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

// Boot
updateFilterVisibility();
navArchive.classList.add("active");
loadMosaicWall();
new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) loadMoreWall();
}, { rootMargin: "600px 0px" }).observe(mosaicMore);
worker.postMessage({ type: "init", dataBase: DATA_BASE });
