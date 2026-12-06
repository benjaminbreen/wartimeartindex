/* Behaviour for a record's own page (/r/<idx>). The page is complete without this script:
   it only adds the theme toggle, copy buttons, tag links, the image fade-in, the "/" shortcut and the arrow keys. */

import { inject } from "@vercel/analytics";
import { loadRecord, recordCitation } from "./records.js";

// Initialize Vercel Web Analytics
inject();
import { DATA_BASE } from "./data.js";
import { mountJourneyMap } from "./journey-map.js";
import { loadMatches, renderMatchSection, fillMatchThumbs } from "./matches.js";
import { loadNameLinks, insertNameLinks } from "./names.js";
import { loadPostwar, insertPostwar } from "./postwar.js";
import { ThumbnailStore } from "./thumbs.js";

const article = document.querySelector(".record-layout");
const idx = article ? Number(article.dataset.idx) : NaN;

document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("wartime-art-theme", isDark ? "dark" : "light");
});

const img = document.querySelector(".record-figure img");
if (img) {
  if (img.complete && img.naturalWidth) img.classList.add("loaded");
  else img.addEventListener("load", () => img.classList.add("loaded"), { once: true });
  img.addEventListener("error", () => img.closest(".record-figure")?.classList.add("no-photo"), { once: true });
}

// AI tags search the index.
document.querySelectorAll(".tag-chip[data-tag]").forEach((btn) => {
  btn.addEventListener("click", () => {
    location.href = `/?q=${encodeURIComponent(btn.dataset.tag)}`;
  });
});

async function copy(btn, text) {
  const note = document.querySelector(".rec-copied");
  try {
    await navigator.clipboard.writeText(text);
    if (note) note.textContent = "Copied";
  } catch {
    if (note) note.textContent = text;
  }
  if (note) setTimeout(() => (note.textContent = ""), 2500);
}

document.querySelectorAll("[data-action]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const link = location.origin + location.pathname;
    if (btn.dataset.action === "copy-link") return copy(btn, link);
    if (btn.dataset.action === "copy-citation" && Number.isInteger(idx)) {
      const rec = await loadRecord(DATA_BASE, idx).catch(() => null);
      if (rec) copy(btn, recordCitation(rec, link));
    }
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  e.preventDefault();
  location.href = "/?focus=search";
});

// Left and right arrow keys step to the neighbouring records, like the arrows on the page.
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const t = e.target;
  if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  const link = document.querySelector(e.key === "ArrowLeft" ? 'a[rel="prev"]' : 'a[rel="next"]');
  if (!link) return;
  e.preventDefault();
  location.href = link.href;
});

// Journey map for ERR records, under the photograph.
const figure = document.querySelector(".record-figure");
const main = document.querySelector(".record-main");
if (figure && main && main.querySelector(".rec-journey") && Number.isFinite(idx)) {
  loadRecord(DATA_BASE, idx)
    .then((rec) => mountJourneyMap(rec, figure, main, DATA_BASE))
    .catch(() => {});
}

// "Names in this record": links to the pages for the collectors, dealers and auction houses it names.
if (main && Number.isFinite(idx)) {
  loadNameLinks(DATA_BASE).then((d) => insertNameLinks(main, idx, d));
}

// "Today": what the Dutch or French database says about a work with an NK or MNR number.
if (main && Number.isFinite(idx)) {
  loadPostwar(DATA_BASE).then((d) => insertPostwar(main, idx, d));
}

// "Possibly the same object": photographs in other sources that look like this one.
if (main && Number.isFinite(idx)) {
  loadMatches(DATA_BASE).then((m) => {
    const html = renderMatchSection(idx, m);
    if (!html) return;
    const anchor = main.querySelector(".rec-actions") || main.querySelector(".record-links");
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const sec = tpl.content.firstElementChild;
    if (anchor) anchor.parentNode.insertBefore(sec, anchor);
    else main.appendChild(sec);
    fillMatchThumbs(sec, new ThumbnailStore(DATA_BASE));
  });
}
