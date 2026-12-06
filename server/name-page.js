/**
 * The page for one name, /names/<id>: a collector, dealer, auction house or agency, with every record
 * that names it. Plain HTML that reads without JavaScript; src/name-page.js adds photographs and filters.
 *
 * Shared by the Vercel function (api/name.js) and the dev server (server/vite-record-pages.js).
 *   getTemplate()   → built name.html with <!--name:head--> and <!--name:body-->
 *   getName(id)     → public/data/names/<id>.json, or null
 */

export const SOURCE_NAMES = ["Auction catalogue", "Linz", "Göring collection", "ERR", "Wikimedia Commons"];
const SOURCE_PLURAL = ["auction photographs", "Linz records", "Göring records", "ERR records", "Wikimedia images"];
export const KIND_LABELS = {
  collector: "Collector or collection",
  dealer: "Dealer",
  "auction house": "Auction house",
  agency: "Agency or agent",
  museum: "Museum",
};
const SERVER_ROWS = 60;

/** Post-war outcomes (scripts/build_postwar.py), as the Dutch NK and French MNR databases record them. */
export const OUTCOME_LABELS = {
  "nk-none": "Dutch national collection, no claim made",
  "nk-rejected": "Dutch national collection, claim rejected",
  "nk-pending": "Dutch national collection, claim pending",
  "nk-restituted": "Restituted from the Dutch national collection",
  "mnr-museum": "In a French museum, awaiting its owners (MNR)",
  "mnr-restituted": "Restituted from the French MNR list",
  "mnr-stolen": "French MNR list, recorded as stolen",
};

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export function parseNameId(raw) {
  const s = String(raw ?? "");
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) && s.length <= 80 ? s : null;
}

function pageHtml(template, { title, head, body }) {
  return template
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace("<!--name:head-->", head)
    .replace("<!--name:body-->", body);
}

/** "Named in 207 records: 150 Linz records, 57 Göring records." */
export function countSentence(d) {
  const parts = Object.entries(d.by_src)
    .sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `${n.toLocaleString("en-US")} ${n === 1 ? SOURCE_PLURAL[s].replace(/s$/, "") : SOURCE_PLURAL[s]}`);
  return `Named in ${d.count.toLocaleString("en-US")} ${d.count === 1 ? "record" : "records"}${parts.length > 1 ? `: ${parts.join(", ")}` : ` (${parts[0]})`}.`;
}

/** One row of the record list, as plain HTML. */
export function rowHtml(d, row) {
  const [idx, title, sub, src, year, roleIx, textIx, status, outcome] = row;
  const roles = roleIx.map((k) => d.roles[k][0]);
  const texts = textIx.map((k) => d.texts[k]);
  return `<li class="name-row" data-idx="${idx}">
    <a class="name-row-thumb" href="/r/${idx}" data-thumb="${idx}" tabindex="-1" aria-hidden="true"></a>
    <div class="name-row-text">
      <p class="name-row-meta"><span class="name-src">${esc(SOURCE_NAMES[src])}</span>${year ? ` · ${year}` : ""} · ${roles
        .map((r) => `<span class="name-role">${esc(r)}</span>`)
        .join(" ")}</p>
      <a class="name-row-title" href="/r/${idx}">${esc(title)}</a>
      ${sub ? `<span class="name-row-sub">${esc(sub)}</span>` : ""}
      ${texts.map((t) => `<span class="name-row-quote">${esc(t)}</span>`).join("")}
      ${status ? `<span class="name-row-status">${esc(status)}</span>` : ""}
      ${outcome && OUTCOME_LABELS[outcome] ? `<span class="name-row-outcome is-${esc(outcome)}">Today: ${esc(OUTCOME_LABELS[outcome])}</span>` : ""}
    </div>
  </li>`;
}

/** The name's picture: a Commons portrait or logo, or else a photograph of a work from its records. */
export function namePicture(d) {
  if (d.image) {
    const by = [d.image.artist, d.image.license].filter(Boolean).join(", ");
    const isLogo = d.image.kind === "logo";
    // Some pictures are of a founder or a building rather than the firm itself: say what is shown.
    const label = d.wikidata?.label || "";
    const other = label && label !== d.name && !isLogo ? label : "";
    return {
      src: d.image.large,
      alt: isLogo ? `Logo of ${d.name}` : other || d.name,
      cls: isLogo ? "is-logo" : "",
      credit: `${other ? `${esc(other)}. ` : ""}${isLogo ? "Logo" : "Picture"}: <a href="${esc(d.image.page)}" target="_blank" rel="noopener">Wikimedia Commons</a>${by ? ` (${esc(by)})` : ""}`,
    };
  }
  if (d.cover !== null && d.cover !== undefined && d.cover >= 0) {
    const row = d.records.find((r) => r[0] === d.cover);
    return {
      src: `/r/${d.cover}/image.webp`,
      alt: "",
      cls: "is-work",
      credit: `A work in these records${row ? `: <a href="/r/${d.cover}">${esc(row[1])}</a>` : ""}`,
    };
  }
  return null;
}

/** A link to the Wikidata item used for the picture, naming it when it is not the page's own name. */
function wikidataLink(d) {
  if (!d.wikidata?.qid) return "";
  const { qid, label } = d.wikidata;
  const what = label && label !== d.name ? `${esc(label)} on Wikidata` : "Wikidata";
  return `<p class="name-wd"><a href="https://www.wikidata.org/wiki/${esc(qid)}" target="_blank" rel="noopener">${what}</a></p>`;
}

export async function renderNamePage(rawId, { getTemplate, getName, siteUrl = "" }) {
  const template = await getTemplate();
  const id = parseNameId(rawId);
  const d = id ? await getName(id).catch(() => null) : null;
  if (!d) {
    return {
      status: 404,
      html: pageHtml(template, {
        title: "Name not found — The Wartime Art Index",
        head: `<meta name="robots" content="noindex" />`,
        body: `<div class="record-missing"><p class="micro-label">Not found</p><h1 class="record-title">There is no page for “${esc(
          rawId
        )}”.</h1><p><a href="/names">See all names</a> or <a href="/">search the index</a>.</p></div>`,
      }),
    };
  }

  const base = siteUrl.replace(/\/$/, "");
  const pageUrl = `${base}/names/${d.id}`;
  const kind = KIND_LABELS[d.kind] || d.kind;
  const pic = namePicture(d);
  const ogImage = d.image ? d.image.large : pic ? `${base}${pic.src}` : `${base}/og/home.jpg`;
  const desc = `${d.name}${d.place ? ` (${d.place})` : ""}: ${countSentence(d)} Provenance records from wartime auction catalogues, the Linz and Göring databases and the ERR's records of seized art.`;

  const head = [
    `<meta name="description" content="${esc(desc)}" />`,
    `<link rel="canonical" href="${esc(pageUrl)}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="The Wartime Art Index" />`,
    `<meta property="og:title" content="${esc(d.name)}" />`,
    `<meta property="og:description" content="${esc(desc)}" />`,
    `<meta property="og:url" content="${esc(pageUrl)}" />`,
    `<meta property="og:image" content="${esc(ogImage)}" />`,
    `<meta name="twitter:card" content="summary" />`,
  ].join("\n    ");

  const roles = d.roles
    .map(
      ([r, n], k) =>
        `<button type="button" class="name-filter" data-role="${k}" aria-pressed="false">${esc(r)} <span class="name-filter-n">${n.toLocaleString(
          "en-US"
        )}</span></button>`
    )
    .join("");

  const spellings = d.spellings.length
    ? `<details class="rec-details name-spellings"><summary>How the records write this name (${d.spellings.length}${
        d.spellings.length >= 40 ? "+" : ""
      })</summary><ul>${d.spellings
        .map(([t, n]) => `<li><span lang="de">${esc(t)}</span> <span class="name-filter-n">${n}</span></li>`)
        .join("")}</ul></details>`
    : "";

  const about = d.about
    .map(
      ([coll, text]) =>
        `<details class="rec-details"><summary>About the ERR collection “${esc(coll)}” (ERR Project)</summary><p class="rec-body">${esc(
          text
        )}</p></details>`
    )
    .join("");

  const outcomes = (d.outcomes || []).filter(([k]) => OUTCOME_LABELS[k]);
  const nWorks = outcomes.reduce((a, [, n]) => a + n, 0);
  const after = outcomes.length
    ? `<section class="name-outcomes" aria-label="After the war">
        <h2 class="name-sec-title">After the war</h2>
        <p class="name-outcomes-lede">${nWorks.toLocaleString("en-US")} ${nWorks === 1 ? "work" : "works"} in these records ${
          nWorks === 1 ? "has" : "have"
        } a Dutch NK or French MNR number. What the Dutch and French databases record about ${nWorks === 1 ? "it" : "them"} now:</p>
        <div class="name-outcome-list" role="group" aria-label="Post-war outcome">${outcomes
          .map(
            ([k, n]) =>
              `<button type="button" class="name-outcome is-${esc(k)}" data-outcome="${esc(k)}" aria-pressed="false"><span class="name-outcome-n">${n.toLocaleString(
                "en-US"
              )}</span><span class="name-outcome-label">${esc(OUTCOME_LABELS[k])}</span></button>`
          )
          .join("")}</div>
        <p class="name-outcomes-note">Counted by work: one work can have both a Linz and a Göring record. Select one to list its records. The numbers come from the records and were looked up in December 2026; the name may be any owner or dealer in a work's history, not the claimant. <a href="/about#today">About these numbers</a></p>
      </section>`
    : "";

  const rows = d.records.slice(0, SERVER_ROWS).map((r) => rowHtml(d, r)).join("");
  const more =
    d.records.length > SERVER_ROWS
      ? `<p class="name-more-note" id="name-more-note">Showing the first ${SERVER_ROWS} of ${d.records.length.toLocaleString("en-US")} records. The full list loads with JavaScript.</p>`
      : "";

  const body = `
      <nav class="record-crumbs" aria-label="Breadcrumb"><a href="/">The Wartime Art Index</a><span aria-hidden="true">/</span><a href="/names">Names</a><span aria-hidden="true">/</span><span>${esc(
        d.name
      )}</span></nav>
      <article class="name-page" data-id="${esc(d.id)}">
        <header class="name-head">
          <div class="name-head-top${pic ? "" : " no-pic"}">
            ${
              pic
                ? `<figure class="name-pic ${pic.cls}"><span class="name-pic-frame"><img src="${esc(pic.src)}" alt="${esc(pic.alt)}" decoding="async" /></span><figcaption>${pic.credit}</figcaption></figure>`
                : ""
            }
            <div class="name-head-text">
              <p class="micro-label">${esc(kind)}${d.place ? ` · ${esc(d.place)}` : ""}</p>
              <h1 class="record-title">${esc(d.name)}</h1>
              <p class="name-lede">${esc(countSentence(d))}</p>
              ${wikidataLink(d)}
            </div>
          </div>
          <p class="name-how">Records are gathered by matching the name, in its different spellings, in the provenance steps of the Linz and Göring records, the owner and collection on ERR cards, and the auction house of auction photographs. The list of names and spellings was drawn up by Claude (AI) and checked against the matches, not by a person: a record can be missed or wrongly included, so check the record itself. <a href="/about#names">How names are matched</a></p>
          ${spellings}
          ${about}
        </header>
        ${after}
        <section class="name-records" aria-label="Records">
          <div class="name-controls">
            <div class="name-filters" role="group" aria-label="Role">${roles}</div>
            <div class="name-tools hidden" id="name-tools">
              <label class="matches-field"><span class="micro-label">Source</span><select id="name-src"><option value="">All sources</option></select></label>
              <label class="matches-field"><span class="micro-label">Sort</span><select id="name-sort"><option value="year">Date</option><option value="title">Title</option><option value="src">Source</option></select></label>
              <label class="matches-field matches-q"><span class="micro-label">Filter</span><input id="name-q" type="search" placeholder="Artist, title, place…" autocomplete="off" /></label>
            </div>
          </div>
          <p class="matches-count" id="name-count" aria-live="polite"></p>
          <ol class="name-rows" id="name-rows">${rows}</ol>
          ${more}
          <div class="matches-more"><button type="button" class="btn-subtle hidden" id="name-more">Show more</button></div>
        </section>
      </article>`;

  return { status: 200, html: pageHtml(template, { title: `${d.name} — The Wartime Art Index`, head, body }) };
}
