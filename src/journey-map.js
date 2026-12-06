/* Journey map for ERR, Linz and Göring records: a stipple map of the towns named on the record, linked
   to the Journey (ERR) or Provenance (Linz, Göring) list. Hovering or focusing a step in the list lights its town; hovering a town lights its steps.
   A tap or click (or Enter) pins the highlight until the same step or town is chosen again.

   Solid legs join consecutive steps on the card. A dashed leg crosses a step with no town, so the
   card does not say the work went straight there. The post-war return to France, Belgium or the
   Netherlands is a dashed last leg to the country, in the colour of the record's status; a Linz or
   Göring restitution to another country is drawn the same way. A dashed leg across a step that names
   Göring, Hitler, the ERR or another agent but no town is labelled "via ...". */

import { dataUrl } from "./data.js";
import { errPlaceSteps, errReturnSteps, dhmRouteSteps } from "./records.js";

const NS = "http://www.w3.org/2000/svg";
// Below this width the record page stacks its columns, so the map moves next to the Journey list.
const NARROW = "(max-width: 860px)";
// Restitution countries as the Linz and Göring records write them.
const DE_COUNTRY = {
  Frankreich: "France", Niederlande: "the Netherlands", Belgien: "Belgium", Österreich: "Austria",
  Östereich: "Austria", Italien: "Italy", CSSR: "Czechoslovakia", Tschechoslowakei: "Czechoslovakia",
  Jugoslawien: "Yugoslavia", Polen: "Poland", Luxemburg: "Luxembourg", Ungarn: "Hungary", Schweiz: "Switzerland",
};
// Linz and Göring event kinds whose value can name a town.
const DHM_PLACE_KINDS = new Set(["prior", "delivery", "confiscation", "forced_sale", "last_location", "today"]);
/** Country a Linz or Göring restitution value names first ("Niederlande (Nederland Kunstbezit ...)"). */
const deCountry = (v) => {
  let best = null;
  for (const c of Object.keys(DE_COUNTRY)) {
    const i = v.search(new RegExp(`(^|[^\\p{L}])${c}(?![\\p{L}])`, "u"));
    if (i >= 0 && (!best || i < best[0])) best = [i, DE_COUNTRY[c]];
  }
  return best ? best[1] : null;
};

const fold = (s) =>
  String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Who moved the work at a step that names no town, as a short label, or "". */
function agentOf(text) {
  const t = fold(text).trim();
  if (/^h\.? ?g\.?$|goring|goering/.test(t)) return "Göring";
  if (/^a\.? ?h\.?$|hitler/.test(t)) return "Hitler";
  if (/devisenschutz|\bdsk\b/.test(t)) return "currency police (DSK)";
  if (/lohse/.test(t)) return "Lohse";
  if (/\bhofer\b/.test(t)) return "Hofer";
  if (/fabiani/.test(t)) return "Fabiani";
  if (/einsatzstab|^err$/.test(t)) return "the ERR";
  return "";
}

let dhmRules = null;
/** Town for a Linz or Göring event value: the earliest match in the text after the first " / ". */
function dhmTown(map, value) {
  if (!dhmRules) dhmRules = (map.dhm || []).map(([p, n]) => [new RegExp(p), n]);
  const text = fold(value.includes(" / ") ? value.slice(value.indexOf(" / ") + 3) : value);
  let best = null;
  for (const [rx, node] of dhmRules) {
    const m = rx.exec(text);
    if (m && (!best || m.index < best[0])) best = [m.index, node];
  }
  return best ? best[1] : null;
}

/** The record's steps in list order: {stop, node, unsure, ret, text}. node is a town id or null;
 *  ret is a country for a post-war return leg. */
function routeSteps(rec, map) {
  if (rec.src === 3) {
    const places = errPlaceSteps(rec);
    const out = places.map((p, i) => {
      const hit = p.place && map.places[p.place];
      return { stop: i + 1, node: hit ? hit[0] : null, unsure: Boolean(hit && hit[1]), ret: null, text: p.place };
    });
    errReturnSteps(rec).forEach((r, k) => out.push({ stop: places.length + k + 1, node: null, unsure: false, ret: r.country, text: "" }));
    return out;
  }
  if (rec.src === 1 || rec.src === 2) {
    return dhmRouteSteps(rec).map((st, i) => ({
      stop: i + 1,
      node: st.kind === "ccp" ? "munich" : DHM_PLACE_KINDS.has(st.kind) && st.text ? dhmTown(map, st.text) : null,
      unsure: st.text.includes("?"),
      ret:
        st.kind === "restitution" || (st.kind === "after" && /restitution/i.test(st.text))
          ? deCountry(`${st.text} ${st.ev?.cat || ""}`)
          : null,
      text: st.kind === "ccp" ? "" : st.text,
    }));
  }
  return [];
}

let mapPromise = null;

function loadMap(base) {
  if (!mapPromise) {
    mapPromise = fetch(dataUrl("err_map.json", base))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return mapPromise;
}

function el(tag, attrs = {}, parent = null) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

let maskBits = null;

/** Stipple dots on an offset grid `step` map units apart, wherever the land mask is set. */
function stippleDots(mask, vx, vy, vw, vh, step) {
  if (!maskBits) maskBits = Uint8Array.from(atob(mask.bits), (c) => c.charCodeAt(0));
  const { cell, cols, rows } = mask;
  const land = (x, y) => {
    const c = Math.floor(x / cell);
    const r = Math.floor(y / cell);
    if (c < 0 || r < 0 || c >= cols || r >= rows) return false;
    const i = r * cols + c;
    return (maskBits[i >> 3] >> (7 - (i & 7))) & 1;
  };
  const parts = [];
  const r0 = Math.floor(vy / step);
  for (let r = r0; r * step < vy + vh + step; r++) {
    const y = r * step;
    const off = r & 1 ? step / 2 : 0;
    for (let x = Math.floor(vx / step) * step + off; x < vx + vw + step; x += step) {
      if (land(x, y)) parts.push(`M${x.toFixed(1)} ${y.toFixed(1)}h0`);
    }
  }
  return parts.join("");
}

/** Group the record's place steps by town; towns closer than `near` map units share one marker.
 *  Post-war returns follow as their own markers (ret: true), if any town is placed. */
function stopsByTown(rec, map, near) {
  const towns = [];
  const rets = [];
  for (const st of routeSteps(rec, map)) {
    if (st.ret) {
      const r = map.returns?.[st.ret];
      if (!r) continue;
      const name = st.ret.replace(/^the /, "");
      const same = rets.find((t) => t.names[0] === name);
      if (same) {
        same.stops.push(st.stop);
        continue;
      }
      rets.push({ x: r[0], y: r[1], ids: [], names: [name], stops: [st.stop], unsure: false, ret: true, country: r[2] });
      continue;
    }
    if (!st.node || !map.nodes[st.node]) continue;
    const id = st.node;
    const [x, y, name] = map.nodes[id];
    let t = towns.find((t) => t.ids.includes(id)) || towns.find((t) => Math.hypot(t.x - x, t.y - y) < near);
    if (!t) {
      t = { x, y, ids: [], names: [], stops: [], unsure: true, ret: false };
      towns.push(t);
    }
    if (!t.ids.includes(id)) {
      t.ids.push(id);
      t.names.push(name);
    }
    t.stops.push(st.stop);
    t.unsure = t.unsure && st.unsure;
  }
  return towns.length ? towns.concat(rets) : towns;
}

const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/** Choose a label position for each town: right or left of the dot, then nudged up or down, taking the
 *  first that misses the labels already placed, the other dots and the frame edge. */
function placeLabels(towns, { vx, vy, vw, vh, u }) {
  const dots = towns.map((t) => [t.x - 6 * u, t.y - 6 * u, 12 * u, 12 * u]);
  const placed = [];
  return towns.map((t, ti) => {
    const name = t.names.join(" / ") + (t.unsure ? "?" : "");
    const nums = t.stops.join(" · ");
    const w = (Math.max(name.length * 7.2, nums.length * 6) + 4) * u;
    const h = 26 * u;
    const pref = t.x < vx + vw * 0.62 ? 1 : -1;
    const box = (side, dy) => [side > 0 ? t.x + 9 * u : t.x - 9 * u - w, t.y + dy - 11 * u, w, h];
    const fits = (b) =>
      b[0] >= vx + 2 * u &&
      b[0] + b[2] <= vx + vw - 2 * u &&
      b[1] >= vy + 2 * u &&
      b[1] + b[3] <= vy + vh - 2 * u &&
      !placed.some((p) => overlaps(b, p)) &&
      !dots.some((d, di) => di !== ti && overlaps(b, d));
    let pick = { side: pref, dy: 0 };
    search: for (const dy of [0, -15, 15, -28, 28]) {
      for (const side of [pref, -pref]) {
        if (fits(box(side, dy * u))) {
          pick = { side, dy: dy * u };
          break search;
        }
      }
    }
    const b = box(pick.side, pick.dy);
    placed.push(b);
    return { ...pick, box: b, name, nums };
  });
}

/**
 * Draw the map for rec into host and link it to the Journey rows inside rail.
 * Returns a cleanup function. Does nothing for records outside the ERR set or with no placeable town.
 */
export async function mountJourneyMap(rec, host, rail, base) {
  host.querySelector(".jmap")?.remove();
  rail.querySelector(".jmap")?.remove();
  host.dataset.jmapFor = rec ? String(rec.idx) : "";
  if (!rec || ![1, 2, 3].includes(rec.src)) return () => {};
  const map = await loadMap(base);
  if (!map || host.dataset.jmapFor !== String(rec.idx)) return () => {};
  host.querySelector(".jmap")?.remove();
  rail.querySelector(".jmap")?.remove();

  // Frame the towns on this record in a landscape box, with room for the town names at the sides.
  const pre = stopsByTown(rec, map, 0);
  // With no town to show, the step numbers in the list mean nothing, so they are hidden.
  rail.querySelector(".rec-journey")?.classList.toggle("no-map", !pre.length);
  if (!pre.length) return () => {};
  const xs = pre.map((t) => t.x);
  const ys = pre.map((t) => t.y);
  const ASPECT = 0.64;
  let vw = Math.max(280, Math.max(...xs) - Math.min(...xs) + 190);
  vw = Math.max(vw, (Math.max(...ys) - Math.min(...ys) + 110) / ASPECT);
  vw = Math.min(vw, map.w, map.h / ASPECT);
  const vh = vw * ASPECT;
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const vx = Math.max(0, Math.min(map.w - vw, cx - vw / 2));
  const vy = Math.max(0, Math.min(map.h - vh, cy - vh / 2));
  const fig = document.createElement("figure");
  fig.className = "jmap";
  const svg = el("svg", {
    viewBox: `${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`,
    role: "img",
    class: `st-${rec.status?.code || "none"}`,
  });
  fig.appendChild(svg);
  const cap = document.createElement("figcaption");
  const borders = `Borders of ${map.border_date === "1939-01-01" ? "1 January 1939" : map.border_date}.`;
  fig.appendChild(cap);

  // On narrow screens the map sits just above the Journey list, so the two can be read together.
  const mq = typeof matchMedia === "function" ? matchMedia(NARROW) : null;
  const place = () => {
    const list = rail.querySelector(".rec-journey");
    if (mq?.matches && list) list.before(fig);
    else host.appendChild(fig);
  };
  place();
  const onMq = () => {
    if (!fig.isConnected) return mq.removeEventListener("change", onMq);
    place();
  };
  mq?.addEventListener("change", onMq);

  // Linking. `pin` holds a highlight chosen by click, tap or Enter; hover shows over it and falls back to it.
  const rows = [...rail.querySelectorAll(".rec-journey li[data-stop]")];
  let st = { towns: [], order: [], nodes: [], legs: [] };
  let pin = null;
  const clearMarks = () => {
    svg.classList.remove("is-focus");
    st.nodes.forEach((n) => n.classList.remove("on"));
    st.legs.forEach((l) => l.g.classList.remove("on"));
    rows.forEach((r) => r.classList.remove("ev-on"));
  };
  const show = (stops, ti) => {
    clearMarks();
    svg.classList.add("is-focus");
    if (ti !== undefined) st.nodes[ti]?.classList.add("on");
    for (const l of st.legs) l.g.classList.toggle("on", stops.includes(l.from) || stops.includes(l.to));
    for (const r of rows) if (stops.includes(+r.dataset.stop)) r.classList.add("ev-on");
  };
  const release = () => (pin ? show(pin.stops, pin.ti) : clearMarks());
  const toggle = (key, stops, ti) => {
    pin = pin && pin.key === key ? null : { key, stops, ti };
    if (pin) show(stops, ti);
    else clearMarks();
  };
  const rowTarget = (r) => {
    const s = +r.dataset.stop;
    return st.order[s] === undefined ? null : [[s], st.order[s]];
  };
  const rowHandlers = rows.map((r) => {
    const on = () => {
      const t = rowTarget(r);
      if (t) show(...t);
    };
    const click = () => {
      const t = rowTarget(r);
      if (t) toggle(`row${r.dataset.stop}`, ...t);
    };
    const key = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        click();
      }
    };
    const h = { mouseenter: on, focus: on, mouseleave: release, blur: release, click, keydown: key };
    for (const [ev, fn] of Object.entries(h)) r.addEventListener(ev, fn);
    return [r, h];
  });
  // A click on the map away from any town lets go of the pinned highlight.
  svg.addEventListener("click", (e) => {
    if (!e.target.closest(".jmap-node") && pin) {
      pin = null;
      clearMarks();
    }
  });

  // Drawn at the width the map is shown at, so dots and type keep their size on screen; redrawn on resize.
  let drawnAt = 0;
  const draw = () => {
    const shown = svg.getBoundingClientRect().width || 440;
    if (Math.abs(shown - drawnAt) < 4) return;
    drawnAt = shown;
    st = drawMap(svg, map, rec, { vx, vy, vw, vh, u: vw / shown });
    svg.setAttribute(
      "aria-label",
      `Map of the towns on the record, with borders of January 1939: ${st.towns.map((t) => t.names.join(" / ")).join(", ")}`
    );
    rows.forEach((r) => {
      const placed = st.order[+r.dataset.stop] !== undefined;
      r.classList.toggle("ev-placed", placed);
      r.classList.toggle("ev-unplaced", !placed);
      r.title = placed ? "" : "No town given, so not on the map";
      if (placed) r.tabIndex = 0;
      else r.removeAttribute("tabindex");
    });
    st.nodes.forEach((n, ti) => {
      const stops = st.towns[ti].stops;
      const on = () => show(stops, ti);
      n.addEventListener("mouseenter", on);
      n.addEventListener("focus", on);
      n.addEventListener("mouseleave", release);
      n.addEventListener("blur", release);
      n.addEventListener("click", () => toggle(`town${ti}`, stops, ti));
      n.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle(`town${ti}`, stops, ti);
        }
      });
    });
    const gap = st.legs.some((l) => l.g.classList.contains("gap"));
    const ret = st.legs.some((l) => l.g.classList.contains("ret"));
    const why = [gap && "a step with no town given", ret && "the return after the war"].filter(Boolean).join(", or ");
    cap.textContent = why ? `${borders} Dashed lines: ${why}.` : borders;
    pin = null;
  };

  draw();
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(draw) : null;
  ro?.observe(fig);
  return () => {
    ro?.disconnect();
    mq?.removeEventListener("change", onMq);
    for (const [r, h] of rowHandlers) for (const [ev, fn] of Object.entries(h)) r.removeEventListener(ev, fn);
    fig.remove();
  };
}

/** Draw land, borders, labels, legs and towns into svg. Returns the towns and their elements. */
function drawMap(svg, map, rec, frame) {
  const { vx, vy, vw, vh, u } = frame;
  svg.replaceChildren();
  const towns = stopsByTown(rec, map, 9 * u);
  const order = []; // town index for each placed step
  towns.forEach((t, ti) => t.stops.forEach((s) => (order[s] = ti)));
  const seq = order.map((ti, s) => ({ s, ti })).filter((o) => o.ti !== undefined);
  const steps = routeSteps(rec, map);
  const labels = placeLabels(towns, frame);

  el("path", { d: stippleDots(map.mask, vx, vy, vw, vh, 4 * u), class: "jmap-land", "stroke-width": (1.5 * u).toFixed(2) }, svg);
  if (map.coast) el("path", { d: map.coast, class: "jmap-coast" }, svg);
  if (map.borders) el("path", { d: map.borders, class: "jmap-border" }, svg);
  const countryLayer = el("g", {}, svg);
  // Legs between consecutive placed steps. A leg that skips a step with no town is dashed.
  const legs = [];
  const viaBoxes = [];
  const legLayer = el("g", { class: "jmap-legs" }, svg);
  for (let i = 1; i < seq.length; i++) {
    const a = towns[seq[i - 1].ti];
    const b = towns[seq[i].ti];
    if (a === b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    const bend = Math.min(0.22 * len, 60 * u);
    // Bend to the left of travel, so a return trip draws a separate arc.
    const qx = (a.x + b.x) / 2 + (dy / len) * bend;
    const qy = (a.y + b.y) / 2 - (dx / len) * bend;
    const kind = b.ret ? " ret" : seq[i].s - seq[i - 1].s > 1 ? " gap" : "";
    const g = el("g", { class: `jmap-leg${kind}` }, legLayer);
    el("path", { d: `M${a.x} ${a.y}Q${qx} ${qy} ${b.x} ${b.y}`, class: "jmap-arc" }, g);
    // Direction chevron at the curve's midpoint.
    const mx = 0.25 * a.x + 0.5 * qx + 0.25 * b.x;
    const my = 0.25 * a.y + 0.5 * qy + 0.25 * b.y;
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const c = 3.2 * u;
    el("path", { d: `M${-c} ${-c}L${c * 0.6} 0L${-c} ${c}`, class: "jmap-chev", transform: `translate(${mx} ${my}) rotate(${ang})` }, g);
    // Name who moved it, where the skipped steps say so.
    if (kind === " gap") {
      const via = [...new Set(steps.filter((st) => st.stop > seq[i - 1].s && st.stop < seq[i].s).map((st) => agentOf(st.text)).filter(Boolean))];
      if (via.length) {
        const vt = el("text", { x: mx, y: my - 6 * u, class: "jmap-via", "font-size": (9 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, g);
        vt.textContent = `via ${via.join(", ")}`;
        const vw2 = vt.textContent.length * 3 * u;
        viaBoxes.push([mx - vw2, my - 14 * u, 2 * vw2, 10 * u]);
      }
    }
    legs.push({ g, from: seq[i - 1].s, to: seq[i].s });
  }

  // Towns, and the return markers.
  const nodeLayer = el("g", { class: "jmap-nodes" }, svg);
  const nodes = towns.map((t, ti) => {
    const L = labels[ti];
    const cls = `jmap-node${t.unsure ? " unsure" : ""}${t.ret ? " ret" : ""}`;
    const g = el("g", { class: cls, tabindex: "0", "data-town": ti }, nodeLayer);
    el("circle", { cx: t.x, cy: t.y, r: 13 * u, class: "jmap-halo" }, g);
    el("circle", { cx: t.x, cy: t.y, r: 4.5 * u, class: "jmap-dot", "stroke-width": 1.3 * u }, g);
    const lx = t.x + L.side * 10 * u;
    const anchor = L.side > 0 ? "start" : "end";
    if (L.dy) el("path", { d: `M${t.x + L.side * 4 * u} ${t.y}L${lx - L.side * 2 * u} ${t.y + L.dy - 3 * u}`, class: "jmap-leader", "stroke-width": 0.8 * u }, g);
    const name = el("text", { x: lx, y: t.y + L.dy + 1 * u, class: "jmap-name", "text-anchor": anchor, "font-size": (14 * u).toFixed(2), "stroke-width": (3.5 * u).toFixed(2) }, g);
    name.textContent = L.name;
    const nums = el("text", { x: lx, y: t.y + L.dy + 12 * u, class: "jmap-nums", "text-anchor": anchor, "font-size": (9.5 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, g);
    nums.textContent = L.nums;
    const title = el("title", {}, g);
    title.textContent = t.ret
      ? `Returned to ${t.names[0]} after the war: step ${t.stops.join(", ")}`
      : `${t.names.join(" / ")}: step ${t.stops.join(", ")}`;
    return g;
  });
  // Country names, skipping any that would cross a town label or marker, and the country a return ends in.
  const skip = new Set(towns.filter((t) => t.ret).map((t) => t.country));
  const boxes = labels.map((L) => L.box).concat(viaBoxes, towns.map((t) => [t.x - 8 * u, t.y - 8 * u, 16 * u, 16 * u]));
  for (const [text, x, y] of map.labels) {
    if (skip.has(text)) continue;
    const half = text.length * 4.2 * u;
    if (x - half < vx + 4 * u || x + half > vx + vw - 4 * u || y < vy + 10 * u || y > vy + vh - 6 * u) continue;
    if (boxes.some((b) => overlaps([x - half, y - 8 * u, 2 * half, 10 * u], b))) continue;
    const t = el("text", { x, y, class: "jmap-country", "font-size": (8 * u).toFixed(2), "letter-spacing": (2 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, countryLayer);
    t.textContent = text;
  }
  return { towns, order, nodes, legs };
}

/**
 * A map for a name's page: the towns on the journeys of all the works that name one person or collection,
 * with dot size and line width scaled by the number of records. flows = {records, towns: [[node, n]],
 * legs: [[from, to, n]]}, from scripts/build_names.py. Draws into host; does nothing with fewer than two towns.
 */
export async function mountFlowMap(host, flows, base, { maxTowns = 14, maxLegs = 24 } = {}) {
  if (!flows || flows.towns.length < 2) return;
  const map = await loadMap(base);
  if (!map) return;
  const shownTowns = flows.towns.filter(([id]) => map.nodes[id]).slice(0, maxTowns);
  if (shownTowns.length < 2) return;
  const keep = new Set(shownTowns.map(([id]) => id));
  const legsIn = flows.legs.filter(([a, b]) => keep.has(a) && keep.has(b)).slice(0, maxLegs);
  const pts = shownTowns.map(([id, n]) => {
    const [x, y, name] = map.nodes[id];
    return { id, x, y, n, names: [name], stops: [`${n.toLocaleString()} ${n === 1 ? "record" : "records"}`], unsure: false };
  });

  const xs = pts.map((t) => t.x);
  const ys = pts.map((t) => t.y);
  const ASPECT = 0.62;
  let vw = Math.max(320, Math.max(...xs) - Math.min(...xs) + 230);
  vw = Math.max(vw, (Math.max(...ys) - Math.min(...ys) + 120) / ASPECT);
  vw = Math.min(vw, map.w, map.h / ASPECT);
  const vh = vw * ASPECT;
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const vx = Math.max(0, Math.min(map.w - vw, cx - vw / 2));
  const vy = Math.max(0, Math.min(map.h - vh, cy - vh / 2));

  host.querySelector(".jmap")?.remove();
  const fig = document.createElement("figure");
  fig.className = "jmap jmap-flows";
  const svg = el("svg", { viewBox: `${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`, role: "img" });
  svg.setAttribute(
    "aria-label",
    `Map of towns on these works' journeys, with borders of January 1939: ${pts.map((t) => `${t.names[0]} (${t.n})`).join(", ")}`
  );
  fig.appendChild(svg);
  const cap = document.createElement("figcaption");
  const left = flows.towns.length - pts.length;
  cap.textContent = `Towns named on the journeys of ${flows.records.toLocaleString()} of these works, with the moves between them. Dot size and line width show the number of records. ${
    left > 0 ? `${left} less frequent ${left === 1 ? "town is" : "towns are"} left off. ` : ""
  }Borders of 1 January 1939.`;
  fig.appendChild(cap);
  host.appendChild(fig);

  const maxN = Math.max(...pts.map((t) => t.n));
  const maxL = Math.max(1, ...legsIn.map((l) => l[2]));
  let drawnAt = 0;
  const draw = () => {
    const shown = svg.getBoundingClientRect().width || 600;
    if (Math.abs(shown - drawnAt) < 4) return;
    drawnAt = shown;
    const u = vw / shown;
    svg.replaceChildren();
    el("path", { d: stippleDots(map.mask, vx, vy, vw, vh, 4 * u), class: "jmap-land", "stroke-width": (1.5 * u).toFixed(2) }, svg);
    if (map.coast) el("path", { d: map.coast, class: "jmap-coast" }, svg);
    if (map.borders) el("path", { d: map.borders, class: "jmap-border" }, svg);
    const countryLayer = el("g", {}, svg);
    const byId = Object.fromEntries(pts.map((t) => [t.id, t]));
    const legLayer = el("g", { class: "jmap-legs" }, svg);
    for (const [ia, ib, n] of legsIn.slice().reverse()) {
      const a = byId[ia];
      const b = byId[ib];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const bend = Math.min(0.22 * len, 60 * u);
      const qx = (a.x + b.x) / 2 + (dy / len) * bend;
      const qy = (a.y + b.y) / 2 - (dx / len) * bend;
      const g = el("g", { class: "jmap-leg jmap-flow" }, legLayer);
      const w = (0.7 + 3.3 * Math.sqrt(n / maxL)) * u;
      el("path", { d: `M${a.x} ${a.y}Q${qx} ${qy} ${b.x} ${b.y}`, class: "jmap-arc", style: `stroke-width:${w.toFixed(2)}` }, g);
      const mx = 0.25 * a.x + 0.5 * qx + 0.25 * b.x;
      const my = 0.25 * a.y + 0.5 * qy + 0.25 * b.y;
      const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      const c = 2.4 * u + w * 0.4;
      el("path", { d: `M${-c} ${-c}L${c * 0.6} 0L${-c} ${c}`, class: "jmap-chev", transform: `translate(${mx} ${my}) rotate(${ang})` }, g);
      const title = el("title", {}, g);
      title.textContent = `${a.names[0]} → ${b.names[0]}: ${n.toLocaleString()} ${n === 1 ? "record" : "records"}`;
    }
    // Label the larger towns; the rest keep a dot with a tooltip, so a cluster of depots stays legible.
    const top = shown < 520 ? 5 : 8;
    const labelled = pts.map((t, i) => i < top || (shown >= 520 && t.n >= maxN * 0.08));
    const labels = placeLabels(pts.map((t, i) => (labelled[i] ? t : { ...t, names: [""], stops: [] })), { vx, vy, vw, vh, u });
    const nodeLayer = el("g", { class: "jmap-nodes" }, svg);
    pts.forEach((t, ti) => {
      const L = labels[ti];
      const g = el("g", { class: "jmap-node", tabindex: "0" }, nodeLayer);
      const r = (2.5 + 7 * Math.sqrt(t.n / maxN)) * u;
      el("circle", { cx: t.x, cy: t.y, r: r + 6 * u, class: "jmap-halo" }, g);
      el("circle", { cx: t.x, cy: t.y, r, class: "jmap-dot", "stroke-width": 1.3 * u }, g);
      const lx = t.x + L.side * (r + 5 * u);
      const anchor = L.side > 0 ? "start" : "end";
      if (labelled[ti]) {
        const name = el("text", { x: lx, y: t.y + L.dy + 1 * u, class: "jmap-name", "text-anchor": anchor, "font-size": (13 * u).toFixed(2), "stroke-width": (3.5 * u).toFixed(2) }, g);
        name.textContent = t.names[0];
        const nums = el("text", { x: lx, y: t.y + L.dy + 12 * u, class: "jmap-nums", "text-anchor": anchor, "font-size": (9.5 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, g);
        nums.textContent = L.nums;
      }
      const title = el("title", {}, g);
      title.textContent = `${t.names[0]}: on the journey of ${t.n.toLocaleString()} ${t.n === 1 ? "record" : "records"}`;
    });
    const boxes = labels.filter((_, i) => labelled[i]).map((L) => L.box).concat(pts.map((t) => [t.x - 10 * u, t.y - 10 * u, 20 * u, 20 * u]));
    for (const [text, x, y] of map.labels) {
      const half = text.length * 4.2 * u;
      if (x - half < vx + 4 * u || x + half > vx + vw - 4 * u || y < vy + 10 * u || y > vy + vh - 6 * u) continue;
      if (boxes.some((b) => overlaps([x - half, y - 8 * u, 2 * half, 10 * u], b))) continue;
      const tt = el("text", { x, y, class: "jmap-country", "font-size": (8 * u).toFixed(2), "letter-spacing": (2 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, countryLayer);
      tt.textContent = text;
    }
  };
  draw();
  if (typeof ResizeObserver === "function") new ResizeObserver(draw).observe(fig);
}
