/**
 * All photographs on one wall (atlas.html).
 *
 * Every item is drawn by WebGL2 as one instanced quad, textured from small sprite sheets
 * built by scripts/build_atlas.py: a 16 px sheet for the overview, then three 32 px sheets
 * for closer views on desktop. Past about 56 px per tile, the regular 180 px thumbnails are
 * laid over the tiles on screen. Re-sorting moves every tile to its new cell in an animated
 * sweep. Grouped arrangements lay out each group as its own small similarity map.
 */
import { inject } from "@vercel/analytics";
import { ThumbnailStore } from "./thumbs.js";

// Initialize Vercel Web Analytics
inject();
import { mountJourneyMap } from "./journey-map.js";
import { loadRecord, renderRecord, recordTitle, recordEyebrow, recordCitation, recordPagePath } from "./records.js";

import { DATA_BASE, dataUrl } from "./data.js";
const KEY_SIZE = 20;
const ANIM_SECONDS = 1.7; // sweep delay (up to 0.7) + per-tile move (1.0)
const HIRES_AT = 56; // css px per tile before regular thumbnails are laid over
const HIRES_MAX = 260;
const GAP_MAX = 0.07; // gap between tiles, in tile units, once tiles are large enough to show one
const gapFor = (s) => (s < 9 ? 0 : Math.min(GAP_MAX, (s - 9) / 120));

const STATUS_LABELS = {
  "": "No post-war status recorded",
  missing: "Lost or missing after 1945",
  not_restituted: "No restitution recorded",
  repatriated: "Returned to France; no restitution to the owner recorded",
  restituted: "Restituted",
  federal: "Held by the German federal government",
  federal_sold: "Sold by the German federal government",
  state: "Held by the State of Bavaria",
  unknown: "Post-war fate unknown",
  other: "Other post-war fate",
};
const STATUS_ORDER = ["missing", "not_restituted", "repatriated", "unknown", "federal", "federal_sold", "state", "other", "restituted", ""];
const SUBJECT_LABELS = {
  portrait: "Portraits",
  religious: "Religious subjects",
  mythology_history: "Mythology and history",
  genre_interior: "Genre scenes and interiors",
  landscape: "Landscapes",
  cityscape: "Townscapes and architecture",
  marine: "Marine scenes",
  animal: "Animals",
  still_life: "Still lifes",
  decorative_object: "Decorative objects",
  other: "Other or unclear",
};
const TYPE_LABELS = {
  painting: "Paintings",
  drawing_print: "Drawings and prints",
  sculpture: "Sculpture",
  furniture: "Furniture",
  ceramics_porcelain: "Ceramics and porcelain",
  silver_metalwork: "Silver and metalwork",
  textile_tapestry: "Textiles and tapestries",
  coins_medals: "Coins and medals",
  jewelry_miniature: "Jewellery and miniatures",
  decorative_other: "Other decorative objects",
  no_artwork_placeholder: "No photograph of the object",
};
const SOURCE_LABELS = ["German auction catalogues", "Sonderauftrag Linz", "Göring collection", "ERR Jeu de Paume", "Wikimedia Commons: paintings lost in the war"];

// ---------------------------------------------------------------- DOM
const $ = (id) => document.getElementById(id);
const stage = $("atlas-stage");
const canvas = $("atlas-canvas");
const labelsEl = $("atlas-labels");
const hiresEl = $("atlas-hires");
const ring = $("atlas-ring");
const tip = $("atlas-tip");
const loadingEl = $("atlas-loading");
const panel = $("atlas-panel");
const matchEl = $("atlas-match");

// The theme is applied by the inline script in <head>, before first paint.

// ---------------------------------------------------------------- state
let N = 0;
let visibleCount = 0; // N less the withdrawn items
let info = null;
let keys = null; // DataView
let titles = null; // [[title, artist], ...]
let sortMode = new URLSearchParams(location.hash.slice(1)).get("sort") || "similarity";
let layout = null; // {pos: Float32Array, cols, rows, cellMap: Int32Array, labels}
let cam = { s: 4, x: 0, y: 0 }; // css px per tile, offset in css px
let animStart = -1;
let dimFrom = null;
let dimTo = null;
let dimStart = -1;
let hoverIdx = -1;
let selectedIdx = -1;
let dirty = true;
let largeReady = false;
let simX = null;
let filtering = false;
let simY = null;
const thumbs = new ThumbnailStore(DATA_BASE);

// per-item key readers
const simCell = (i) => keys.getUint32(i * KEY_SIZE, true);
const archiveRank = (i) => keys.getUint16(i * KEY_SIZE + 4, true);
const artistRank = (i) => keys.getUint16(i * KEY_SIZE + 6, true);
const toneRank = (i) => keys.getUint16(i * KEY_SIZE + 8, true);
const hiddenOf = (i) => keys.getUint8(i * KEY_SIZE + 19) === 1;
const statusOf = (i) => info.status_codes[keys.getUint8(i * KEY_SIZE + 10)] || "";
const typeOf = (i) => {
  const t = keys.getUint8(i * KEY_SIZE + 11);
  return t === 255 ? "no_artwork_placeholder" : info.types[t] || "painting";
};
const subjectOf = (i) => info.subjects[keys.getUint8(i * KEY_SIZE + 12)] || "other";
const srcOf = (i) => keys.getUint8(i * KEY_SIZE + 13);
const yearOf = (i) => {
  const y = keys.getUint8(i * KEY_SIZE + 14);
  return y ? 1900 + y : 0;
};
const initialOf = (i) => {
  const c = keys.getUint8(i * KEY_SIZE + 15);
  return c ? String.fromCharCode(c) : "";
};

// ---------------------------------------------------------------- layouts

/** Assign item ids to the given cells so that nearby points get nearby cells (recursive bisection). */
function assignByLikeness(ids, cells, cols) {
  const out = new Map();
  const px = (i) => simX[i];
  const py = (i) => simY[i];
  const cx = (c) => c % cols;
  const cy = (c) => Math.floor(c / cols);
  const stack = [[ids, cells]];
  while (stack.length) {
    const [P, C] = stack.pop();
    if (P.length === 0) continue;
    if (P.length === 1) {
      out.set(P[0], C[0]);
      continue;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of C) {
      const x = cx(c), y = cy(c);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const byX = maxX - minX >= maxY - minY;
    const k = P.length >> 1;
    const Ps = P.slice().sort(byX ? (a, b) => px(a) - px(b) || py(a) - py(b) : (a, b) => py(a) - py(b) || px(a) - px(b));
    const Cs = C.slice().sort(byX ? (a, b) => cx(a) - cx(b) || cy(a) - cy(b) : (a, b) => cy(a) - cy(b) || cx(a) - cx(b));
    stack.push([Ps.slice(0, k), Cs.slice(0, k)]);
    stack.push([Ps.slice(k), Cs.slice(k)]);
  }
  return out;
}

/**
 * Pick the column count that shows the arrangement largest in the current viewport, allowing
 * for partly filled last rows and a label band (about 26 css px tall) above each group.
 */
function chooseLayoutSize(sizes) {
  const r = stage.getBoundingClientRect();
  const W = Math.max(200, r.width), H = Math.max(200, r.height);
  const grouped = sizes.length > 1;
  let best = { cols: 100, labelRows: 0, s: 0 };
  for (let cols = 40; cols <= 900; cols += 2) {
    let labelRows = 0;
    let s = 0;
    for (let pass = 0; pass < 3; pass++) {
      let rows = 0;
      for (const n of sizes) rows += Math.ceil(n / cols) + (grouped ? labelRows + 1 : 0);
      s = Math.min(W / cols, H / rows);
      labelRows = grouped ? Math.max(2, Math.ceil(26 / s)) : 0;
    }
    if (s > best.s) best = { cols, labelRows, s };
  }
  return best;
}

/**
 * Build a layout from groups. groups: [{label, ids, order: 'likeness' | comparator}].
 * Each group starts on a new row after a label band; within a group items fill rows.
 */
function buildGrouped(groups) {
  groups = groups.filter((g) => g.ids.length);
  const { cols, labelRows } = chooseLayoutSize(groups.map((g) => g.ids.length));
  const pos = new Float32Array(N * 2).fill(NaN);
  const labels = [];
  let row = 0;
  for (const g of groups) {
    if (!g.ids.length) continue;
    if (groups.length > 1) {
      labels.push({ x: 0, y: row, h: labelRows, text: g.label, count: g.ids.length });
      row += labelRows;
    }
    const rowsNeeded = Math.ceil(g.ids.length / cols);
    if (g.order === "likeness") {
      const cells = Array.from({ length: g.ids.length }, (_, k) => k);
      const assign = assignByLikeness(g.ids, cells, cols);
      for (const [i, c] of assign) {
        pos[i * 2] = c % cols;
        pos[i * 2 + 1] = row + Math.floor(c / cols);
      }
    } else {
      const ids = g.ids.slice().sort(g.order);
      ids.forEach((i, k) => {
        pos[i * 2] = k % cols;
        pos[i * 2 + 1] = row + Math.floor(k / cols);
      });
    }
    row += rowsNeeded + (groups.length > 1 ? 1 : 0);
  }
  const rows = row;
  const cellMap = new Int32Array(cols * rows).fill(-1);
  for (let i = 0; i < N; i++) {
    const x = pos[i * 2];
    if (Number.isNaN(x)) continue;
    cellMap[pos[i * 2 + 1] * cols + x] = i;
  }
  // Items left out of the arrangement (withdrawn) are parked far off the wall.
  for (let i = 0; i < N * 2; i++) if (Number.isNaN(pos[i])) pos[i] = -1e5;
  return { pos, cols, rows, cellMap, labels };
}

function computeLayout(mode) {
  const all = Array.from({ length: N }, (_, i) => i).filter((i) => !hiddenOf(i));
  const groupBy = (keyFn, order, labelFn, within = "likeness") => {
    const m = new Map();
    for (const i of all) {
      const k = keyFn(i);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(i);
    }
    const ks = [...m.keys()].sort((a, b) => {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || String(a).localeCompare(String(b));
    });
    return ks.map((k) => ({ label: labelFn(k), ids: m.get(k), order: within }));
  };
  switch (mode) {
    case "archive":
      return buildGrouped(
        groupBy(
          (i) => (srcOf(i) === 0 ? `0:${yearOf(i) || "?"}` : `${srcOf(i)}`),
          [],
          (k) => (k.startsWith("0:") ? `Auction catalogues · ${k.slice(2) === "?" ? "year unknown" : k.slice(2)}` : SOURCE_LABELS[+k]),
          (a, b) => archiveRank(a) - archiveRank(b)
        )
      );
    case "status":
      return buildGrouped(groupBy(statusOf, STATUS_ORDER, (k) => STATUS_LABELS[k] || k));
    case "subject":
      return buildGrouped(groupBy(subjectOf, info.subjects, (k) => SUBJECT_LABELS[k] || k));
    case "type":
      return buildGrouped(groupBy(typeOf, Object.keys(TYPE_LABELS), (k) => TYPE_LABELS[k] || k));
    case "artist":
      return buildGrouped(
        groupBy(
          (i) => (initialOf(i) ? "known" : "none"),
          ["known", "none"],
          (k) => (k === "known" ? "Artist named in the record, A–Z by surname" : "Artist not recorded"),
          (a, b) => artistRank(a) - artistRank(b)
        )
      );
    case "tone":
      return buildGrouped([{ label: "", ids: all, order: (a, b) => toneRank(a) - toneRank(b) }]);
    default:
      return buildGrouped([{ label: "", ids: all, order: "likeness" }]);
  }
}

// ---------------------------------------------------------------- WebGL

const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, premultipliedAlpha: false });

const VS = `#version 300 es
in vec2 a_corner;
in vec2 a_from;
in vec2 a_to;
in float a_idx;
in vec2 a_dim;      // from, to
uniform vec2 u_res;
uniform vec2 u_off;
uniform float u_scale;
uniform float u_t;
uniform float u_dimT;
uniform float u_gap;
uniform float u_pop;        // >1 enlarges highlighted tiles at overview scale
uniform vec2 u_smallGrid;   // cols, rows of the 16 px sheet
uniform vec2 u_layout;      // cols, rows of the current arrangement
uniform float u_largeCols;
uniform float u_perSheet;
uniform vec3 u_largeRows;
out vec2 v_uvS;
out vec2 v_uvL;
flat out int v_sheet;
out float v_alpha;
void main() {
  // sweep: tiles start moving according to where they end up, left to right
  float delay = 0.7 * clamp(a_to.x / max(u_layout.x, 1.0) * 0.75 + a_to.y / max(u_layout.y, 1.0) * 0.25, 0.0, 1.0);
  float p = clamp(u_t - delay, 0.0, 1.0);
  p = p < 0.5 ? 4.0 * p * p * p : 1.0 - pow(-2.0 * p + 2.0, 3.0) / 2.0;
  vec2 pos = mix(a_from, a_to, p);
  float hi = a_dim.y > 0.5 ? 1.0 : 0.0;
  float grow = mix(1.0, u_pop, hi) * (1.0 - 2.0 * u_gap);
  vec2 world = pos + 0.5 + (a_corner - 0.5) * grow;
  vec2 screen = world * u_scale + u_off;
  vec2 clip = screen / u_res * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, hi > 0.5 && u_pop > 1.0 ? -0.5 : 0.5, 1.0);
  float c = mod(a_idx, u_smallGrid.x);
  float r = floor(a_idx / u_smallGrid.x);
  v_uvS = (vec2(c, r) + a_corner) / u_smallGrid;
  float sheet = floor(a_idx / u_perSheet);
  float j = a_idx - sheet * u_perSheet;
  float lr = sheet < 0.5 ? u_largeRows.x : (sheet < 1.5 ? u_largeRows.y : u_largeRows.z);
  v_uvL = (vec2(mod(j, u_largeCols), floor(j / u_largeCols)) + a_corner) / vec2(u_largeCols, lr);
  v_sheet = int(sheet);
  v_alpha = mix(a_dim.x, a_dim.y, u_dimT);
}`;

const FS = `#version 300 es
precision mediump float;
in vec2 v_uvS;
in vec2 v_uvL;
flat in int v_sheet;
in float v_alpha;
uniform sampler2D u_small;
uniform sampler2D u_l0;
uniform sampler2D u_l1;
uniform sampler2D u_l2;
uniform float u_useLarge;
uniform vec3 u_bg;
out vec4 outColor;
void main() {
  vec3 c = texture(u_small, v_uvS).rgb;
  if (u_useLarge > 0.5) {
    vec3 a = texture(u_l0, v_uvL).rgb;
    vec3 b = texture(u_l1, v_uvL).rgb;
    vec3 d = texture(u_l2, v_uvL).rgb;
    c = v_sheet == 0 ? a : (v_sheet == 1 ? b : d);
  }
  outColor = vec4(mix(u_bg, c, v_alpha), 1.0);
}`;

let prog, loc, buf;
const tex = { small: null, l: [null, null, null] };

function compile(type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}

function initGL() {
  prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  loc = {};
  for (const n of ["a_corner", "a_from", "a_to", "a_idx", "a_dim"]) loc[n] = gl.getAttribLocation(prog, n);
  for (const n of ["u_pop", "u_layout", "u_res", "u_off", "u_scale", "u_t", "u_dimT", "u_gap", "u_smallGrid", "u_largeCols", "u_perSheet", "u_largeRows", "u_small", "u_l0", "u_l1", "u_l2", "u_useLarge", "u_bg"])
    loc[n] = gl.getUniformLocation(prog, n);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  buf = {};
  const corner = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corner);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(loc.a_corner);
  gl.vertexAttribPointer(loc.a_corner, 2, gl.FLOAT, false, 0, 0);
  const inst = (name, size, data) => {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(loc[name]);
    gl.vertexAttribPointer(loc[name], size, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(loc[name], 1);
    buf[name] = b;
  };
  inst("a_from", 2, new Float32Array(N * 2));
  inst("a_to", 2, new Float32Array(N * 2));
  inst("a_idx", 1, Float32Array.from({ length: N }, (_, i) => i));
  inst("a_dim", 2, new Float32Array(N * 2).fill(1));

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.uniform1i(loc.u_small, 0);
  gl.uniform1i(loc.u_l0, 1);
  gl.uniform1i(loc.u_l1, 2);
  gl.uniform1i(loc.u_l2, 3);
  const sg = info.small;
  gl.uniform2f(loc.u_smallGrid, sg.cols, Math.ceil(N / sg.cols));
  const lg = info.large;
  const lrows = lg.files.map((_, k) => Math.ceil(Math.min(lg.per_sheet, N - k * lg.per_sheet) / lg.cols));
  gl.uniform1f(loc.u_largeCols, lg.cols);
  gl.uniform1f(loc.u_perSheet, lg.per_sheet);
  gl.uniform3f(loc.u_largeRows, lrows[0] || 1, lrows[1] || 1, lrows[2] || 1);
}

function uploadTexture(unit, bitmap) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bitmap);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function bgColor() {
  const c = getComputedStyle(document.body).getPropertyValue("--atlas-bg").trim() || "#141310";
  const m = c.match(/^#([0-9a-f]{6})$/i);
  const v = m ? parseInt(m[1], 16) : 0x141310;
  return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const r = stage.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  canvas.style.width = `${r.width}px`;
  canvas.style.height = `${r.height}px`;
  dirty = true;
}

function animT(now) {
  if (animStart < 0) return ANIM_SECONDS;
  return (now - animStart) / 1000;
}

function frame(now) {
  requestAnimationFrame(frame);
  const t = animT(now);
  const animating = t < ANIM_SECONDS;
  const dimT = dimStart < 0 ? 1 : Math.min(1, (now - dimStart) / 300);
  if (!dirty && !animating && dimT >= 1) return;
  dirty = false;

  const r = stage.getBoundingClientRect();
  const dpr = canvas.width / Math.max(1, r.width);
  gl.viewport(0, 0, canvas.width, canvas.height);
  const bg = bgColor();
  gl.clearColor(bg[0], bg[1], bg[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniform3f(loc.u_bg, bg[0], bg[1], bg[2]);
  gl.uniform2f(loc.u_res, r.width, r.height);
  gl.uniform2f(loc.u_off, cam.x, cam.y);
  gl.uniform1f(loc.u_scale, cam.s);
  gl.uniform1f(loc.u_gap, gapFor(cam.s));
  // while a highlight or filter is on, matching tiles are drawn larger (and on top) until there is room to see them
  gl.uniform1f(loc.u_pop, filtering && cam.s < 12 ? Math.min(6, 12 / cam.s) : 1);
  gl.uniform1f(loc.u_t, Math.min(t, ANIM_SECONDS));
  gl.uniform1f(loc.u_dimT, dimT);
  gl.uniform1f(loc.u_useLarge, largeReady && cam.s * dpr > 18 ? 1 : 0);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N);

  if (animating) {
    labelsEl.style.opacity = String(Math.max(0, (t - ANIM_SECONDS + 0.5) / 0.5));
    hiresEl.style.opacity = "0";
  } else {
    labelsEl.style.opacity = "1";
    hiresEl.style.opacity = "1";
  }
  placeLabels();
  placeHires(animating);
  placeRing();
}

// ---------------------------------------------------------------- camera

function fit(animate = false) {
  const r = stage.getBoundingClientRect();
  const s = Math.min(r.width / layout.cols, r.height / layout.rows) * 0.97;
  const target = { s, x: (r.width - layout.cols * s) / 2, y: Math.max(8, (r.height - layout.rows * s) / 2) };
  if (animate) flyTo(target);
  else {
    cam = target;
    dirty = true;
  }
}

function fitScale() {
  const r = stage.getBoundingClientRect();
  return Math.min(r.width / layout.cols, r.height / layout.rows) * 0.97;
}

let flight = null;
function flyTo(target, ms = 700) {
  const from = { ...cam };
  const t0 = performance.now();
  flight = { from, target, t0, ms };
  const step = (now) => {
    if (!flight || flight.t0 !== t0) return;
    const p = Math.min(1, (now - t0) / ms);
    const e = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
    // zoom in log space so the motion feels even
    const s = Math.exp(Math.log(from.s) + (Math.log(target.s) - Math.log(from.s)) * e);
    cam = { s, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e };
    dirty = true;
    if (p < 1) requestAnimationFrame(step);
    else flight = null;
  };
  requestAnimationFrame(step);
}

function zoomAt(px, py, factor) {
  const s = Math.max(fitScale() * 0.6, Math.min(180, cam.s * factor));
  const k = s / cam.s;
  cam = { s, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
  flight = null;
  dirty = true;
}

function centreOn(idx, s = 96) {
  const r = stage.getBoundingClientRect();
  // when the record panel covers part of the stage (narrow windows), centre in what is left
  const covered = panel.hidden ? 0 : Math.max(0, r.right - panel.getBoundingClientRect().left);
  const w = Math.max(120, r.width - covered);
  const x = layout.pos[idx * 2] + 0.5;
  const y = layout.pos[idx * 2 + 1] + 0.5;
  flyTo({ s, x: w / 2 - x * s, y: r.height / 2 - y * s }, 900);
}

// ---------------------------------------------------------------- overlays

function placeLabels() {
  if (!layout) return;
  const r = stage.getBoundingClientRect();
  const nodes = labelsEl.children;
  layout.labels.forEach((l, k) => {
    const el = nodes[k];
    if (!el) return;
    const x = cam.x + l.x * cam.s;
    const y = cam.y + l.y * cam.s;
    const band = l.h * cam.s;
    const visible = y > -band && y < r.height && band >= 16;
    el.style.display = visible ? "" : "none";
    if (visible) {
      el.style.transform = `translate(${Math.max(8, x)}px, ${y + band - Math.min(band, 26) - 2}px)`;
      el.style.fontSize = `${Math.max(11, Math.min(15, band * 0.42))}px`;
    }
  });
}

function renderLabelNodes() {
  labelsEl.innerHTML = "";
  for (const l of layout.labels) {
    const d = document.createElement("div");
    d.className = "atlas-label";
    d.innerHTML = `<strong></strong> <span></span>`;
    d.querySelector("strong").textContent = l.text;
    d.querySelector("span").textContent = l.count.toLocaleString();
    labelsEl.appendChild(d);
  }
}

const hiresNodes = new Map(); // idx -> img
function placeHires(animating) {
  if (animating || cam.s < HIRES_AT) {
    if (hiresNodes.size && cam.s < HIRES_AT * 0.8) {
      hiresEl.innerHTML = "";
      hiresNodes.clear();
    }
    return;
  }
  const r = stage.getBoundingClientRect();
  const c0 = Math.max(0, Math.floor(-cam.x / cam.s));
  const c1 = Math.min(layout.cols - 1, Math.floor((r.width - cam.x) / cam.s));
  const r0 = Math.max(0, Math.floor(-cam.y / cam.s));
  const r1 = Math.min(layout.rows - 1, Math.floor((r.height - cam.y) / cam.s));
  const want = new Set();
  for (let y = r0; y <= r1 && want.size < HIRES_MAX; y++) {
    for (let x = c0; x <= c1 && want.size < HIRES_MAX; x++) {
      const i = layout.cellMap[y * layout.cols + x];
      if (i >= 0 && typeOf(i) !== "no_artwork_placeholder") want.add(i);
    }
  }
  for (const [i, img] of hiresNodes) {
    if (!want.has(i)) {
      img.remove();
      hiresNodes.delete(i);
    }
  }
  const gap = gapFor(cam.s);
  const inner = cam.s * (1 - 2 * gap);
  for (const i of want) {
    let img = hiresNodes.get(i);
    if (!img) {
      img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.style.opacity = "0";
      img.onload = () => (img.style.opacity = String(dimTo ? dimTo[i * 2 + 1] : 1));
      hiresNodes.set(i, img);
      hiresEl.appendChild(img);
      thumbs.getUrl(i).then((u) => {
        if (u && hiresNodes.get(i) === img) img.src = u;
      }).catch(() => {});
    }
    const x = cam.x + (layout.pos[i * 2] + gap) * cam.s;
    const y = cam.y + (layout.pos[i * 2 + 1] + gap) * cam.s;
    img.style.transform = `translate(${x}px, ${y}px)`;
    img.style.width = img.style.height = `${inner}px`;
    if (img.complete && img.src) img.style.opacity = String(dimTo ? dimTo[i * 2 + 1] : 1);
  }
}

function placeRing() {
  const i = selectedIdx >= 0 ? selectedIdx : hoverIdx;
  if (i < 0 || !layout || animT(performance.now()) < ANIM_SECONDS) {
    ring.classList.add("hidden");
    return;
  }
  const x = cam.x + layout.pos[i * 2] * cam.s;
  const y = cam.y + layout.pos[i * 2 + 1] * cam.s;
  ring.classList.remove("hidden");
  ring.style.transform = `translate(${x - 2}px, ${y - 2}px)`;
  ring.style.width = ring.style.height = `${cam.s + 4}px`;
}

// ---------------------------------------------------------------- sorting and filters

function applySort(mode, { animate = true } = {}) {
  sortMode = mode;
  document.querySelectorAll("#sort-btns .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.sort === mode));
  if (history.replaceState) history.replaceState(null, "", `#sort=${mode}`);
  const prev = layout;
  layout = computeLayout(mode);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf.a_from);
  gl.bufferData(gl.ARRAY_BUFFER, prev && animate ? prev.pos : layout.pos, gl.DYNAMIC_DRAW);
  gl.uniform2f(loc.u_layout, layout.cols, layout.rows);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf.a_to);
  gl.bufferData(gl.ARRAY_BUFFER, layout.pos, gl.DYNAMIC_DRAW);
  renderLabelNodes();
  hiresEl.innerHTML = "";
  hiresNodes.clear();
  hoverIdx = -1;
  tip.classList.add("hidden");
  animStart = animate && prev ? performance.now() : -1;
  if (selectedIdx >= 0 && prev) {
    // keep the open record in view: follow it to its new place once the tiles settle
    setTimeout(() => centreOn(selectedIdx, Math.max(cam.s, 40)), animate ? 900 : 0);
  } else {
    fit(Boolean(prev));
  }
  dirty = true;
}

const fold = (s) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
let foldedTitles = null;

function applyFilters() {
  const src = $("atlas-source").value;
  const st = $("atlas-status").value;
  const q = fold($("atlas-find").value.trim());
  const words = q ? q.split(/\s+/) : [];
  if (words.length && titles && !foldedTitles) foldedTitles = titles.map((t) => fold(`${t[0]} ${t[1]}`));
  const next = new Float32Array(N * 2);
  let shown = 0;
  filtering = Boolean(src !== "all" || st !== "any" || words.length);
  for (let i = 0; i < N; i++) {
    let ok = !hiddenOf(i);
    if (ok && src !== "all") {
      const s = srcOf(i);
      ok = src === "dhm" ? s === 1 || s === 2 : s === +src;
    }
    if (ok && st !== "any") {
      const code = statusOf(i);
      if (st === "not_restituted") ok = code === "not_restituted" || code === "repatriated";
      else if (st === "federal") ok = code === "federal" || code === "federal_sold";
      else ok = code === st;
    }
    if (ok && words.length && foldedTitles) ok = words.every((w) => foldedTitles[i].includes(w));
    const from = dimTo ? dimTo[i * 2 + 1] : 1;
    next[i * 2] = from;
    next[i * 2 + 1] = ok ? 1 : 0.1;
    if (ok) shown++;
  }
  dimTo = next;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf.a_dim);
  gl.bufferData(gl.ARRAY_BUFFER, next, gl.DYNAMIC_DRAW);
  dimStart = performance.now();
  matchEl.textContent = filtering ? `${shown.toLocaleString()} of ${visibleCount.toLocaleString()}` : "";
  for (const [i, img] of hiresNodes) img.style.opacity = String(next[i * 2 + 1]);
  dirty = true;
}

// ---------------------------------------------------------------- picking and input

function pick(clientX, clientY) {
  if (!layout || animT(performance.now()) < ANIM_SECONDS) return -1;
  const r = stage.getBoundingClientRect();
  const wx = (clientX - r.left - cam.x) / cam.s;
  const wy = (clientY - r.top - cam.y) / cam.s;
  const cx = Math.floor(wx), cy = Math.floor(wy);
  if (cx < 0 || cy < 0 || cx >= layout.cols || cy >= layout.rows) return -1;
  return layout.cellMap[cy * layout.cols + cx];
}

function describe(i) {
  const t = titles ? titles[i][0] : `Record ${i}`;
  const st = statusOf(i);
  const parts = [SOURCE_LABELS[srcOf(i)]];
  if (typeOf(i) === "no_artwork_placeholder") parts.push("no photograph of the object");
  if (srcOf(i) === 0 && yearOf(i)) parts[0] += `, ${yearOf(i)}`;
  if (st) parts.push(STATUS_LABELS[st]);
  return { t, sub: parts.join(" · ") };
}

const pointers = new Map();
let dragMoved = 0;
let pinchStart = null;

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  dragMoved = 0;
  flight = null;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchStart = { d: Math.hypot(a.x - b.x, a.y - b.y), s: cam.s };
  }
});

canvas.addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) {
    if (e.pointerType === "mouse") hover(e);
    return;
  }
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX;
  p.y = e.clientY;
  if (pointers.size === 1) {
    dragMoved += Math.abs(dx) + Math.abs(dy);
    cam.x += dx;
    cam.y += dy;
    dirty = true;
    canvas.classList.add("dragging");
    tip.classList.add("hidden");
  } else if (pointers.size === 2 && pinchStart) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const r = stage.getBoundingClientRect();
    const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
    zoomAt(mx, my, (pinchStart.s * d) / pinchStart.d / cam.s);
    cam.x += dx / 2;
    cam.y += dy / 2;
    dragMoved += 10;
  }
});

const endPointer = (e) => {
  const had = pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchStart = null;
  canvas.classList.remove("dragging");
  if (had && e.type === "pointerup" && dragMoved < 5 && pointers.size === 0) {
    const i = pick(e.clientX, e.clientY);
    if (i >= 0) openPanel(i);
  }
};
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("pointerleave", () => {
  hoverIdx = -1;
  tip.classList.add("hidden");
  dirty = true;
});

canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) * 0.5 || e.deltaMode !== 0) {
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-d * (e.ctrlKey ? 0.01 : 0.0022)));
    } else {
      cam.x -= e.deltaX;
      dirty = true;
    }
  },
  { passive: false }
);

canvas.addEventListener("dblclick", (e) => {
  const r = stage.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  const s = Math.min(180, cam.s * 2.5);
  const k = s / cam.s;
  flyTo({ s, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k }, 450);
});

function hover(e) {
  const i = pick(e.clientX, e.clientY);
  if (i !== hoverIdx) {
    hoverIdx = i;
    dirty = true;
  }
  if (i < 0) {
    tip.classList.add("hidden");
    return;
  }
  const { t, sub } = describe(i);
  tip.innerHTML = `<strong></strong><span></span>`;
  tip.querySelector("strong").textContent = t;
  tip.querySelector("span").textContent = sub;
  const r = stage.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  tip.classList.remove("hidden");
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.transform = `translate(${Math.min(r.width - w - 8, x + 14)}px, ${y + 18 + h > r.height ? y - h - 12 : y + 18}px)`;
}

$("zoom-in").addEventListener("click", () => {
  const r = stage.getBoundingClientRect();
  const s = Math.min(180, cam.s * 2);
  flyTo({ s, x: r.width / 2 - (r.width / 2 - cam.x) * (s / cam.s), y: r.height / 2 - (r.height / 2 - cam.y) * (s / cam.s) }, 400);
});
$("zoom-out").addEventListener("click", () => {
  const r = stage.getBoundingClientRect();
  const s = Math.max(fitScale() * 0.6, cam.s / 2);
  flyTo({ s, x: r.width / 2 - (r.width / 2 - cam.x) * (s / cam.s), y: r.height / 2 - (r.height / 2 - cam.y) * (s / cam.s) }, 400);
});
$("zoom-fit").addEventListener("click", () => fit(true));

document.querySelectorAll("#sort-btns .seg-btn").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.sort !== sortMode) applySort(b.dataset.sort);
  })
);
$("atlas-source").addEventListener("change", applyFilters);
$("atlas-status").addEventListener("change", applyFilters);
let findTimer = null;
$("atlas-find").addEventListener("input", () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(applyFilters, 160);
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !panel.hidden) closePanel();
});

let resizeTimer = null;
new ResizeObserver(() => resize()).observe(stage);
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => layout && applySort(sortMode, { animate: true }), 250);
});

// ---------------------------------------------------------------- record panel

let panelRec = null;
async function openPanel(i) {
  selectedIdx = i;
  dirty = true;
  panel.hidden = false;
  document.body.classList.add("panel-open");
  const { t } = describe(i);
  $("panel-eyebrow").textContent = SOURCE_LABELS[srcOf(i)].toUpperCase();
  $("panel-title").textContent = t;
  $("panel-open").href = recordPagePath(i);
  const img = $("panel-img");
  img.removeAttribute("src");
  thumbs.getUrl(i).then((u) => {
    if (u && selectedIdx === i) img.src = u;
  }).catch(() => {});
  const box = $("panel-record");
  box.innerHTML = `<p class="rec-note">Loading the archival record…</p>`;
  try {
    const rec = await loadRecord(DATA_BASE, i);
    if (selectedIdx !== i) return;
    panelRec = rec;
    $("panel-eyebrow").textContent = recordEyebrow(rec).toUpperCase();
    $("panel-title").textContent = recordTitle(rec);
    box.innerHTML = renderRecord(rec);
    mountJourneyMap(rec, $("panel-map"), box, DATA_BASE);
    box.querySelectorAll("[data-action]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const link = `${location.origin}${recordPagePath(i)}`;
        const text = btn.dataset.action === "copy-citation" ? recordCitation(panelRec, link) : link;
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = "Copied";
        } catch {
          /* clipboard blocked */
        }
      })
    );
  } catch {
    box.innerHTML = `<p class="rec-note">Could not load the full record.</p>`;
  }
}

function closePanel() {
  panel.hidden = true;
  document.body.classList.remove("panel-open");
  selectedIdx = -1;
  dirty = true;
}
$("panel-close").addEventListener("click", closePanel);
$("panel-neighbours").addEventListener("click", () => {
  const i = selectedIdx;
  if (i < 0) return;
  if (sortMode !== "similarity") applySort("similarity");
  else centreOn(i, Math.max(cam.s, 48));
});

// ---------------------------------------------------------------- boot

function loadImage(url) {
  return fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return r.blob();
    })
    .then((b) => createImageBitmap(b));
}

async function boot() {
  if (!gl) {
    loadingEl.textContent = "This page needs WebGL 2, which this browser does not provide.";
    return;
  }
  const [inf, kb] = await Promise.all([
    fetch(dataUrl("atlas.json")).then((r) => r.json()),
    fetch(dataUrl("atlas_keys.bin")).then((r) => r.arrayBuffer()),
  ]);
  info = inf;
  N = info.count;
  keys = new DataView(kb);
  simX = new Int32Array(N);
  simY = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    simX[i] = simCell(i) % info.sim.cols;
    simY[i] = Math.floor(simCell(i) / info.sim.cols);
  }
  visibleCount = 0;
  for (let i = 0; i < N; i++) if (!hiddenOf(i)) visibleCount++;
  $("atlas-count").textContent = visibleCount.toLocaleString();
  const smallP = loadImage(dataUrl(info.small.file));
  initGL();
  resize();
  const small = await smallP;
  tex.small = uploadTexture(0, small);
  // placeholder textures for the large tier until it arrives
  applySort(["similarity", "archive", "status", "subject", "type", "artist", "tone"].includes(sortMode) ? sortMode : "similarity", { animate: false });
  applyFilters();
  loadingEl.classList.add("gone");
  canvas.classList.add("ready");
  requestAnimationFrame(frame);

  fetch(dataUrl("atlas_titles.json"))
    .then((r) => r.json())
    .then((t) => {
      titles = t;
      if ($("atlas-find").value) applyFilters();
    })
    .catch(() => {});

  // 32 px sheets: desktop-class GPUs only (about 150 MB of texture memory)
  const big = gl.getParameter(gl.MAX_TEXTURE_SIZE) >= 4096 && !matchMedia("(pointer: coarse)").matches;
  if (big) {
    Promise.all(info.large.files.map((f) => loadImage(dataUrl(f))))
      .then((bitmaps) => {
        bitmaps.forEach((b, k) => (tex.l[k] = uploadTexture(1 + k, b)));
        for (let k = bitmaps.length; k < 3; k++) uploadTexture(1 + k, bitmaps[0]);
        largeReady = true;
        dirty = true;
      })
      .catch(() => {});
  }
}

boot().catch((e) => {
  loadingEl.textContent = "Could not load the wall.";
  console.error(e);
});
