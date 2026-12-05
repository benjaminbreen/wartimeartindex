/* Journey map for ERR records: a stipple map of the towns named on the card, linked to the Journey
   list. Hovering a step in the list lights its town; hovering a town lights its steps. */

import { dataUrl } from "./data.js";
import { errPlaceSteps } from "./records.js";

const NS = "http://www.w3.org/2000/svg";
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

/** Group the record's place steps by town; towns closer than `near` map units share one marker. */
function stopsByTown(rec, map, near) {
  const towns = [];
  errPlaceSteps(rec).forEach((p, i) => {
    const hit = p.place && map.places[p.place];
    if (!hit) return;
    const [id, unsure] = hit;
    const [x, y, name] = map.nodes[id];
    let t = towns.find((t) => t.ids.includes(id)) || towns.find((t) => Math.hypot(t.x - x, t.y - y) < near);
    if (!t) {
      t = { x, y, ids: [], names: [], stops: [], unsure: true };
      towns.push(t);
    }
    if (!t.ids.includes(id)) {
      t.ids.push(id);
      t.names.push(name);
    }
    t.stops.push(i + 1);
    t.unsure = t.unsure && Boolean(unsure);
  });
  return towns;
}

/**
 * Draw the map for rec into host and link it to the Journey rows inside rail.
 * Returns a cleanup function. Does nothing for records outside the ERR set or with no placeable town.
 */
export async function mountJourneyMap(rec, host, rail, base) {
  host.querySelector(".jmap")?.remove();
  host.dataset.jmapFor = rec ? String(rec.idx) : "";
  if (!rec || rec.src !== 3) return () => {};
  const map = await loadMap(base);
  if (!map || host.dataset.jmapFor !== String(rec.idx)) return () => {};
  host.querySelector(".jmap")?.remove();

  // Frame the towns on this record in a landscape box, with room for the town names at the sides.
  const pre = stopsByTown(rec, map, 0);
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
  const svg = el("svg", { viewBox: `${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`, role: "img" });
  fig.appendChild(svg);
  host.appendChild(fig);

  // Drawn at the width the map is shown at, so dots and type keep their size on screen; redrawn on resize.
  let st = { towns: [], order: [], nodes: [], legs: [] };
  let drawnAt = 0;
  const draw = () => {
    const shown = svg.getBoundingClientRect().width || 440;
    if (Math.abs(shown - drawnAt) < 4) return;
    drawnAt = shown;
    st = drawMap(svg, map, rec, { vx, vy, vw, vh, u: vw / shown });
    svg.setAttribute(
      "aria-label",
      `Map of the towns on the card, with borders of January 1939: ${st.towns.map((t) => t.names.join(" / ")).join(", ")}`
    );
    rows.forEach((r) => {
      const placed = st.order[+r.dataset.stop] !== undefined;
      r.classList.toggle("ev-placed", placed);
      r.classList.toggle("ev-unplaced", !placed);
      r.title = placed ? "" : "No town named, so not on the map";
    });
    st.nodes.forEach((n, ti) => {
      const show = () => light(st.towns[ti].stops, ti);
      n.addEventListener("mouseenter", show);
      n.addEventListener("focus", show);
      n.addEventListener("mouseleave", clear);
      n.addEventListener("blur", clear);
    });
  };

  // Linking.
  const rows = [...rail.querySelectorAll(".rec-journey li[data-stop]")];
  const light = (stops, ti) => {
    svg.classList.add("is-focus");
    if (ti !== undefined) st.nodes[ti].classList.add("on");
    for (const l of st.legs) l.g.classList.toggle("on", stops.includes(l.from) || stops.includes(l.to));
    for (const r of rows) if (stops.includes(+r.dataset.stop)) r.classList.add("ev-on");
  };
  function clear() {
    svg.classList.remove("is-focus");
    st.nodes.forEach((n) => n.classList.remove("on"));
    st.legs.forEach((l) => l.g.classList.remove("on"));
    rows.forEach((r) => r.classList.remove("ev-on"));
  }
  const enter = (e) => {
    const s = +e.currentTarget.dataset.stop;
    if (st.order[s] !== undefined) light([s], st.order[s]);
  };
  rows.forEach((r) => {
    r.addEventListener("mouseenter", enter);
    r.addEventListener("mouseleave", clear);
  });

  draw();
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(draw) : null;
  ro?.observe(fig);
  return () => {
    ro?.disconnect();
    rows.forEach((r) => {
      r.removeEventListener("mouseenter", enter);
      r.removeEventListener("mouseleave", clear);
    });
    fig.remove();
  };
}

/** Draw land, borders, labels, legs and towns into svg. Returns the towns and their elements. */
function drawMap(svg, map, rec, { vx, vy, vw, vh, u }) {
  svg.replaceChildren();
  const towns = stopsByTown(rec, map, 9 * u);
  const order = []; // town index for each placed step
  towns.forEach((t, ti) => t.stops.forEach((s) => (order[s] = ti)));
  const seq = order.map((ti, s) => ({ s, ti })).filter((o) => o.ti !== undefined);

  el("path", { d: stippleDots(map.mask, vx, vy, vw, vh, 4 * u), class: "jmap-land", "stroke-width": (1.5 * u).toFixed(2) }, svg);
  if (map.coast) el("path", { d: map.coast, class: "jmap-coast" }, svg);
  if (map.borders) el("path", { d: map.borders, class: "jmap-border" }, svg);
  const countryLayer = el("g", {}, svg);
  // Legs between consecutive placed steps. A step with no town is skipped over.
  const legs = [];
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
    const g = el("g", { class: "jmap-leg" }, legLayer);
    el("path", { d: `M${a.x} ${a.y}Q${qx} ${qy} ${b.x} ${b.y}`, class: "jmap-arc" }, g);
    // Direction chevron at the curve's midpoint.
    const mx = 0.25 * a.x + 0.5 * qx + 0.25 * b.x;
    const my = 0.25 * a.y + 0.5 * qy + 0.25 * b.y;
    const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    const c = 3.2 * u;
    el("path", { d: `M${-c} ${-c}L${c * 0.6} 0L${-c} ${c}`, class: "jmap-chev", transform: `translate(${mx} ${my}) rotate(${ang})` }, g);
    legs.push({ g, from: seq[i - 1].s, to: seq[i].s });
  }

  // Towns.
  const nodeLayer = el("g", { class: "jmap-nodes" }, svg);
  const nodes = towns.map((t, ti) => {
    const g = el("g", { class: `jmap-node${t.unsure ? " unsure" : ""}`, tabindex: "0", "data-town": ti }, nodeLayer);
    el("circle", { cx: t.x, cy: t.y, r: 13 * u, class: "jmap-halo" }, g);
    el("circle", { cx: t.x, cy: t.y, r: 4.5 * u, class: "jmap-dot", "stroke-width": 1.3 * u }, g);
    const right = t.x < vx + vw * 0.62;
    const lx = t.x + (right ? 10 : -10) * u;
    const anchor = right ? "start" : "end";
    const name = el("text", { x: lx, y: t.y + 1 * u, class: "jmap-name", "text-anchor": anchor, "font-size": (14 * u).toFixed(2), "stroke-width": (3.5 * u).toFixed(2) }, g);
    name.textContent = t.names.join(" / ") + (t.unsure ? "?" : "");
    const nums = el("text", { x: lx, y: t.y + 12 * u, class: "jmap-nums", "text-anchor": anchor, "font-size": (9.5 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, g);
    nums.textContent = t.stops.join(" · ");
    const title = el("title", {}, g);
    title.textContent = `${t.names.join(" / ")}: step ${t.stops.join(", ")}`;
    return g;
  });
  // Country names, skipping any that would cross a town marker or its name.
  const boxes = towns.map((t) => {
    const w = (Math.max(t.names.join(" / ").length * 7.2, t.stops.join(" · ").length * 6) + 14) * u;
    const right = t.x < vx + vw * 0.62;
    return [right ? t.x - 8 * u : t.x - w, t.y - 14 * u, w + 8 * u, 32 * u];
  });
  for (const [text, x, y] of map.labels) {
    const half = text.length * 4.2 * u;
    if (x - half < vx + 4 * u || x + half > vx + vw - 4 * u || y < vy + 10 * u || y > vy + vh - 6 * u) continue;
    const hit = boxes.some(([bx, by, bw, bh]) => x + half > bx && x - half < bx + bw && y > by && y - 8 * u < by + bh);
    if (hit) continue;
    const t = el("text", { x, y, class: "jmap-country", "font-size": (8 * u).toFixed(2), "letter-spacing": (2 * u).toFixed(2), "stroke-width": (3 * u).toFixed(2) }, countryLayer);
    t.textContent = text;
  }
  return { towns, order, nodes, legs };
}
