/* "Today": for records that give a Dutch NK or French MNR number, what the Dutch and French databases say
   about the work now (built by scripts/fetch_postwar.py and scripts/build_postwar.py into postwar.json). */

import { dataUrl } from "./data.js";

let promise = null;

export function loadPostwar(base) {
  if (!promise) {
    promise = fetch(dataUrl("postwar.json", base))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return promise;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ext = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;

const NK_STATUS = {
  none: "In the Dutch national collection (NK collection). No claim for restitution has been made.",
  rejected: "In the Dutch national collection (NK collection). A claim for restitution was rejected.",
  pending: "In the Dutch national collection (NK collection). A claim for restitution is being considered.",
  restituted: "Restituted from the Dutch national collection.",
};

function described(e, lang) {
  const t = e.title ? `“<span lang="${lang}">${esc(e.title)}</span>”` : "";
  const maker = (e.maker || "").replace(/\.$/, "");
  return [t, maker ? `<span lang="${lang}">${esc(maker)}</span>` : ""].filter(Boolean).join(", ");
}

function nkHtml(e) {
  const cases = e.cases.length
    ? `<p class="now-line">Restitutions Committee: ${e.cases
        .map(([name, date, link]) => {
          const t = esc([name, date].filter(Boolean).join(", "));
          return link ? ext(link, t) : t;
        })
        .join("; ")}</p>`
    : "";
  const desc = described(e, "nl");
  return `<div class="now-item">
    <p class="now-head"><span class="now-no">${esc(e.no)}</span> ${esc(NK_STATUS[e.status] || "In the Dutch national collection (NK collection).")}</p>
    ${cases}
    ${
      e.wrong
        ? `<p class="now-line now-warn">The Dutch database describes a different work under this number (${desc}). The number is probably wrong in this record.</p>`
        : desc
          ? `<p class="now-line now-desc">Dutch record: ${desc}.</p>`
          : ""
    }
    <p class="now-src">${ext(e.url, "Collectie Nederland, WO2 database")}</p>
  </div>`;
}

function mnrHtml(e) {
  let head;
  if (e.restituted) {
    const [date, to] = e.restituted;
    head = `Restituted${date ? ` on ${esc(date)}` : ""}${to ? ` to the heirs of ${esc(to)}` : ""}. Until then it was held by the French national museums as a recovered work awaiting its owners (MNR).`;
  } else if (e.stolen) {
    head = `Held by the French national museums as a recovered work awaiting its owners (MNR). Recorded as stolen on ${esc(e.stolen)}.`;
  } else {
    const at = [e.museum, e.place && !e.museum.includes(e.place) ? e.place : ""].filter(Boolean).join(", ");
    head = `Held by the French national museums as a recovered work awaiting its owners (MNR)${at ? `, at the ${esc(at)}` : ""}.`;
  }
  const desc = described(e, "fr");
  return `<div class="now-item">
    <p class="now-head"><span class="now-no">${esc(e.no)}</span> ${head}</p>
    ${e.category && !e.restituted ? `<p class="now-line">The French database describes its history as: ${esc(e.category)}.</p>` : ""}
    ${
      e.wrong
        ? `<p class="now-line now-warn">The French database describes a different work under this number (${desc}). The number is probably wrong in this record.</p>`
        : desc
          ? `<p class="now-line now-desc">French record: ${desc}.</p>`
          : ""
    }
    <p class="now-src">${ext(e.url, "POP, Rose-Valland database (French Ministry of Culture)")}</p>
  </div>`;
}

/** A number that points to another work: say so, and nothing about that work's fate. */
function wrongHtml(e) {
  const db = e.k === "NK" ? "Dutch" : "French";
  return `<div class="now-item">
    <p class="now-head"><span class="now-no">${esc(e.no)}</span> The ${db} database describes a different work under this number (${described(
      e,
      e.k === "NK" ? "nl" : "fr"
    )}). The number is probably wrong in this record.</p>
    <p class="now-src">${ext(e.url, e.k === "NK" ? "Collectie Nederland, WO2 database" : "POP, Rose-Valland database (French Ministry of Culture)")}</p>
  </div>`;
}

/** The section's HTML, or "" when the record gives no NK or MNR number. */
export function renderPostwar(idx, d) {
  const es = d?.records?.[String(idx)];
  if (!es?.length) return "";
  return `<section class="rec-sec rec-now"><h4>Today</h4>${es.map((e) => (e.wrong ? wrongHtml(e) : e.k === "NK" ? nkHtml(e) : mnrHtml(e))).join("")}<p class="rec-note">This record gives the post-war inventory number above. What happened to the work since comes from the Dutch or French database, looked up in December 2026; check the linked entry for changes. Their title and maker are shown so the two can be compared.</p></section>`;
}

/** Insert the section after the record's provenance. */
export function insertPostwar(container, idx, d) {
  const html = renderPostwar(idx, d);
  if (!html || !container.isConnected) return;
  container.querySelector(".rec-now")?.remove();
  const prov = container.querySelector(".rec-journey")?.closest(".rec-sec");
  if (prov) prov.insertAdjacentHTML("afterend", html);
  else {
    const anchor = container.querySelector(".rec-names") || container.querySelector(".rec-matches") || container.querySelector(".rec-actions");
    if (anchor) anchor.insertAdjacentHTML("beforebegin", html);
    else container.insertAdjacentHTML("beforeend", html);
  }
}
