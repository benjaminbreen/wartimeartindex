/* Behaviour for a name's page (/names/<id>). The server sends the first records as plain HTML; this script
   loads the full list and adds photographs, role and source filters, sorting and paging. */

import { inject } from "@vercel/analytics";
import { DATA_BASE, dataUrl } from "./data.js";

// Initialize Vercel Web Analytics
inject();
import { ThumbnailStore } from "./thumbs.js";
import { mountFlowMap } from "./journey-map.js";
import { SOURCE_NAMES, rowHtml } from "../server/name-page.js";

const PAGE = 60;
const $ = (id) => document.getElementById(id);
const thumbs = new ThumbnailStore(DATA_BASE);
const page = document.querySelector(".name-page");
const id = page?.dataset.id;

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

const fold = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const params = new URLSearchParams(location.search);
const state = {
  role: params.get("role") ?? "",
  src: params.get("src") ?? "",
  after: params.get("after") ?? "",
  sort: ["title", "src"].includes(params.get("sort")) ? params.get("sort") : "year",
  q: params.get("q") || "",
  shown: PAGE,
};
let D = null;
let rows = [];
let filtered = [];

// Photographs load as rows scroll into view.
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

function observeThumbs(root) {
  root.querySelectorAll("[data-thumb]:not([data-seen])").forEach((el) => {
    el.dataset.seen = "1";
    if (io) io.observe(el);
    else loadThumb(el);
  });
}

async function init() {
  observeThumbs(document);
  if (!id) return;
  D = await fetch(dataUrl(`names/${id}.json`))
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!D) return;
  if (D.flows) {
    const sec = document.createElement("section");
    sec.className = "name-flows";
    sec.innerHTML = `<h2 class="name-sec-title">Where these works went</h2>`;
    (document.querySelector(".name-outcomes") || document.querySelector(".name-records"))?.before(sec);
    mountFlowMap(sec, D.flows, DATA_BASE);
  }
  rows = D.records.map((r) => ({
    row: r,
    idx: r[0],
    title: r[1],
    src: r[3],
    year: r[4] || 9999,
    roles: r[5],
    after: r[8] || "",
    text: fold(`${r[1]} ${r[2]} ${r[6].map((k) => D.texts[k]).join(" ")} ${r[7]}`),
  }));

  const sel = $("name-src");
  const bySrc = Object.entries(D.by_src);
  if (bySrc.length > 1) {
    bySrc.forEach(([s, n]) => sel.add(new Option(`${SOURCE_NAMES[s]} (${n.toLocaleString()})`, s)));
  } else {
    sel.closest("label").classList.add("hidden");
  }
  if (!D.by_src[state.src]) state.src = "";
  if (!D.roles[state.role]) state.role = "";
  if (!(D.outcomes || []).some(([k]) => k === state.after)) state.after = "";
  sel.value = state.src;
  $("name-sort").value = state.sort;
  $("name-q").value = state.q;
  $("name-tools").classList.remove("hidden");
  $("name-more-note")?.remove();

  sel.addEventListener("change", () => update({ src: sel.value }));
  $("name-sort").addEventListener("change", (e) => update({ sort: e.target.value }));
  let t = 0;
  $("name-q").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => update({ q: e.target.value.trim() }), 150);
  });
  document.querySelectorAll(".name-filter[data-role]").forEach((b) =>
    b.addEventListener("click", () => update({ role: state.role === b.dataset.role ? "" : b.dataset.role }))
  );
  document.querySelectorAll(".name-outcome[data-outcome]").forEach((b) =>
    b.addEventListener("click", () => {
      update({ after: state.after === b.dataset.outcome ? "" : b.dataset.outcome });
      if (state.after) document.querySelector(".name-records")?.scrollIntoView({ behavior: "smooth", block: "start" });
    })
  );
  $("name-more").addEventListener("click", () => {
    state.shown += PAGE;
    render(false);
  });
  apply();
  render(true);
}

function update(patch) {
  Object.assign(state, patch, { shown: PAGE });
  const p = new URLSearchParams();
  if (state.role !== "") p.set("role", state.role);
  if (state.src !== "") p.set("src", state.src);
  if (state.after) p.set("after", state.after);
  if (state.sort !== "year") p.set("sort", state.sort);
  if (state.q) p.set("q", state.q);
  history.replaceState(null, "", p.toString() ? `?${p}` : location.pathname);
  apply();
  render(true);
}

function apply() {
  const words = fold(state.q).split(/\s+/).filter(Boolean);
  const role = state.role === "" ? -1 : +state.role;
  const src = state.src === "" ? -1 : +state.src;
  filtered = rows.filter(
    (r) =>
      (role < 0 || r.roles.includes(role)) &&
      (src < 0 || r.src === src) &&
      (!state.after || r.after === state.after) &&
      words.every((w) => r.text.includes(w))
  );
  const by = {
    year: (a, b) => a.year - b.year || a.src - b.src || a.idx - b.idx,
    title: (a, b) => a.title.localeCompare(b.title),
    src: (a, b) => a.src - b.src || a.year - b.year || a.idx - b.idx,
  }[state.sort];
  filtered.sort(by);
  document.querySelectorAll(".name-outcome[data-outcome]").forEach((b) => {
    const on = b.dataset.outcome === state.after;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll(".name-filter[data-role]").forEach((b) => {
    const on = b.dataset.role === state.role;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

function render(reset) {
  const list = $("name-rows");
  const total = rows.length;
  $("name-count").textContent =
    filtered.length === total
      ? `${total.toLocaleString()} ${total === 1 ? "record" : "records"}, oldest first where a year is given.`
      : filtered.length
        ? `${filtered.length.toLocaleString()} of ${total.toLocaleString()} records.`
        : "No records with these filters.";
  if (state.sort !== "year" && filtered.length) $("name-count").textContent = $("name-count").textContent.replace(", oldest first where a year is given", "");
  const start = reset ? 0 : list.children.length;
  if (reset) list.replaceChildren();
  const end = Math.min(state.shown, filtered.length);
  list.insertAdjacentHTML("beforeend", filtered.slice(start, end).map((r) => rowHtml(D, r.row)).join(""));
  $("name-more").classList.toggle("hidden", end >= filtered.length);
  $("name-more").textContent = `Show more (${(filtered.length - end).toLocaleString()} left)`;
  observeThumbs(list);
}

init();
