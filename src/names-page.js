/* The Names page (/names): every collector, dealer, auction house and agency with its own page. */

import { inject } from "@vercel/analytics";
import { DATA_BASE, dataUrl } from "./data.js";

// Initialize Vercel Web Analytics
inject();
import { ThumbnailStore } from "./thumbs.js";
import { KIND_LABELS } from "../server/name-page.js";

const $ = (id) => document.getElementById(id);
const SRC_SHORT = ["Auction", "Linz", "Göring", "ERR", "Wikimedia"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fold = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

const params = new URLSearchParams(location.search);
const state = { kind: params.get("kind") || "", sort: params.get("sort") === "name" ? "name" : "count", q: params.get("q") || "" };
let names = [];

async function init() {
  const d = await fetch(dataUrl("names/index.json"))
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!d) {
    $("n-count").textContent = "The list of names could not be loaded.";
    return;
  }
  names = d.names.map(([id, name, kind, place, count, bySrc, roles, image, cover, imageKind]) => ({
    image,
    imageKind,
    cover,
    id,
    name,
    kind,
    place,
    count,
    bySrc,
    roles,
    text: fold(`${name} ${place}`),
  }));
  $("n-sort").value = state.sort;
  $("n-q").value = state.q;
  setKindButtons();
  document.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => update({ kind: b.dataset.kind })));
  $("n-sort").addEventListener("change", (e) => update({ sort: e.target.value }));
  let t = 0;
  $("n-q").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => update({ q: e.target.value.trim() }), 120);
  });
  render();
}

function setKindButtons() {
  document.querySelectorAll("[data-kind]").forEach((b) => {
    const on = b.dataset.kind === state.kind;
    b.classList.toggle("active", on);
    b.setAttribute("aria-checked", String(on));
  });
}

function update(patch) {
  Object.assign(state, patch);
  setKindButtons();
  const p = new URLSearchParams();
  if (state.kind) p.set("kind", state.kind);
  if (state.sort !== "count") p.set("sort", state.sort);
  if (state.q) p.set("q", state.q);
  history.replaceState(null, "", p.toString() ? `?${p}` : location.pathname);
  render();
}

function render() {
  const words = fold(state.q).split(/\s+/).filter(Boolean);
  const rows = names.filter((n) => (!state.kind || n.kind === state.kind) && words.every((w) => n.text.includes(w)));
  rows.sort(state.sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.count - a.count || a.name.localeCompare(b.name));
  $("n-count").textContent = rows.length ? `${rows.length} ${rows.length === 1 ? "name" : "names"}.` : "No names match.";
  const max = Math.max(1, ...rows.map((n) => n.count));
  $("n-list").innerHTML = rows
    .map((n) => {
      const srcs = n.bySrc
        .map((c, s) => (c ? `<span class="names-src" title="${c.toLocaleString()} ${esc(SRC_SHORT[s])} records">${esc(SRC_SHORT[s])} ${c.toLocaleString()}</span>` : ""))
        .join("");
      return `<li class="names-row">
        <a class="names-link" href="/names/${n.id}">
          <span class="names-avatar${n.image ? (n.imageKind === "logo" ? " is-logo" : "") : " is-work"}"${n.image ? "" : ` data-cover="${n.cover}"`}>${
            n.image ? `<img src="${esc(n.image)}" alt="" loading="lazy" decoding="async" />` : ""
          }</span>
          <span class="names-text">
          <span class="names-name">${esc(n.name)}</span>
          <span class="names-kind">${esc(KIND_LABELS[n.kind] || n.kind)}${n.place ? ` · ${esc(n.place)}` : ""}</span>
          </span>
        </a>
        <span class="names-count"><span class="names-bar" style="width:${Math.max(2, Math.round((Math.log(n.count + 1) / Math.log(max + 1)) * 100))}%"></span><span class="names-n">${n.count.toLocaleString()}</span></span>
        <span class="names-srcs">${srcs}</span>
      </li>`;
    })
    .join("");
  observeCovers();
}

// Names without a Commons picture show a photograph of a work from their records, loaded as rows come into view.
const thumbs = new ThumbnailStore(DATA_BASE);
const io =
  "IntersectionObserver" in window
    ? new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            io.unobserve(e.target);
            loadCover(e.target);
          }
        },
        { rootMargin: "300px 0px" }
      )
    : null;

async function loadCover(el) {
  const idx = +el.dataset.cover;
  if (!(idx >= 0)) return;
  try {
    await thumbs.init();
    const url = await thumbs.getUrl(idx);
    if (!url) return;
    const img = new Image();
    img.alt = "";
    img.src = url;
    el.appendChild(img);
  } catch {
    /* leave the empty circle */
  }
}

function observeCovers() {
  document.querySelectorAll(".names-avatar[data-cover]").forEach((el) => (io ? io.observe(el) : loadCover(el)));
}

init();
