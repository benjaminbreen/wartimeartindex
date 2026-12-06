/**
 * The page for one record, /r/<idx>: plain HTML that reads without JavaScript, with its own
 * title, description, link-preview tags and structured data.
 *
 * Shared by the Vercel functions (api/record.js, api/thumb.js) and the dev server
 * (server/vite-record-pages.js). Data access is passed in as loaders, so this file does no I/O:
 *   getTemplate()            → built record.html with <!--record:head--> and <!--record:body-->
 *   getShard(n)              → array of 100 records (public/data/records/rNNN.json)
 *   getThumbEntry(idx)       → [shard, length, offset] from thumb_idx.bin
 *   getThumbBytes(shard, offset, length) → Uint8Array of WebP bytes
 */

import { LEAD_PAGES } from "../src/leads-list.js";
import { SHARD, recordTitle, recordEyebrow, recordCitation, renderRecord, plateLabel } from "../src/records.js";

export const RECORD_COUNT = 36877;

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export function parseIdx(raw) {
  if (!/^\d{1,6}$/.test(String(raw ?? ""))) return null;
  const idx = Number(raw);
  return idx < RECORD_COUNT ? idx : null;
}

function clip(text, n) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), n * 0.6))}…`;
}

function describe(rec) {
  const parts = [];
  if (rec.src === 0) {
    const s = rec.sale || {};
    parts.push(
      `Auction photograph: ${s.house_en || s.house || "auction catalogue"}${s.date_en ? `, ${s.date_en}` : s.year ? `, ${s.year}` : ""}${
        rec.lot ? `, lot ${rec.lot}` : ""
      }${rec.plate ? ` (${plateLabel(rec.plate)})` : ""}.`
    );
  } else {
    if (rec.artist_en || rec.artist) parts.push(`${rec.artist_en || rec.artist}.`);
    if (rec.date) parts.push(`${rec.date}.`);
  }
  if (rec.status && rec.status.label) parts.push(`${rec.status.label}.`);
  if (rec.ai && rec.ai.desc) parts.push(rec.ai.desc);
  return clip(parts.join(" "), 200);
}

function structuredData(rec, title, desc, pageUrl, imageUrl) {
  const data = {
    "@context": "https://schema.org",
    "@type": "VisualArtwork",
    name: title,
    description: desc,
    url: pageUrl,
    image: imageUrl,
    isPartOf: { "@type": "Dataset", name: "The Wartime Art Index" },
  };
  const artist = rec.artist_en || rec.artist;
  if (artist && rec.src !== 0) data.creator = { "@type": "Person", name: artist };
  if (rec.date) data.dateCreated = rec.date;
  if (rec.dims) data.size = rec.dims;
  if (rec.material_en || rec.material) data.artMedium = rec.material_en || rec.material;
  if (rec.url) data.sameAs = rec.url;
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function sourceLinks(rec) {
  const out = [];
  if (rec.url) out.push(`<a class="btn-primary" href="${esc(rec.url)}" target="_blank" rel="noopener">Open archive record ↗</a>`);
  if (rec.cat_url && rec.cat_url !== rec.url) {
    out.push(`<a class="btn-subtle" href="${esc(rec.cat_url)}" target="_blank" rel="noopener">Full catalogue ↗</a>`);
  }
  return out.join("");
}

function pageHtml(template, { title, head, body }) {
  return template
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace("<!--record:head-->", head)
    .replace("<!--record:body-->", body);
}

export async function renderRecordPage(rawIdx, { getTemplate, getShard, siteUrl = "" }) {
  const template = await getTemplate();
  const idx = parseIdx(rawIdx);
  let rec = null;
  if (idx !== null) {
    const rows = await getShard(Math.floor(idx / SHARD));
    rec = rows ? rows[idx % SHARD] : null;
  }
  if (!rec) {
    return {
      status: 404,
      html: pageHtml(template, {
        title: "Record not found — The Wartime Art Index",
        head: `<meta name="robots" content="noindex" />`,
        body: `<div class="record-missing"><p class="micro-label">Not found</p><h1 class="record-title">There is no record ${esc(
          rawIdx
        )}.</h1><p>Records are numbered 0 to ${(RECORD_COUNT - 1).toLocaleString("en-US")}. <a href="/">Search the index</a> or <a href="/atlas.html">see all photographs</a>.</p></div>`,
      }),
    };
  }

  const base = siteUrl.replace(/\/$/, "");
  const path = `/r/${idx}`;
  const pageUrl = `${base}${path}`;
  const imagePath = `${path}/image.webp`;
  const imageUrl = `${base}${imagePath}`;
  const title = recordTitle(rec);
  const eyebrow = recordEyebrow(rec);
  const desc = describe(rec);
  const noImage = Boolean(rec.ai && rec.ai.kind === "no_artwork_placeholder");

  const head = [
    ...(rec.withdrawn ? [`<meta name="robots" content="noindex" />`] : []),
    `<meta name="description" content="${esc(desc)}" />`,
    `<link rel="canonical" href="${esc(pageUrl)}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="The Wartime Art Index" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(desc)}" />`,
    `<meta property="og:url" content="${esc(pageUrl)}" />`,
    `<meta property="og:image" content="${esc(imageUrl)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<script type="application/ld+json">${structuredData(rec, title, desc, pageUrl, imageUrl)}</script>`,
  ].join("\n    ");

  const prev = idx > 0 ? `<a class="text-action" href="/r/${idx - 1}" rel="prev">← Record ${idx - 1}</a>` : "<span></span>";
  const next = idx < RECORD_COUNT - 1 ? `<a class="text-action" href="/r/${idx + 1}" rel="next">Record ${idx + 1} →</a>` : "<span></span>";

  const body = `
      <nav class="record-crumbs" aria-label="Breadcrumb"><a href="/">The Wartime Art Index</a><span aria-hidden="true">/</span><span>Record ${idx}</span><span class="crumb-nav">${idx > 0 ? `<a href="/r/${idx - 1}" aria-label="Previous record" title="Previous (←)">‹</a>` : `<span aria-hidden="true">‹</span>`}${idx < RECORD_COUNT - 1 ? `<a href="/r/${idx + 1}" aria-label="Next record" title="Next (→)">›</a>` : `<span aria-hidden="true">›</span>`}</span></nav>
      <article class="record-layout" data-idx="${idx}">
        <figure class="record-figure">
          <div class="stage-frame large"><img src="${imagePath}" alt="${esc(title)}" decoding="async" /></div>
          <figcaption>${noImage ? "This scan shows a file card or slip, not the object." : "Photograph as it appears in the source."} Small copy; the archive holds the full scan.</figcaption>
        </figure>
        <div class="record-main">
          <p class="micro-label">${esc(eyebrow)}</p>
          <h1 class="record-title">${esc(title)}</h1>
          ${renderRecord(rec)}
          <div class="record-links">
            ${noImage ? "" : `<a class="btn-primary" href="/?similar=${idx}">Find visually similar</a>`}
            ${sourceLinks(rec)}
          </div>
          <details class="rec-details record-cite"><summary>Citation</summary><p class="rec-pre">${esc(recordCitation(rec, pageUrl))}</p></details>
        </div>
      </article>
      <nav class="record-pager" aria-label="Neighbouring records">${prev}${next}</nav>`;

  return { status: 200, html: pageHtml(template, { title: `${title} — The Wartime Art Index`, head, body }) };
}

export async function recordThumb(rawIdx, { getThumbEntry, getThumbBytes }) {
  const idx = parseIdx(rawIdx);
  if (idx === null) return null;
  const [shard, length, offset] = await getThumbEntry(idx);
  if (!length) return null;
  return getThumbBytes(shard, offset, length);
}

/** Parse the 8-byte thumb_idx.bin entry: uint16 shard, uint16 length, uint32 offset (little-endian). */
export function parseThumbEntry(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, 8);
  return [v.getUint16(0, true), v.getUint16(2, true), v.getUint32(4, true)];
}

export function thumbShardName(shard) {
  return `thumbs_${String(shard).padStart(2, "0")}.bin`;
}

export function sitemapXml(siteUrl, count = RECORD_COUNT, nameIds = []) {
  const base = siteUrl.replace(/\/$/, "");
  const urls = [`${base}/`, `${base}/matches`, `${base}/museums`, `${base}/leads`, ...LEAD_PAGES.map((s) => `${base}/leads/${s}`), `${base}/names`, `${base}/about`, `${base}/atlas.html`];
  for (const id of nameIds) urls.push(`${base}/names/${id}`);
  for (let i = 0; i < count; i++) urls.push(`${base}/r/${i}`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `<url><loc>${u}</loc></url>`)
    .join("\n")}\n</urlset>\n`;
}
