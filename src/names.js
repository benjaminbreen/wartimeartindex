/* "Names in this record": links from a record to the pages for the collectors, dealers and auction houses
   it names (built by scripts/build_names.py into names/by_record.json). */

import { dataUrl } from "./data.js";

let promise = null;

export function loadNameLinks(base) {
  if (!promise) {
    promise = fetch(dataUrl("names/by_record.json", base))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return promise;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A small round picture for a name: its Commons portrait or logo, or a work from its records. */
function icon(pic, logo) {
  return pic
    ? `<img class="name-ico${logo ? " is-logo" : ""}" src="${esc(pic)}" alt="" loading="lazy" decoding="async" />`
    : `<span class="name-ico" aria-hidden="true"></span>`;
}

/** The section's HTML, or "" when the record names no one with a page. */
export function renderNameLinks(idx, d) {
  const ks = d?.records?.[String(idx)];
  if (!ks?.length) return "";
  const links = ks
    .map((k) => d.names[k])
    .filter(Boolean)
    .map(([id, name, pic, logo]) => `<a class="name-chip" href="/names/${id}">${icon(pic, logo)}${esc(name)}</a>`)
    .join("");
  return `<section class="rec-sec rec-names"><h4>Names in this record</h4><div class="name-chips">${links}</div><p class="rec-note">Each name links to every record that names it, across all sources.</p></section>`;
}

// Where a card shows names: provenance steps, and the owner, collection and auction house rows.
const NAME_ROWS = new Set(["Owner", "Collection", "Auction house"]);

function nameFields(container) {
  const out = [...container.querySelectorAll(".ev-val")];
  container.querySelectorAll(".rec-dl dt").forEach((dt) => {
    if (NAME_ROWS.has(dt.textContent.trim()) && dt.nextElementSibling?.tagName === "DD") out.push(dt.nextElementSibling);
  });
  return out;
}

/** Text nodes of a field that can take a link: not in a link already, a step number or a category. */
function textNodes(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest("a, .ev-stop, .ev-cat, .name-inline") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const out = [];
  while (walker.nextNode()) out.push(walker.currentNode);
  return out;
}

const wordChar = (c) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Link each name where the card writes it, with a small round picture before it (first time in each field). */
export function linkNamesInline(container, idx, d) {
  const ks = d?.records?.[String(idx)];
  if (!ks?.length) return;
  const fields = nameFields(container);
  for (const k of ks) {
    const n = d.names[k];
    if (!n || !n[4]?.length) continue;
    const [id, name, pic, logo, spellings] = n;
    for (const field of fields) {
      let done = false;
      for (const node of textNodes(field)) {
        const t = node.nodeValue;
        // The earliest mention in this text; the longest spelling where two start at the same place.
        let at = -1;
        let w = "";
        for (const sp of spellings) {
          let i = t.indexOf(sp);
          while (i >= 0 && (wordChar(t[i - 1]) || wordChar(t[i + sp.length]))) i = t.indexOf(sp, i + 1);
          if (i >= 0 && (at < 0 || i < at || (i === at && sp.length > w.length))) [at, w] = [i, sp];
        }
        if (at < 0) continue;
        const a = document.createElement("a");
        a.className = "name-inline";
        a.href = `/names/${id}`;
        a.title = `${name}: all records`;
        a.innerHTML = icon(pic, logo);
        a.append(t.slice(at, at + w.length));
        const rest = node.splitText(at);
        rest.nodeValue = rest.nodeValue.slice(w.length);
        rest.before(a);
        done = true;
        if (done) break;
      }
    }
  }
}

/** Insert the section into a rendered record, before the matches section or the action buttons, and link
 *  the names where the record writes them. */
export function insertNameLinks(container, idx, d) {
  const html = renderNameLinks(idx, d);
  if (!html || !container.isConnected) return;
  container.querySelector(".rec-names")?.remove();
  const anchor = container.querySelector(".rec-matches") || container.querySelector(".rec-actions") || container.querySelector(".record-links");
  if (anchor) anchor.insertAdjacentHTML("beforebegin", html);
  else container.insertAdjacentHTML("beforeend", html);
  if (!container.querySelector(".name-inline")) linkNamesInline(container, idx, d);
}
