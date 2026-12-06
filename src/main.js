import { inject } from "@vercel/analytics";
import { ThumbnailStore } from "./thumbs.js";
import { loadRecord, renderRecord, recordTitle, recordEyebrow, recordCitation, recordPagePath } from "./records.js";
import { DATA_BASE, dataUrl } from "./data.js";
import { mountJourneyMap } from "./journey-map.js";
import { loadMatches, renderMatchSection, fillMatchThumbs } from "./matches.js";
import { loadNameLinks, insertNameLinks } from "./names.js";
import { loadPostwar, insertPostwar } from "./postwar.js";

// Initialize Vercel Web Analytics
inject();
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
const dialogPrev = document.getElementById("dialog-prev");
const dialogNext = document.getElementById("dialog-next");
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
const pageLink = document.getElementById("cmp-page-link");

// About Modal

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
let totalRecords = 36740;

let mosaicTypes = [];
let mosaicTiles = [];
let nextReqId = 1;
let activeInspectItem = null;
let activeInspectThumbUrl = "";
let keywordDebounce = null;
let resultLimit = 48;

// The saved or system theme is applied by the inline script in <head>, before first paint.
themeToggle.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
function scrollBehavior() {
  return reducedMotion.matches ? "auto" : "smooth";
}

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
  if (!["all", "gs", "dhm", "err", "wiki"].includes(source)) source = "all";
  currentSource = source;
  sourceButtons.forEach((b) => {
    const on = b.dataset.source === source;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  triggerRefilter();
  syncUrl();
}

function setActiveObjType(objType) {
  if (![...objTypeButtons].some((b) => b.dataset.objtype === objType)) objType = "all";
  currentObjType = objType;
  objTypeButtons.forEach((b) => {
    const on = b.dataset.objtype === objType;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  triggerRefilter();
  syncUrl();
}

/* ---------------- URL state ----------------
   The search, filters and "similar to" record live in the query string (?q=&src=&type=&status=
   &similar=), so a search can be shared and reloaded. A photograph from the visitor's own device
   is never put in the URL. */

let restoringUrl = false;

function syncUrl() {
  if (restoringUrl || !history.replaceState) return;
  const p = new URLSearchParams();
  if (currentMode === "keyword" && currentKeyword) p.set("q", currentKeyword);
  if (currentMode === "visual" && currentQueryIdx >= 0) p.set("similar", String(currentQueryIdx));
  if (currentSource !== "all") p.set("src", currentSource);
  if (currentObjType !== "all") p.set("type", currentObjType);
  if (statusFilterEl.value !== "any") p.set("status", statusFilterEl.value);
  const qs = p.toString();
  const next = `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`;
  if (next !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(null, "", next);
}

async function restoreFromUrl() {
  const p = new URLSearchParams(location.search);
  restoringUrl = true;
  try {
    if (p.has("src")) setActiveSource(p.get("src"));
    if (p.has("type")) setActiveObjType(p.get("type"));
    const status = p.get("status");
    if (status && [...statusFilterEl.options].some((o) => o.value === status)) statusFilterEl.value = status;
  } finally {
    restoringUrl = false;
  }
  if (p.get("focus") === "search") keywordInput.focus();
  const similar = Number(p.get("similar"));
  if (p.has("similar") && Number.isInteger(similar) && similar >= 0) {
    try {
      const [rec, url] = await Promise.all([
        loadRecord(DATA_BASE, similar),
        thumbs.init().then(() => thumbs.getUrl(similar)).catch(() => ""),
      ]);
      if (rec) searchFromArchiveItem(itemFromRecord(rec), url || "");
    } catch {
      showStatus("Could not load that record for a visual search.", null);
    }
  } else if (p.get("q") || (status && status !== "any")) {
    runKeywordQuery(p.get("q") || "");
  } else {
    syncUrl();
  }
}

function showResultSkeleton(n = 12) {
  resultsGrid.innerHTML = Array.from(
    { length: n },
    () => `<article class="result-card skeleton" aria-hidden="true"><div class="card-frame"></div><div class="card-text"><span></span><span></span><span></span></div></article>`
  ).join("");
}

function showArchiveWall() {
  currentMode = "archive";
  currentKeyword = "";
  currentQueryIdx = -1;
  resultsSection.classList.add("hidden");
  mosaicSection.classList.remove("hidden");
  navArchive.classList.add("active");
  navSearch.classList.remove("active");
  if (mosaicTiles.length) renderMosaicWall(false);
  syncUrl();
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
      fetch(dataUrl("mosaic.json")),
      fetch(dataUrl("mosaic.bin")),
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

    if (currentMode === "archive") renderMosaicWall(true);
  } catch {
    // Progressive enhancement
  }
}

function filterMosaicPool() {
  return mosaicTiles.filter((t) => {
    if (currentSource === "gs" && t.src !== 0) return false;
    if (currentSource === "dhm" && t.src !== 1 && t.src !== 2) return false;
    if (currentSource === "err" && t.src !== 3) return false;
    if (currentSource === "wiki" && t.src !== 4) return false;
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
  btn.setAttribute("aria-label", tile.label);

  const img = document.createElement("img");
  img.alt = tile.label;
  img.decoding = "async";
  img.addEventListener("load", () => img.classList.add("loaded"), { once: true });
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
  btn.dataset.opener = "";
  btn.addEventListener("click", () => {
    currentOpener = btn;
    openArchiveTileModal(tile);
  });
  return btn;
}

/* The wall grows once: the first time the visitor scrolls to its end, one more screen of random
   photographs from the whole collection is added (thumbnails fetched by byte range). After that
   the footer points to the full wall. */
const WALL_BATCH = MOSAIC_DISPLAY_COUNT;
let wallShown = new Set();
let wallLoading = false;
let wallExhausted = false;
let wallRetry = false; // a refreshed wall asked for more while an older request was still out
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
  if (wallLoading) {
    wallRetry = true;
    return;
  }
  if (wallExhausted || currentMode !== "archive" || !mosaicTiles.length) return;
  wallLoading = true;
  const gen = wallGeneration;
  mosaicMore.classList.add("busy");
  try {
    // First take photographs already decoded from mosaic.bin; ask the worker only for the rest.
    const pool = shuffled(filterMosaicPool().filter((t) => !wallShown.has(t.idx))).slice(0, WALL_BATCH);
    pool.forEach((t) => wallShown.add(t.idx));
    let extra = [];
    if (pool.length < WALL_BATCH) {
      extra = (await requestSample(WALL_BATCH - pool.length)).map((it) => ({ idx: it.idx, src: it.src, label: it.label, url: "" }));
      if (gen !== wallGeneration) return;
    }
    const frag = document.createDocumentFragment();
    for (const t of [...pool, ...extra]) {
      wallShown.add(t.idx);
      frag.appendChild(makeMosaicTile(t));
    }
    mosaicGrid.appendChild(frag);
    updateWallSummary();
    wallExhausted = true;
  } finally {
    wallLoading = false;
    mosaicMore.classList.remove("busy");
    if (wallRetry) {
      wallRetry = false;
      if (gen !== wallGeneration) loadMoreWall();
    }
  }
}

function updateWallSummary() {
  const sourceNames = {
    all: `${totalRecords.toLocaleString()} indexed wartime photographs`,
    gs: "German auction catalogues (1933–1945)",
    dhm: "Linz & Göring archives",
    err: "the ERR's Jeu de Paume seizure records",
    wiki: "Wikimedia Commons: paintings lost in the war",
  };
  const typeSuffix = currentObjType === "all" ? "" : ` · ${currentObjType}`;
  mosaicSummary.textContent = `Showing ${mosaicGrid.querySelectorAll(".mosaic-tile").length.toLocaleString()} random objects from ${sourceNames[currentSource] || sourceNames.all}${typeSuffix}.`;
}

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function renderMosaicWall(shuffle = true) {
  let pool = filterMosaicPool();
  if (!pool.length) {
    // Nothing from the bundled sample: ask the worker for the whole wall.
    wallGeneration++;
    wallExhausted = false;
    wallShown = new Set();
    mosaicGrid.innerHTML = "";
    loadMoreWall();
    return;
  }
  if (shuffle) pool = shuffled(pool);

  const shown = pool.slice(0, Math.min(MOSAIC_DISPLAY_COUNT, pool.length));
  const frag = document.createDocumentFragment();
  for (const tile of shown) frag.appendChild(makeMosaicTile(tile));

  wallGeneration++;
  wallExhausted = false;
  wallShown = new Set(shown.map((t) => t.idx));
  mosaicGrid.innerHTML = "";
  mosaicGrid.appendChild(frag);
  mosaicCaption.textContent = "Click any object to read its visual analysis or find similar works";
  updateWallSummary();
  // A short wall leaves the "more" marker already on screen, so the observer would not fire again.
  if (shown.length < MOSAIC_DISPLAY_COUNT) loadMoreWall();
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
// The grid tile or result card the open record came from, so the arrows can step through the grid in order
let currentOpener = null;

function recordLink(idx) {
  return new URL(recordPagePath(idx), window.location.origin).toString();
}

/** What the dialog and "find similar" need, taken from the full record. */
function itemFromRecord(rec) {
  return {
    idx: rec.idx,
    title: recordTitle(rec),
    url: rec.url || "",
    catUrl: rec.cat_url || "",
    noImage: Boolean(rec.ai && rec.ai.kind === "no_artwork_placeholder"),
  };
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

/** Append "Possibly the same object" to a record in the dialog; its links open the other record here. */
function addMatches(idx, container) {
  loadMatches(DATA_BASE).then((m) => {
    if (activeRecord?.idx !== idx || !container.isConnected) return;
    const html = renderMatchSection(idx, m);
    if (!html) return;
    container.querySelector(".rec-matches")?.remove();
    const anchor = container.querySelector(".rec-actions");
    if (anchor) anchor.insertAdjacentHTML("beforebegin", html);
    else container.insertAdjacentHTML("beforeend", html);
    const sec = container.querySelector(".rec-matches");
    fillMatchThumbs(sec, thumbs);
    sec.querySelectorAll("[data-match-idx]").forEach((a) =>
      a.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        openRecordByIdx(+a.dataset.matchIdx);
      })
    );
  });
}

/** Add "Today" (NK and MNR numbers) to a record in the dialog. */
function addPostwar(idx, container) {
  loadPostwar(DATA_BASE).then((d) => {
    if (activeRecord?.idx !== idx) return;
    insertPostwar(container, idx, d);
  });
}

/** Add "Names in this record" to a record in the dialog. */
function addNameLinks(idx, container) {
  loadNameLinks(DATA_BASE).then((d) => {
    if (activeRecord?.idx !== idx) return;
    insertNameLinks(container, idx, d);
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
    addMatches(rec.idx, container);
    addNameLinks(rec.idx, container);
    addPostwar(rec.idx, container);
    const media = container === inspectRail ? inspectSplitView.querySelector(".inspect-media") : null;
    if (media) mountJourneyMap(rec, media, container, DATA_BASE);
    pageLink.href = recordPagePath(idx);
    pageLink.classList.remove("hidden");
    if (history.replaceState) history.replaceState(null, "", `#record=${idx}`);
    updateRecordNav();
    return rec;
  } catch {
    container.innerHTML = `<p class="rec-note">Could not load the full record.</p>`;
    return null;
  }
}

async function openArchiveTileModal(tile) {
  activeInspectItem = null;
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
  pageLink.classList.add("hidden");
  showDialog();

  const [hiUrl, rec] = await Promise.all([
    thumbs.init().then(() => thumbs.getUrl(tile.idx)).catch(() => null),
    fillRecord(tile.idx, inspectRail),
  ]);
  const item = rec ? itemFromRecord(rec) : null;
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

function showDialog() {
  if (!compareDialog.open) compareDialog.showModal();
  updateRecordNav();
}

/** The openers (grid tiles or result cards) currently on screen, in page order. */
function visibleOpeners() {
  return [...document.querySelectorAll("[data-opener]")].filter((el) => el.offsetParent !== null);
}

function updateRecordNav() {
  if (currentOpener && currentOpener.isConnected) {
    const list = visibleOpeners();
    const i = list.indexOf(currentOpener);
    dialogPrev.disabled = i <= 0;
    dialogNext.disabled = i < 0 || i >= list.length - 1;
  } else {
    const cur = activeRecord?.idx ?? activeInspectItem?.idx;
    dialogPrev.disabled = !Number.isInteger(cur) || cur <= 0;
    dialogNext.disabled = !Number.isInteger(cur);
  }
}

/** Step to the previous (-1) or next (+1) record: through the grid when opened from it, else by record number. */
function stepRecord(dir) {
  if (!compareDialog.open) return;
  if (currentOpener && currentOpener.isConnected) {
    const list = visibleOpeners();
    const next = list[list.indexOf(currentOpener) + dir];
    if (next) {
      next.scrollIntoView({ block: "nearest" });
      next.click();
    }
    return;
  }
  const cur = activeRecord?.idx ?? activeInspectItem?.idx;
  if (Number.isInteger(cur) && cur + dir >= 0) openRecordByIdx(cur + dir);
}

async function openRecordByIdx(idx) {
  if (!Number.isInteger(idx) || idx < 0) return;
  currentOpener = null;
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
  showDialog();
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
  showDialog();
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
  showResultSkeleton();
  showStatus(browsing ? "Listing matching records…" : `Searching 36,740 wartime records for “${q}”…`, 40);
  syncUrl();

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

  showStatus("Searching 36,740 wartime photographs…", 20);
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
  showResultSkeleton();
  syncUrl();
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
  showResultSkeleton();
  syncUrl();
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
    img.addEventListener("load", () => img.classList.add("loaded"), { once: true });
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

    frame.dataset.opener = "";
    const openHandler = () => {
      currentOpener = frame;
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
    totalRecords = msg.shown ?? msg.count;
    thumbs.init().catch(() => {});
  } else if (msg.type === "index-progress") {
    if (currentMode === "visual") {
      showStatus(`Loading visual index (${msg.loadedMb} / ${msg.totalMb} MB)…`, msg.pct);
    }
  } else if (msg.type === "index-ready") {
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
  } else if (msg.type === "results") {
    renderResults(msg);
  } else if (msg.type === "error") {
    resultsGrid.querySelectorAll(".result-card.skeleton").forEach((el) => el.remove());
    showStatus(`Something went wrong: ${msg.message}`, null);
  }
};

/* ---------------- Event Listeners ---------------- */

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(keywordDebounce);
  runKeywordQuery(keywordInput.value);
});

// Start loading the keyword-search data as soon as the visitor heads for the search box.
let searchWarmed = false;
function warmSearch() {
  if (searchWarmed) return;
  searchWarmed = true;
  worker.postMessage({ type: "warm-search", dataBase: DATA_BASE });
}
keywordInput.addEventListener("focus", warmSearch);
searchForm.addEventListener("pointerenter", warmSearch);

// "/" jumps to the search box, as on historyproblems.com.
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (compareDialog.open) return;
  e.preventDefault();
  keywordInput.focus();
  keywordInput.select();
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
    mosaicSection.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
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
  window.scrollTo({ top: 0, behavior: scrollBehavior() });
});

navArchive.addEventListener("click", () => {
  showArchiveWall();
  mosaicSection.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
});

navSearch.addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: scrollBehavior() });
  keywordInput.focus();
});

extraTrimCheckbox.addEventListener("change", () => {
  if (currentImageBitmap) submitCurrentPhotoQuery();
});

aspectFilterEl.addEventListener("change", triggerRefilter);
handexOnlyEl.addEventListener("change", triggerRefilter);
yearMinEl.addEventListener("change", triggerRefilter);
yearMaxEl.addEventListener("change", triggerRefilter);
statusFilterEl.addEventListener("change", () => {
  syncUrl();
  // With no query or photo, a status choice lists every matching record.
  if (currentMode === "archive" && statusFilterEl.value !== "any") {
    runKeywordQuery("");
  } else {
    triggerRefilter();
  }
});

// Compare / Inspect modal controls
dialogClose.addEventListener("click", () => compareDialog.close());
dialogPrev.addEventListener("click", () => stepRecord(-1));
dialogNext.addEventListener("click", () => stepRecord(1));
document.addEventListener("keydown", (e) => {
  if (!compareDialog.open || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault();
  stepRecord(e.key === "ArrowLeft" ? -1 : 1);
});
compareDialog.addEventListener("close", () => {
  if (compareDialog.open) return; // reopened for another record before this event fired
  activeRecord = null;
  currentOpener = null;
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
restoreFromUrl();
