/**
 * Full archival records: loading and rendering the record panel.
 *
 * Records are built offline by scripts/build_records.py and served as JSON shards of
 * 100 items (public/data/records/rNNN.json). Each field keeps its source: archival
 * text is shown verbatim, translations and OCR are labelled, and AI text comes last.
 */

import { dataUrl } from "./data.js";

export const SHARD = 100;
const shardCache = new Map();

export async function loadRecord(dataBase, idx) {
  const s = Math.floor(idx / SHARD);
  if (!shardCache.has(s)) {
    const url = dataUrl(`records/r${String(s).padStart(3, "0")}.json`, dataBase);
    shardCache.set(
      s,
      fetch(url).then((r) => {
        if (!r.ok) throw new Error(`record shard ${s}: ${r.status}`);
        return r.json();
      })
    );
  }
  try {
    const rows = await shardCache.get(s);
    return rows[idx - s * SHARD] || null;
  } catch (e) {
    shardCache.delete(s);
    throw e;
  }
}

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const SOURCE_NAMES = {
  0: "Auction catalogue",
  1: "Sonderauftrag Linz",
  2: "Göring collection",
  3: "ERR Jeu de Paume",
  4: "Wikimedia Commons",
};

const FLAG_LABELS = {
  prior_unrecorded: "Prior owner unrecorded",
  confiscated: "Confiscated",
  forced_sale: "Forced sale",
};

const AI_KIND_LABELS = {
  painting: "painting",
  drawing_print: "drawing or print",
  sculpture: "sculpture",
  furniture: "furniture",
  ceramics_porcelain: "ceramics or porcelain",
  silver_metalwork: "silver or metalwork",
  textile_tapestry: "textile or tapestry",
  coins_medals: "coin or medal",
  jewelry_miniature: "jewellery or miniature",
  decorative_other: "decorative object",
};

export function plateLabel(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return `Page ${s}`;
  return s
    .replace(/^Tafel[_\s]*/i, "Plate ")
    .replace(/^Taf\.?\s*/i, "Plate ")
    .replace(/^Abb\.?[_\s]*/i, "Illus. ")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function saleHouse(rec) {
  return rec.sale?.house_en || rec.sale?.house || "Unknown auction house";
}

function saleWhen(rec) {
  return rec.sale?.date_en || (rec.sale?.year ? String(rec.sale.year) : "");
}

/** Heading text for the record panel and result cards. */
export function recordTitle(rec) {
  if (!rec) return "";
  if (rec.src === 0) {
    if (rec.caption) return rec.caption;
    if (rec.lot) return `Lot ${rec.lot}`;
    return `Unidentified lot, ${plateLabel(rec.plate) || "plate"}`;
  }
  const ai = rec.ai && rec.ai.pass === "record" ? rec.ai.title_en : "";
  if (ai) return ai;
  if (rec.title_en_mt) return rec.title_en_mt;
  if (rec.artist && rec.title_orig) return `${rec.artist} — ${rec.title_orig}`;
  return rec.title_orig || "Untitled record";
}

/** Short uppercase line above the title. */
export function recordEyebrow(rec, score = null) {
  if (!rec) return "";
  const parts = [];
  if (rec.src === 0) {
    parts.push(SOURCE_NAMES[0], saleHouse(rec), saleWhen(rec));
    if (rec.lot) parts.push(`Lot ${rec.lot}`);
  } else if (rec.src === 1 || rec.src === 2) {
    parts.push(SOURCE_NAMES[rec.src], ...(rec.ids || []).slice(0, 1).map((x) => x[1]));
  } else if (rec.src === 3) {
    parts.push(SOURCE_NAMES[3], ...(rec.ids || []).slice(0, 1).map((x) => x[1].split(" · ")[0]));
  } else {
    parts.push(SOURCE_NAMES[4]);
  }
  if (score !== null && score !== undefined) parts.push(`${Math.round(score * 100)}% visual match`);
  return parts.filter(Boolean).join(" · ");
}

function dl(rows) {
  const body = rows
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
    .map(([k, v, raw]) => `<dt>${esc(k)}</dt><dd>${raw ? v : esc(v)}</dd>`)
    .join("");
  return body ? `<dl class="rec-dl">${body}</dl>` : "";
}

function section(title, inner, cls = "") {
  if (!inner || !inner.trim()) return "";
  return `<section class="rec-sec ${cls}"><h4>${esc(title)}</h4>${inner}</section>`;
}

// Flag for a status that names a state or country. Windows has no flag emoji
// (it shows the two letters), so the emoji are left out there.
const FLAG_EMOJI = {
  Germany: "🇩🇪", France: "🇫🇷", Austria: "🇦🇹", "the Netherlands": "🇳🇱", Italy: "🇮🇹",
  Belgium: "🇧🇪", "the United States": "🇺🇸", Switzerland: "🇨🇭", Poland: "🇵🇱",
  Luxembourg: "🇱🇺", Czechoslovakia: "🇨🇿", // the Czech Republic kept the Czechoslovak flag
};
const NO_FLAG_EMOJI = typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);
// Bavaria has no emoji, so its lozenge flag is drawn.
const BAVARIA_FLAG = `<svg class="rec-flag-svg" viewBox="0 0 30 20" aria-hidden="true"><defs><pattern id="bav-rauten" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(-34) scale(1 0.8)"><rect width="10" height="10" fill="#fff"/><rect width="5" height="5" fill="#1a8fd0"/><rect x="5" y="5" width="5" height="5" fill="#1a8fd0"/></pattern></defs><rect width="30" height="20" fill="url(#bav-rauten)"/></svg>`;

function countryFlag(country) {
  const emoji = !NO_FLAG_EMOJI && FLAG_EMOJI[country];
  return emoji ? `<span class="rec-flag-emoji" aria-hidden="true">${emoji}</span>` : "";
}

function statusFlag(st) {
  if (st.code === "state") return BAVARIA_FLAG;
  let country = "";
  if (st.code === "federal" || st.code === "federal_sold") country = "Germany";
  else if (st.code === "restituted") country = (st.label.match(/^Restituted to (.+?)(?: \(|$)/) || [])[1] || "";
  else if (/United States/.test(st.label)) country = "the United States";
  else if (st.code === "repatriated") country = (st.label.match(/^Returned to (.+?)(?:;|$)/) || [])[1] || "";
  return countryFlag(country);
}

function statusBlock(rec) {
  const st = rec.status;
  const flags = (rec.flags || []).filter((f) => FLAG_LABELS[f] && !(rec.src === 3 && f === "confiscated"));
  if (rec.src === 0 && rec.sale?.annotated) flags.push("annotated");
  if (!st && !flags.length) return "";
  const flagHtml = flags
    .map((f) =>
      f === "annotated"
        ? `<span class="rec-flag">Annotated copy: handwritten prices or buyers</span>`
        : `<span class="rec-flag">${esc(FLAG_LABELS[f])}</span>`
    )
    .join("");
  const stHtml = st
    ? `<div class="rec-status st-${esc(st.code)}"><strong>${statusFlag(st)}${esc(st.label)}</strong>${
        st.detail ? `<span>${esc(cardDate(st.detail))}</span>` : ""
      }</div>`
    : "";
  return `${stHtml}${flagHtml ? `<div class="rec-flags">${flagHtml}</div>` : ""}`;
}

function factsLine(rec) {
  const parts = [];
  const artist = rec.artist_en || rec.artist;
  if (rec.src !== 0 && artist && !recordTitle(rec).startsWith(artist.split(/[,(]/)[0].trim())) parts.push(artist);
  if (rec.date) parts.push(rec.date);
  if (rec.material) parts.push(rec.material_en && rec.material_en !== rec.material ? rec.material_en : rec.material);
  if (rec.dims) parts.push(rec.dims);
  return parts.length ? `<p class="rec-facts">${esc(parts.join(" · "))}</p>` : "";
}

function originalTitle(rec) {
  if (rec.src === 0 || !rec.title_orig) return "";
  const shown = recordTitle(rec);
  const orig = rec.artist ? `${rec.artist} — ${rec.title_orig}` : rec.title_orig;
  if (shown === orig) return "";
  const note =
    rec.ai && rec.ai.pass === "record" && rec.ai.title_en
      ? "English title by AI"
      : rec.title_en_mt
        ? "English title machine-translated"
        : "";
  return `<p class="rec-orig" lang="${rec.src === 4 ? "" : "de"}"><span class="rec-orig-label">Title on the record${
    note ? `<span class="rec-orig-aside"> · ${esc(note)}</span>` : ""
  }</span> ${esc(orig)}</p>`;
}

function saleSections(rec) {
  const lotText = rec.lot_text || null;
  const s = rec.sale || {};
  const cat = [esc(s.title), s.title_en ? `<span class="rec-sub">English: ${esc(s.title_en)}</span>` : ""]
    .filter(Boolean)
    .join("");
  const rows = [
    ["Auction house", s.house_en && !s.house_en.includes(s.house) ? `${s.house_en} (${s.house})` : s.house_en || s.house],
    ["Sale", saleWhen(rec)],
    ["Catalogue", cat, true],
    ["Illustration", plateLabel(rec.plate)],
    ["Lot", rec.lot || "Not read from the plate"],
  ];
  let html = dl(rows);
  if (rec.caption) {
    html += `<p class="rec-quote" lang="de">“${esc(rec.caption)}”<span class="rec-note">Printed caption under the plate, read by OCR. Check it against the page scan.</span></p>`;
  }
  if (s.annotated) {
    html += `<p class="rec-hint">This digitised copy is an auctioneer's or dealer's working copy. Handwritten prices, buyer names or codes may appear on the page.</p>`;
  }
  let out = section("Sale", html);
  if (lotText) {
    out += section(
      "Catalogue entry",
      `<p class="rec-pre" lang="de">${esc(lotText.text)}</p><p class="rec-note">Lot ${esc(
        lotText.lot
      )}, read by OCR from page ${esc(lotText.page_label || lotText.page)} of the catalogue.</p>`
    );
  }
  return out;
}

/** The Linz or Göring record's provenance events in order, with a Munich Central Collecting Point step
 *  (from the record's collecting point number) before the first post-war event. Rows and journey-map
 *  step numbers both count these. */
export function dhmRouteSteps(rec) {
  const evs = rec.events || [];
  const ccp = (rec.ids || []).find(([k]) => /Central Collecting Point/.test(k));
  let at = -1;
  if (ccp) {
    at = evs.findIndex((e) => ["restitution", "after", "last_location", "today"].includes(e.k));
    if (at < 0) at = evs.length;
  }
  const out = [];
  evs.forEach((e, i) => {
    if (i === at) out.push({ kind: "ccp", text: "Munich Central Collecting Point", no: ccp[1] });
    out.push({ kind: e.k, text: e.value || "", ev: e });
  });
  if (ccp && at === evs.length) out.push({ kind: "ccp", text: "Munich Central Collecting Point", no: ccp[1] });
  return out;
}

function dhmSections(rec) {
  const obj = dl([
    ["Artist", rec.artist],
    ["Title", rec.title_orig],
    ["Date", rec.date],
    [
      "Medium",
      rec.material ? (rec.material_en && rec.material_en !== rec.material ? `${rec.material_en} (${rec.material})` : rec.material) : "",
    ],
    ["Size", rec.dims],
    ...(rec.ids || []).map(([k, v]) => [k, v]),
  ]);
  // Each row is a numbered step; the journey map (src/journey-map.js) places the rows that name a town.
  const events = dhmRouteSteps(rec)
    .map((st, i) => {
      if (st.kind === "ccp") {
        return `<li class="ev ev-ccp" data-stop="${i + 1}"><span class="ev-label">After the war</span><span class="ev-val"><span class="ev-stop" aria-hidden="true">${
          i + 1
        }</span>Munich Central Collecting Point<span class="ev-cat">Collecting point no. ${esc(st.no)}</span></span></li>`;
      }
      const e = st.ev;
      const val = e.value_en ? `${e.value_en}` : e.value;
      const cat = e.cat_en || e.cat;
      return `<li class="ev ev-${esc(e.k)}" data-stop="${i + 1}"><span class="ev-label">${esc(
        e.label
      )}</span><span class="ev-val"><span class="ev-stop" aria-hidden="true">${i + 1}</span>${esc(val || "—")}${
        cat ? `<span class="ev-cat">${esc(cat)}</span>` : ""
      }</span></li>`;
    })
    .join("");
  const provHtml = events
    ? `<ol class="rec-events rec-journey">${events}</ol><p class="rec-note">From the Deutsches Historisches Museum database. Names and places are given as recorded; category labels are translated. The Munich Central Collecting Point step comes from the record's collecting point number.</p>`
    : "";
  const orig = rec.prov_orig
    ? `<details class="rec-details"><summary>Provenance as written in the database (German)</summary><p class="rec-pre" lang="de">${esc(
        rec.prov_orig
      )}</p></details>`
    : "";
  return section("Object", obj) + section("Provenance", provHtml + orig);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "1939-08-20" -> "20 Aug 1939"; "1943-08-00" -> "Aug 1943"; "1943-00-00" -> "1943". Anything else as written. */
function cardDate(d) {
  const m = String(d || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return d || "";
  const [, y, mo, da] = m;
  if (mo === "00") return y;
  if (da === "00") return `${MONTHS[+mo - 1]} ${y}`;
  return `${+da} ${MONTHS[+mo - 1]} ${y}`;
}

/** The ERR card's places in order: the intake place, then each transfer place. Step numbers on the
 *  journey map count these. */
export function errPlaceSteps(rec) {
  const out = [];
  if (rec.intake) out.push({ place: rec.intake, date: rec.intake_date || "", intake: true });
  for (const m of rec.moves || []) out.push({ place: m.place || "", date: m.date || "", intake: false });
  return out;
}

/** Post-war returns to a country, in the order the Journey list shows them. The journey map draws
 *  these as a last dashed leg; their step numbers follow the place steps. */
export function errReturnSteps(rec) {
  const r = rec.restitution || {};
  const out = [];
  if (r.repatriated_fr) out.push({ country: "France", date: r.repatriation_date || "" });
  if (r.repatriated_be) out.push({ country: "Belgium", date: "" });
  if (r.repatriated_nl) out.push({ country: "the Netherlands", date: "" });
  return out;
}

function errSections(rec, ai = "") {
  const c = rec.collection || {};
  const r = rec.restitution || {};

  // Where it came from: owner, collection, and the ERR project's note on the collection (collapsed:
  // it is the same text on every record of that collection).
  const collName = c.name;
  const from = dl([
    ["Owner", rec.owner || "Not named on the card"],
    ["Collection", [collName, c.code ? `(${c.code})` : ""].filter(Boolean).join(" ")],
  ]);
  const about = c.about
    ? `<details class="rec-details"><summary>About this collection (ERR Project)</summary><p class="rec-body">${esc(c.about)}</p></details>`
    : "";
  const op = c.operation ? `<p class="rec-note">${esc(c.operation)}.</p>` : "";

  // Journey: the intake place, then each transfer place with the date the card gives after it.
  // Place steps carry a step number (data-stop) that the journey map uses.
  const steps = errPlaceSteps(rec).map((p, i) => ({
    when: cardDate(p.date) || "No date",
    what: p.place || "Place not given",
    tag: p.intake ? "intake" : "",
    stop: p.place ? i + 1 : 0,
  }));
  const after = (when, what, country = "", stop = 0) => steps.push({ when, what, tag: "", stop, country });
  errReturnSteps(rec).forEach((ret, k) =>
    after(cardDate(ret.date) || "After the war", `Returned to ${ret.country}`, ret.country, errPlaceSteps(rec).length + k + 1)
  );
  if (r.restituted && /^yes/i.test(r.restituted)) after(cardDate(r.restitution_date) || "After the war", "Restituted to the owner");
  if (r.slated_destruction) after("", `Marked for destruction: ${r.slated_destruction}`);
  const journey = steps.length
    ? `<ol class="rec-events rec-journey">${steps
        .map(
          (s) =>
            `<li class="ev"${s.stop ? ` data-stop="${s.stop}"` : ""}><span class="ev-label">${esc(s.when)}</span><span class="ev-val">${
              s.stop ? `<span class="ev-stop" aria-hidden="true">${s.stop}</span>` : ""
            }${s.country ? countryFlag(s.country) : ""}${esc(s.what)}${s.tag ? ` <span class="ev-tag">${s.tag}</span>` : ""}</span></li>`
        )
        .join("")}</ol>`
    : "";
  const comments = rec.comments
    ? `<p class="rec-body">${esc(rec.comments)}</p><p class="rec-note">Comment by the ERR Project.</p>`
    : "";

  // Card details: identifiers and fields not shown above.
  const card = dl([
    ...(rec.ids || []).map(([k, v]) => [k, v]),
    ["Category on the card", rec.medium],
    ["Signed", rec.signed],
  ]);
  const descExtra = (rec.description_orig || "")
    .split("\n")
    .filter((ln) => ln.trim() && !/^\d+(?:[.,]\d+)?\s*x\s*\d/.test(ln.trim()) && !/^sign[ée]\.?$/i.test(ln.trim()));
  const desc = descExtra.length
    ? `<details class="rec-details"><summary>Card description as transcribed</summary><p class="rec-pre">${esc(
        rec.description_orig
      )}</p>${
        rec.ai && rec.ai.translation
          ? `<p class="rec-body">${esc(rec.ai.translation)}</p><p class="rec-note">English translation by AI.</p>`
          : ""
      }</details>`
    : "";

  const sources = (rec.sources || []).length
    ? `<p class="rec-note">Archival sources: ${esc(rec.sources.join("; "))}</p>`
    : "";
  const photos = (rec.images || []).length
    ? `<details class="rec-details"><summary>Card scans and photographs (${rec.images.length})</summary><ul class="rec-photo-links">${rec.images
        .map((im, i) => {
          const kind = /koblenz/.test(im.url) ? "scan (B 323)" : /nara/.test(im.url) ? "card or negative scan" : "image";
          return `<li><a href="${esc(im.url)}" target="_blank" rel="noopener">${esc(im.source || "Image")} ${esc(kind)} ${
            i + 1
          } ↗</a></li>`;
        })
        .join("")}</ul><p class="rec-note">Opens the scan on the ERR Project site. NARA scans are usually the wartime inventory card; Bundesarchiv scans (B 323) include file slips, photo backs and photographs of the object.</p></details>`
    : "";

  const missingCard =
    rec.card === false
      ? `<p class="rec-hint">The full card could not be loaded for this record. Open the ERR record for all details.</p>`
      : "";

  return (
    missingCard +
    section("Seized from", from + about + op) +
    ai +
    section("Journey", journey + comments) +
    section("Card", card + desc + sources + photos)
  );
}

function wikiSections(rec) {
  const c = rec.collection || {};
  return section(
    "Object",
    dl([
      ["Artist", rec.artist],
      ["Date", rec.date],
      ["Description", rec.description_orig],
      ["Source", c.name],
    ])
  );
}

function aiSection(rec) {
  const ai = rec.ai;
  if (!ai || (!ai.desc && !(ai.tags || []).length)) return "";
  const tags = (ai.tags || [])
    .map((t) => `<button type="button" class="tag-chip" data-tag="${esc(t)}">${esc(t)}</button>`)
    .join("");
  if (ai.summary_by) {
    return section(
      "AI summary",
      `<p class="rec-body">${esc(ai.desc)}</p>${tags ? `<div class="tag-row">${tags}</div>` : ""}<p class="rec-note">Written by AI (${esc(
        ai.summary_by
      )}) from the record and photograph; not checked by a person.</p>`,
      "rec-ai"
    );
  }
  if (ai.pass === "record") {
    const conflicts = (ai.conflicts || []).length
      ? `<div class="rec-conflicts"><strong>Points to check</strong><ul>${ai.conflicts
          .map((x) => `<li>${esc(x)}</li>`)
          .join("")}</ul></div>`
      : "";
    return section(
      "AI summary",
      `<p class="rec-body">${esc(ai.desc)}</p>${conflicts}${tags ? `<div class="tag-row">${tags}</div>` : ""}<p class="rec-note">Written by AI (${esc(
        ai.model || "language model"
      )}) from the archival record and the photograph. Checked automatically against the record fields above, not by a person.</p>`,
      "rec-ai"
    );
  }
  if (ai.kind === "no_artwork_placeholder") return "";
  const kind = AI_KIND_LABELS[ai.kind] ? `<p class="rec-note">AI guess at object type: ${esc(AI_KIND_LABELS[ai.kind])}.</p>` : "";
  return section(
    "Image description (AI)",
    `<p class="rec-body">${esc(ai.desc)}</p>${tags ? `<div class="tag-row">${tags}</div>` : ""}${kind}<p class="rec-note">Written by AI (GPT-6 Luna) from a small thumbnail only, without the archival record. It can be wrong; rely on the record above.</p>`,
    "rec-ai"
  );
}

function imageNote(rec) {
  if (rec.image_note) return `<p class="rec-hint rec-image-note">${esc(rec.image_note)}</p>`;
  if (rec.ai && rec.ai.kind === "no_artwork_placeholder") {
    return `<p class="rec-hint rec-image-note">This scan shows a file card, slip or “no image” sheet, not the object. It is left out of visual search.</p>`;
  }
  return "";
}

/** Plain-text citation for the record. */
export function recordCitation(rec, pageUrl) {
  const today = new Date().toISOString().slice(0, 10);
  let core = "";
  if (rec.src === 0) {
    const s = rec.sale || {};
    core = `${s.house || saleHouse(rec)}, ${s.title || "auction catalogue"}${saleWhen(rec) ? ` (${saleWhen(rec)})` : ""}, ${plateLabel(
      rec.plate
    )}${rec.lot ? `, lot ${rec.lot}` : ""}. Heidelberg University Library, German Sales 1930–1945. ${rec.url}`;
  } else if (rec.src === 1 || rec.src === 2) {
    const db = rec.src === 1 ? "Datenbank zum „Sonderauftrag Linz“" : "Die Kunstsammlung Hermann Göring";
    core = `${rec.artist ? `${rec.artist}, ` : ""}${rec.title_orig}. ${(rec.ids || []).map((x) => `${x[0]} ${x[1]}`).join("; ")}. Deutsches Historisches Museum, ${db}. ${rec.url}`;
  } else if (rec.src === 3) {
    core = `${rec.artist ? `${rec.artist}, ` : ""}${rec.title_orig}. ERR inventory ${(rec.ids || [])[0]?.[1] || ""}. Cultural Plunder by the Einsatzstab Reichsleiter Rosenberg: Database of Art Objects at the Jeu de Paume. ${rec.url}`;
  } else {
    core = `${rec.title_orig}. Wikimedia Commons. ${rec.url}`;
  }
  return `${core} (accessed ${today}; found with The Wartime Art Index${pageUrl ? `, ${pageUrl}` : ""}).`;
}

export const CONTACT = "bebreen@ucsc.edu";
const SITE = "https://www.wartimeartindex.app";

/** A mailto link for reporting an error, with the record number and link filled in. */
function reportLink(rec) {
  if (rec.idx === undefined || rec.idx === null) return "";
  const subject = `Wartime Art Index: error in record ${rec.idx}`;
  const body = `Record ${rec.idx}: ${SITE}/r/${rec.idx}\n\nWhat is wrong, and what it should say (with a source if you have one):\n\n`;
  return `<a class="btn-subtle rec-report" href="mailto:${CONTACT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    body
  )}">Report an error</a>`;
}

/** Full HTML for the record rail. */
export function renderRecord(rec) {
  if (!rec) return `<p class="rec-note">Record not available.</p>`;
  let body = "";
  if (rec.src === 0) body = saleSections(rec);
  else if (rec.src === 1 || rec.src === 2) body = dhmSections(rec);
  else if (rec.src === 3) body = errSections(rec, aiSection(rec));
  else body = wikiSections(rec);

  return `<div class="rec">
    ${originalTitle(rec)}
    ${factsLine(rec)}
    ${imageNote(rec)}
    ${statusBlock(rec)}
    ${body}
    ${rec.src === 3 ? "" : aiSection(rec)}
    <div class="rec-actions">
      <button type="button" class="btn-subtle" data-action="copy-citation">Copy citation</button>
      <button type="button" class="btn-subtle" data-action="copy-link">Copy link to this record</button>
      ${reportLink(rec)}
      <span class="rec-copied" aria-live="polite"></span>
    </div>
  </div>`;
}

/** Path of the record's own page. */
export function recordPagePath(idx) {
  return `/r/${idx}`;
}
