/* The Museums page (/museums): records in the index matched by image to paintings in museum and state
   collections today (built by scripts/build_museum_matches.py into museum_matches.json). */

import { inject } from "@vercel/analytics";
import { DATA_BASE, dataUrl, pruneDataCaches } from "./data.js";

// Initialize Vercel Web Analytics
inject();
import { ThumbnailStore } from "./thumbs.js";
import { SOURCE_NAMES, esc } from "./matches.js";

const PAGE = 24;
const $ = (id) => document.getElementById(id);
const thumbs = new ThumbnailStore(DATA_BASE);

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

const state = { named: "all", museum: "", source: "", q: "", shown: PAGE };
const params = new URLSearchParams(location.search);
if (["0", "1"].includes(params.get("named"))) state.named = params.get("named");
for (const k of ["museum", "source", "q"]) if (params.get(k)) state[k] = params.get(k);

let objects = [];
let filtered = [];

async function init() {
  pruneDataCaches();
  const d = await fetch(dataUrl("museum_matches.json"))
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!d) {
    $("mu-count").textContent = "The list could not be loaded.";
    return;
  }
  objects = d.objects.map((o) => ({
    ...o,
    recs: o.records.map(([idx, src, title, sub, points, named]) => ({ idx, src, title, sub, points, named })),
    text: [o.museum, o.inv, o.title, o.artist, ...o.records.map((r) => `${r[2]} ${r[3]}`)].join(" ").toLowerCase(),
  }));

  const count = (key) => {
    const m = new Map();
    for (const o of objects) for (const v of new Set(key(o))) m.set(v, (m.get(v) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  for (const [name, n] of count((o) => [o.museum])) $("mu-museum").add(new Option(`${name} (${n})`, name));
  for (const [s, n] of count((o) => o.recs.map((r) => r.src))) $("mu-source").add(new Option(`${SOURCE_NAMES[s]} (${n})`, String(s)));

  $("mu-museum").value = state.museum;
  $("mu-source").value = state.source;
  $("mu-q").value = state.q;
  setButtons();
  $("mu-museum").addEventListener("change", (e) => update({ museum: e.target.value }));
  $("mu-source").addEventListener("change", (e) => update({ source: e.target.value }));
  let t = 0;
  $("mu-q").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => update({ q: e.target.value.trim() }), 150);
  });
  document.querySelectorAll(".matches-controls [data-named]").forEach((b) => b.addEventListener("click", () => update({ named: b.dataset.named })));
  $("mu-more").addEventListener("click", () => {
    state.shown += PAGE;
    render(false);
  });
  apply();
  render(true);
}

function setButtons() {
  document.querySelectorAll(".matches-controls [data-named]").forEach((b) => {
    const on = b.dataset.named === state.named;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  });
}

function update(patch) {
  Object.assign(state, patch, { shown: PAGE });
  setButtons();
  const p = new URLSearchParams();
  if (state.named !== "all") p.set("named", state.named);
  for (const k of ["museum", "source", "q"]) if (state[k]) p.set(k, state[k]);
  history.replaceState(null, "", p.toString() ? `?${p}` : location.pathname);
  apply();
  render(true);
}

function apply() {
  const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  filtered = objects.filter(
    (o) =>
      (!state.museum || o.museum === state.museum) &&
      (!state.source || o.recs.some((r) => String(r.src) === state.source)) &&
      (state.named === "all" || o.recs.some((r) => String(r.named) === state.named)) &&
      words.every((w) => o.text.includes(w))
  );
}

function render(reset) {
  const list = $("mu-list");
  const nRecs = new Set(filtered.flatMap((o) => o.recs.map((r) => r.idx))).size;
  const nMuseums = new Set(filtered.map((o) => o.museum)).size;
  $("mu-count").textContent = filtered.length
    ? `${filtered.length} ${filtered.length === 1 ? "painting" : "paintings"} in ${nMuseums} ${nMuseums === 1 ? "collection" : "collections"}, matching ${nRecs} ${nRecs === 1 ? "record" : "records"} in the index.`
    : "No matches with these filters.";
  const start = reset ? 0 : list.children.length;
  if (reset) list.replaceChildren();
  const end = Math.min(state.shown, filtered.length);
  const frag = document.createDocumentFragment();
  for (let k = start; k < end; k++) frag.appendChild(card(filtered[k]));
  list.appendChild(frag);
  $("mu-more").classList.toggle("hidden", end >= filtered.length);
  $("mu-more").textContent = `Show more (${filtered.length - end} left)`;
  observeThumbs(list);
}

function linkText(o) {
  return o.via === "Wikidata" ? "Wikidata entry" : "Museum record";
}

function card(o) {
  const el = document.createElement("article");
  el.className = `match-card museum-card${o.recs.length > 1 ? " multi" : ""}`;
  const records = o.recs
    .map(
      (r) => `<figure class="match-photo">
        <a href="/r/${r.idx}" class="match-img" data-thumb="${r.idx}" aria-label="Open record ${r.idx}"></a>
        <figcaption>
          <span class="match-src">${esc(SOURCE_NAMES[r.src])}</span>
          <a class="match-title" href="/r/${r.idx}">${esc(r.title)}</a>
          ${r.sub ? `<span class="match-sub">${esc(r.sub)}</span>` : ""}
          <span class="match-idx">Record ${r.idx}${r.named ? "" : ` · <span class="museum-new">Not named in the record</span>`}</span>
        </figcaption>
      </figure>`
    )
    .join("");
  const title = o.title || o.recs[0].title;
  // Some museum feeds give a bare year without the artist (often a life date), so show the date only beside an artist.
  const who = o.artist ? [o.artist, o.date].filter(Boolean).join(", ") : "";
  el.innerHTML = `
    <div class="match-photos">
      ${records}
      <figure class="match-photo museum-photo">
        <a href="${esc(o.url)}" class="match-img" target="_blank" rel="noopener" aria-label="${esc(linkText(o))} (opens in a new tab)">
          <img src="${dataUrl(`museum/${o.img}`)}" alt="" loading="lazy" decoding="async" onload="this.classList.add('loaded')" />
        </a>
        <figcaption>
          <span class="match-src">Now: ${esc(o.museum)}</span>
          <a class="match-title" href="${esc(o.url)}" target="_blank" rel="noopener">${esc(title)}</a>
          ${who ? `<span class="match-sub">${esc(who)}</span>` : ""}
          <span class="match-idx">${o.inv ? `Inv. ${esc(o.inv)} · ` : ""}<a href="${esc(o.url)}" target="_blank" rel="noopener">${linkText(o)}</a></span>
        </figcaption>
      </figure>
    </div>`;
  return el;
}

// Record thumbnails load as cards scroll into view.
const io =
  "IntersectionObserver" in window
    ? new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            io.unobserve(e.target);
            loadThumb(e.target);
          }
        },
        { rootMargin: "400px 0px" }
      )
    : null;

function observeThumbs(root) {
  root.querySelectorAll("[data-thumb]:not([data-seen])").forEach((el) => {
    el.dataset.seen = "1";
    if (io) io.observe(el);
    else loadThumb(el);
  });
}

async function loadThumb(el) {
  try {
    await thumbs.init();
    const url = await thumbs.getUrl(+el.dataset.thumb);
    if (!url) return;
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.onload = () => img.classList.add("loaded");
    img.src = url;
    el.appendChild(img);
  } catch {
    el.classList.add("no-photo");
  }
}

init();
