/* The Matches page (/matches): groups of photographs in different sources that look like the same object. */

import { inject } from "@vercel/analytics";
import { DATA_BASE, pruneDataCaches } from "./data.js";

// Initialize Vercel Web Analytics
inject();
import { ThumbnailStore } from "./thumbs.js";
import { loadMatches, groupPairs, SOURCE_NAMES, SOURCE_SHORT, TIER_LABELS, CUE_LABELS, cueChips, pct, esc } from "./matches.js";

const PAGE = 24;
const $ = (id) => document.getElementById(id);
const thumbs = new ThumbnailStore(DATA_BASE);

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

const state = { tier: "all", sources: "", sort: "strength", q: "", shown: PAGE };
let M = null;
let groups = [];
let filtered = [];

// Restore filters from the address.
const params = new URLSearchParams(location.search);
if (["1", "2", "3"].includes(params.get("tier"))) state.tier = params.get("tier");
if (params.get("sources")) state.sources = params.get("sources");
if (["date", "title"].includes(params.get("sort"))) state.sort = params.get("sort");
if (params.get("q")) state.q = params.get("q");

function sourceKey(g) {
  return [...new Set(g.members.map((i) => M.items.get(i).src))].sort().join("-");
}

function sourceKeyLabel(k) {
  return k
    .split("-")
    .map((s) => SOURCE_SHORT[+s])
    .join(" ↔ ");
}

function auctionYear(g) {
  const ys = g.members.map((i) => M.items.get(i).year).filter(Boolean);
  return ys.length ? Math.min(...ys) : 9999;
}

function searchText(g) {
  return g.members
    .map((i) => {
      const it = M.items.get(i);
      return `${it.title} ${it.sub}`;
    })
    .join(" ")
    .toLowerCase();
}

async function init() {
  pruneDataCaches();
  M = await loadMatches(DATA_BASE);
  if (!M) {
    $("m-count").textContent = "The list of matches could not be loaded.";
    return;
  }
  groups = groupPairs(M.pairs).map((g) => {
    // Order photographs by source (auction lots first, then Linz, Göring, ERR, Wikimedia), then by date.
    g.members.sort((a, b) => {
      const x = M.items.get(a);
      const y = M.items.get(b);
      return x.src - y.src || (x.year || 9999) - (y.year || 9999) || a - b;
    });
    g.key = sourceKey(g);
    g.year = auctionYear(g);
    g.text = searchText(g);
    return g;
  });

  const counts = new Map();
  for (const g of groups) counts.set(g.key, (counts.get(g.key) || 0) + 1);
  const sel = $("m-sources");
  [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([k, n]) => sel.add(new Option(`${sourceKeyLabel(k)} (${n})`, k)));
  if (!counts.has(state.sources)) state.sources = "";

  sel.value = state.sources;
  $("m-sort").value = state.sort;
  $("m-q").value = state.q;
  setTierButtons();

  sel.addEventListener("change", () => update({ sources: sel.value }));
  $("m-sort").addEventListener("change", (e) => update({ sort: e.target.value }));
  let t = 0;
  $("m-q").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => update({ q: e.target.value.trim() }), 150);
  });
  document.querySelectorAll(".matches-controls [data-tier]").forEach((b) =>
    b.addEventListener("click", () => update({ tier: b.dataset.tier }))
  );
  $("m-more").addEventListener("click", () => {
    state.shown += PAGE;
    render(false);
  });
  apply();
  render(true);
}

function setTierButtons() {
  document.querySelectorAll(".matches-controls [data-tier]").forEach((b) => {
    const on = b.dataset.tier === state.tier;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  });
}

function update(patch) {
  Object.assign(state, patch, { shown: PAGE });
  setTierButtons();
  const p = new URLSearchParams();
  if (state.tier !== "all") p.set("tier", state.tier);
  if (state.sources) p.set("sources", state.sources);
  if (state.sort !== "strength") p.set("sort", state.sort);
  if (state.q) p.set("q", state.q);
  history.replaceState(null, "", p.toString() ? `?${p}` : location.pathname);
  apply();
  render(true);
}

function apply() {
  const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  filtered = groups.filter(
    (g) =>
      (state.tier === "all" || String(g.tier) === state.tier) &&
      (!state.sources || g.key === state.sources) &&
      words.every((w) => g.text.includes(w))
  );
  const by = {
    strength: (a, b) => b.score - a.score,
    date: (a, b) => a.year - b.year || a.tier - b.tier || b.score - a.score,
    title: (a, b) => M.items.get(a.members[0]).title.localeCompare(M.items.get(b.members[0]).title),
  }[state.sort];
  filtered.sort(by);
}

function render(reset) {
  const list = $("m-list");
  const nPairs = filtered.reduce((n, g) => n + g.pairs.length, 0);
  const count = (t) => filtered.filter((g) => g.tier === t).length;
  $("m-count").textContent = filtered.length
    ? `${filtered.length.toLocaleString()} ${filtered.length === 1 ? "group" : "groups"} of photographs (${nPairs} pairs): ${count(1)} same object, ${count(3)} copy or version, ${count(2)} unclear.`
    : "No matches with these filters.";
  const start = reset ? 0 : list.children.length;
  if (reset) list.replaceChildren();
  const end = Math.min(state.shown, filtered.length);
  const frag = document.createDocumentFragment();
  for (let k = start; k < end; k++) frag.appendChild(card(filtered[k]));
  list.appendChild(frag);
  $("m-more").classList.toggle("hidden", end >= filtered.length);
  $("m-more").textContent = `Show more (${filtered.length - end} left)`;
  observeThumbs(list);
}

function cueText(cues) {
  return CUE_LABELS.filter(([k]) => cues.includes(k))
    .map(([, l]) => l.toLowerCase())
    .join(", ");
}

function card(g) {
  const el = document.createElement("article");
  el.className = `match-card t${g.tier}${g.members.length > 2 ? " multi" : ""}`;
  const best = g.pairs[0];
  const photos = g.members
    .map((i) => {
      const it = M.items.get(i);
      return `<figure class="match-photo">
        <a href="/r/${i}" class="match-img" data-thumb="${i}" aria-label="Open record ${i}"></a>
        <figcaption>
          <span class="match-src">${esc(SOURCE_NAMES[it.src])}</span>
          <a class="match-title" href="/r/${i}">${esc(it.title)}</a>
          ${it.sub ? `<span class="match-sub">${esc(it.sub)}</span>` : ""}
          <span class="match-idx">Record ${i}</span>
        </figcaption>
      </figure>`;
    })
    .join("");
  const pairLines =
    g.pairs.length > 1
      ? `<ul class="match-pairs">${g.pairs
          .map(
            (p) =>
              `<li><span>${esc(SOURCE_SHORT[M.items.get(p.a).src])} ${p.a} ↔ ${esc(SOURCE_SHORT[M.items.get(p.b).src])} ${p.b}</span> <span class="match-tier t${p.tier}">${TIER_LABELS[p.tier]}</span> ${pct(p.score)}${p.cues.length ? ` · ${cueText(p.cues)}` : ""}</li>`
          )
          .join("")}</ul>`
      : "";
  el.innerHTML = `
    <div class="match-photos">${photos}</div>
    <div class="match-foot">
      <span class="match-tier t${g.tier}">${TIER_LABELS[g.tier]}</span>
      <span class="match-score" title="How alike the two photographs look to the image model">${pct(best.score)} alike</span>
      ${cueChips(best.cues)}
      <button type="button" class="text-action match-compare-btn">Compare</button>
    </div>
    ${pairLines}`;
  el.querySelector(".match-compare-btn").addEventListener("click", () => openCompare(g));
  return el;
}

// Thumbnails load as cards scroll into view.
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

// Compare dialog: side by side, or one photograph over the other with a blend slider.
const dlg = $("m-compare");
const body = $("m-compare-body");
let view = "side";
let current = null;

async function openCompare(g) {
  current = g;
  const urls = await Promise.all(
    g.members.map((i) =>
      thumbs
        .init()
        .then(() => thumbs.getUrl(i))
        .catch(() => null)
    )
  );
  current.urls = urls;
  drawCompare();
  if (!dlg.open) dlg.showModal();
}

function drawCompare() {
  const g = current;
  const cap = (i) => {
    const it = M.items.get(i);
    return `<figcaption><span class="match-src">${esc(SOURCE_NAMES[it.src])}</span> <a href="/r/${i}">${esc(it.title)}</a></figcaption>`;
  };
  $("m-blend-wrap").classList.toggle("hidden", view !== "overlay");
  if (view === "side") {
    body.className = "match-compare-body side";
    body.innerHTML = g.members.map((i, k) => `<figure><div class="match-compare-frame"><img src="${g.urls[k] || ""}" alt="" /></div>${cap(i)}</figure>`).join("");
  } else {
    const [a, b] = [0, 1];
    body.className = "match-compare-body overlay";
    body.innerHTML = `<figure><div class="match-compare-frame stack"><img src="${g.urls[a] || ""}" alt="" /><img class="top" src="${g.urls[b] || ""}" alt="" style="opacity:${$("m-blend").value / 100}" /></div>
      <figcaption>Underneath: ${cap(g.members[a]).replace(/<\/?figcaption>/g, "")}</figcaption>
      <figcaption>On top: ${cap(g.members[b]).replace(/<\/?figcaption>/g, "")}</figcaption></figure>`;
  }
}

dlg.querySelectorAll("[data-view]").forEach((b) =>
  b.addEventListener("click", () => {
    view = b.dataset.view;
    dlg.querySelectorAll("[data-view]").forEach((x) => {
      x.classList.toggle("active", x === b);
      x.setAttribute("aria-checked", String(x === b));
    });
    drawCompare();
  })
);
$("m-blend").addEventListener("input", (e) => {
  const top = body.querySelector("img.top");
  if (top) top.style.opacity = String(e.target.value / 100);
});
$("m-compare-close").addEventListener("click", () => dlg.close());
dlg.addEventListener("click", (e) => {
  if (e.target === dlg) dlg.close();
});

init();
