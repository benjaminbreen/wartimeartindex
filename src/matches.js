/* Cross-source matches: photographs in two different sources that look like the same object.
   Built by scripts/build_matches.py into matches.json. Shared by the Matches page and the record views. */

import { dataUrl } from "./data.js";

export const SOURCE_NAMES = ["Auction catalogue", "Linz", "Göring collection", "ERR", "Wikimedia Commons"];
export const SOURCE_SHORT = ["Auction", "Linz", "Göring", "ERR", "Wikimedia"];

export const CUE_LABELS = [
  ["size", "Same size", "Both records give dimensions and they agree within 4%."],
  ["title", "Titles agree", "The titles share most of their significant words."],
  ["artist", "Same artist named", "A surname in one record appears in the other."],
  ["house", "Provenance names the auction house", "The Linz or Göring provenance names the house that sold the lot."],
];

export const TIER_LABELS = { 1: "Same object", 2: "Unclear", 3: "Copy or version" };

let promise = null;

/** Load matches.json once and index it. Resolves to null if the file is missing. */
export function loadMatches(base) {
  if (!promise) {
    promise = fetch(dataUrl("matches.json", base))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => (d ? indexMatches(d) : null))
      .catch(() => null);
  }
  return promise;
}

function indexMatches(d) {
  const bits = d.cues;
  const items = new Map(Object.entries(d.items).map(([k, [title, sub, src, year]]) => [+k, { idx: +k, title, sub, src, year }]));
  const pairs = d.pairs.map(([a, b, score, tier, cues]) => ({
    a,
    b,
    score: score / 1000,
    tier,
    cues: CUE_LABELS.filter(([k]) => cues & bits[k]).map(([k]) => k),
  }));
  const byIdx = new Map();
  for (const p of pairs) {
    for (const [self, other] of [
      [p.a, p.b],
      [p.b, p.a],
    ]) {
      if (!byIdx.has(self)) byIdx.set(self, []);
      byIdx.get(self).push({ ...p, other });
    }
  }
  for (const list of byIdx.values()) list.sort((x, y) => x.tier - y.tier || y.score - x.score);
  return { pairs, items, byIdx, note: d.note };
}

/** Groups of photographs joined by pairs: usually two, sometimes the same object in three or four records. */
export function groupPairs(pairs) {
  const parent = new Map();
  const find = (u) => {
    if (!parent.has(u)) parent.set(u, u);
    while (parent.get(u) !== u) {
      parent.set(u, parent.get(parent.get(u)));
      u = parent.get(u);
    }
    return u;
  };
  for (const p of pairs) parent.set(find(p.a), find(p.b));
  const groups = new Map();
  for (const p of pairs) {
    const r = find(p.a);
    if (!groups.has(r)) groups.set(r, { members: new Set(), pairs: [] });
    const g = groups.get(r);
    g.members.add(p.a);
    g.members.add(p.b);
    g.pairs.push(p);
  }
  return [...groups.values()].map((g) => {
    g.pairs.sort((x, y) => x.tier - y.tier || y.score - x.score);
    g.tier = g.pairs[0].tier;
    g.score = g.pairs[0].score;
    g.members = [...g.members];
    return g;
  });
}

export function pct(score) {
  return `${Math.min(99, Math.round(score * 100))}%`;
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function cueChips(cues) {
  return CUE_LABELS.filter(([k]) => cues.includes(k))
    .map(([, label, title]) => `<span class="match-cue" title="${esc(title)}">${esc(label)}</span>`)
    .join("");
}

/**
 * The "Possibly the same object" section for a record, or "" when it has no match.
 * Thumbnails are filled in afterwards by fillMatchThumbs.
 */
export function renderMatchSection(idx, m) {
  const list = m?.byIdx.get(idx);
  if (!list?.length) return "";
  const rows = list
    .map((p) => {
      const it = m.items.get(p.other);
      if (!it) return "";
      return `<li class="match-row">
        <a class="match-row-link" href="/r/${p.other}" data-match-idx="${p.other}">
          <span class="match-row-thumb" data-thumb="${p.other}"></span>
          <span class="match-row-text">
            <span class="match-row-src">${esc(SOURCE_NAMES[it.src])}</span>
            <span class="match-row-title">${esc(it.title)}</span>
            ${it.sub ? `<span class="match-row-sub">${esc(it.sub)}</span>` : ""}
            <span class="match-row-meta"><span class="match-tier t${p.tier}">${TIER_LABELS[p.tier]}</span> · ${pct(p.score)} alike${p.cues.length ? ` · ${CUE_LABELS.filter(([k]) => p.cues.includes(k)).map(([, l]) => l.toLowerCase()).join(", ")}` : ""}</span>
          </span>
        </a>
      </li>`;
    })
    .join("");
  return `<section class="rec-sec rec-matches"><h4>Possibly the same object</h4>
    <p class="match-hint">Found by comparing photographs across sources and checked by eye by Claude (AI) from the small photographs, not by a person. Check both records before relying on it. <a href="/matches">All matches</a></p>
    <ul class="match-rows">${rows}</ul></section>`;
}

/** Put thumbnails into every [data-thumb] inside root. */
export function fillMatchThumbs(root, thumbs) {
  root.querySelectorAll("[data-thumb]").forEach(async (el) => {
    if (el.dataset.filled) return;
    el.dataset.filled = "1";
    try {
      await thumbs.init();
      const url = await thumbs.getUrl(+el.dataset.thumb);
      if (!url) return;
      const img = new Image();
      img.alt = "";
      img.decoding = "async";
      img.src = url;
      el.appendChild(img);
    } catch {
      /* leave the empty frame */
    }
  });
}
