// SPDX-License-Identifier: Apache-2.0
// Page examination.
//
// The central test is ablation. The page is painted once as a reader sees it
// and again with its text withheld. A character whose removal changes no
// pixel contributes nothing visible, so it is hidden, whatever hides it: a
// black box, a white box, a pattern, a photograph, a matching color, a
// switched-off layer or an annotation. No brightness threshold is involved.
//
// A second ablation withholds the opaque shapes themselves, which exposes
// scans, signatures and drawings that sit underneath them.
import { DPI, readArea, readPage } from "./pictures.js";

import { squash } from "./patterns.js";

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const pt = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const rectOf = (m, x0, y0, x1, y1) => {
  const p = [pt(m, x0, y0), pt(m, x1, y0), pt(m, x0, y1), pt(m, x1, y1)];
  return [Math.min(...p.map((a) => a[0])), Math.min(...p.map((a) => a[1])), Math.max(...p.map((a) => a[0])), Math.max(...p.map((a) => a[1]))];
};
const inter = (a, b) => { const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]; return r[2] > r[0] && r[3] > r[1] ? r : null; };
const area = (r) => (r ? Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]) : 0);
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const arr = (m) => (Array.isArray(m) ? m : Array.from(m));
const inside = (r, x, y) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];

const dark = (c) => { const m = /^#(..)(..)(..)/.exec(c ?? ""); return !!m && m.slice(1).every((h) => parseInt(h, 16) < 40); };   // multiplying by black gives black

const MAX_PIXELS = 12e6, MAX_LAYERS = 8;

function subpaths(data, minMax) {
  const out = [];
  let r = null;
  const add = (x, y) => { r = r ? [Math.min(r[0], x), Math.min(r[1], y), Math.max(r[2], x), Math.max(r[3], y)] : [x, y, x, y]; };
  if (data && typeof data.length === "number") {
    for (let i = 0; i < data.length;) {
      const op = data[i++];
      if (op === 0) { if (r) out.push(r); r = null; add(data[i], data[i + 1]); i += 2; }
      else if (op === 1) { add(data[i], data[i + 1]); i += 2; }
      else if (op === 2) { for (let k = 0; k < 6; k += 2) add(data[i + k], data[i + k + 1]); i += 6; }
      else if (op === 3) { for (let k = 0; k < 4; k += 2) add(data[i + k], data[i + k + 1]); i += 4; }
      else if (op !== 4) return minMax ? [arr(minMax)] : [];
    }
    if (r) out.push(r);
  }
  return out.length ? out : minMax ? [arr(minMax)] : [];
}

// Replays the operator list to learn where every character, shape and picture
// lands on the page and in which order they are painted.
export function walk(opList, OPS, base, fonts, oc) {
  const { fnArray, argsArray } = opList;
  const glyphs = [], shapes = [], images = [];
  let s = { ctm: base, clip: [-1e9, -1e9, 1e9, 1e9], ca: 1, fill: "#000000", pattern: false, clear: false, CA: 1, lw: 1, stroke: "#000000", blend: "Normal", font: null, size: 0, dir: 1, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, mode: 0 };
  let t = { m: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0 }, pendingClip = false, annot = null, maskDepth = 0;
  const stack = [], marks = [];
  const push = () => stack.push({ ...s }), pop = () => { if (stack.length) s = stack.pop(); };
  const fills = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const strokes = new Set([OPS.stroke, OPS.closeStroke]);
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask]);

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], a = argsArray[i] ?? [];
    switch (fn) {
      case OPS.save: push(); break;
      case OPS.restore: pop(); break;
      case OPS.transform: s.ctm = mul(s.ctm, arr(a)); break;
      case OPS.paintFormXObjectBegin:
        push();
        if (a[0]) s.ctm = mul(s.ctm, arr(a[0]));
        if (a[1]) s.clip = inter(s.clip, rectOf(s.ctm, ...arr(a[1]))) ?? [0, 0, 0, 0];
        break;
      case OPS.paintFormXObjectEnd: pop(); break;
      case OPS.beginGroup: push(); if (a[0]?.smask) maskDepth++; marks.push({ group: !!a[0]?.smask }); break;
      case OPS.endGroup: { pop(); const g = marks.findLastIndex((m) => "group" in m); if (g >= 0 && marks.splice(g, 1)[0].group) maskDepth--; break; }
      case OPS.beginAnnotation: {
        push();
        const [id, rect, tr, matrix] = a;
        s = { ...s, ctm: base, clip: [-1e9, -1e9, 1e9, 1e9], ca: 1, fill: "#000000", pattern: false, clear: false, CA: 1, lw: 1, stroke: "#000000", blend: "Normal", cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, mode: 0 };
        if (rect) s.clip = rectOf(base, ...arr(rect));
        if (tr) s.ctm = mul(s.ctm, arr(tr));
        if (matrix) s.ctm = mul(s.ctm, arr(matrix));
        annot = id; break;
      }
      case OPS.endAnnotation: pop(); annot = null; break;
      case OPS.setGState: for (const [k, v] of a[0] ?? []) { if (k === "ca") s.ca = v; if (k === "CA") s.CA = v; if (k === "LW") s.lw = v; if (k === "BM") s.blend = Array.isArray(v) ? v[0] : v; if (k === "Font") { s.font = v[0]; s.size = Math.abs(v[1]); s.dir = v[1] < 0 ? -1 : 1; } if (k === "SMask") s.masked = !!v; } break;
      case OPS.setFillRGBColor: s.fill = typeof a[0] === "string" ? a[0] : `#${[a[0], a[1], a[2]].map((v) => (v | 0).toString(16).padStart(2, "0")).join("")}`; s.pattern = s.clear = false; break;
      case OPS.setLineWidth: s.lw = a[0]; break;
      case OPS.setStrokeRGBColor: s.stroke = a[0]; break;
      case OPS.setFillColorN: s.pattern = true; s.clear = false; break;
      case OPS.setFillTransparent: s.clear = true; break;
      case OPS.clip: case OPS.eoClip: pendingClip = true; break;
      case OPS.shadingFill: shapes.push({ op: i, box: s.clip, color: null, kind: "shading", alpha: s.ca, annot }); break;
      case OPS.constructPath: {
        const boxes = subpaths(a[1]?.[0], a[2]).map((b) => rectOf(s.ctm, ...b));
        if (fills.has(a[0]) && !s.clear && !maskDepth && boxes.length <= 400) {
          for (const b of boxes) { const c = inter(b, s.clip); if (c) shapes.push({ op: i, box: c, color: s.pattern ? null : s.fill, kind: s.pattern ? "pattern" : "fill", alpha: s.blend === "Normal" || s.blend === "source-over" || (/^(multiply|darken)$/i.test(s.blend) && dark(s.fill) && !s.pattern) ? s.ca : Math.min(s.ca, 0.5), masked: s.masked, annot }); }
        }
        if (strokes.has(a[0]) && !maskDepth && s.CA >= 0.99 && boxes.length <= 400) {
          const half = (s.lw * Math.sqrt(Math.abs(s.ctm[0] * s.ctm[3] - s.ctm[1] * s.ctm[2]))) / 2;
          for (const b of boxes) {                          // a broad line can serve as a cover
            const flat = Math.min(b[2] - b[0], b[3] - b[1]) < 1; if (half < 2) continue;
            const wide = b[2] - b[0] >= b[3] - b[1], c = inter(flat ? (wide ? [b[0], b[1] - half, b[2], b[3] + half] : [b[0] - half, b[1], b[2] + half, b[3]]) : [b[0] - half, b[1] - half, b[2] + half, b[3] + half], s.clip);
            if (c) shapes.push({ op: i, box: c, color: s.stroke, kind: flat ? "line" : "scribble", alpha: 1, masked: s.masked, annot });
          }
        }
        if (pendingClip && boxes.length) { s.clip = inter(s.clip, boxes.reduce(union)) ?? [0, 0, 0, 0]; pendingClip = false; }
        break;
      }
      case OPS.beginMarkedContentProps: marks.push({ oc: a[0] === "OC" && oc && !oc.isVisible(a[1]) }); break;
      case OPS.beginMarkedContent: marks.push({ oc: false }); break;
      case OPS.endMarkedContent: { const g = marks.findLastIndex((m) => "oc" in m); if (g >= 0) marks.splice(g, 1); break; }
      case OPS.beginText: t = { m: [1, 0, 0, 1, 0, 0], x: 0, y: 0, lx: 0, ly: 0 }; break;
      case OPS.setCharSpacing: s.cs = a[0]; break;
      case OPS.setWordSpacing: s.ws = a[0]; break;
      case OPS.setHScale: s.hs = a[0] / 100; break;
      case OPS.setLeading: s.lead = -a[0]; break;
      case OPS.setFont: s.font = a[0]; s.size = Math.abs(a[1]); s.dir = a[1] < 0 ? -1 : 1; break;
      case OPS.setTextRenderingMode: s.mode = a[0]; break;
      case OPS.setTextRise: s.rise = a[0]; break;
      case OPS.moveText: t.x = t.lx += a[0]; t.y = t.ly += a[1]; break;
      case OPS.setLeadingMoveText: s.lead = a[1]; t.x = t.lx += a[0]; t.y = t.ly += a[1]; break;
      case OPS.setTextMatrix: t = { m: arr(a[0]?.length === 6 ? a[0] : a), x: 0, y: 0, lx: 0, ly: 0 }; break;
      case OPS.nextLine: t.x = t.lx; t.y = t.ly += s.lead; break;
      case OPS.showText: case OPS.showSpacedText: {
        const list = a[0] ?? [];
        if (!s.size || maskDepth) break;
        const font = fonts(s.font) ?? {};
        const k = s.size * (font.fontMatrix?.[0] ?? 0.001), hs = s.hs * s.dir, m = mul(s.ctm, t.m);
        let asc = Math.min(1, Math.max(0.6, font.ascent || 0.8)) * s.size, desc = Math.max(-0.35, Math.min(-0.1, font.descent || -0.2)) * s.size;
        const upright = font.vertical ? 1 : -1;
        let x = 0, tall = s.size;
        if (font.isType3Font) {                            // Type 3 fonts choose their own units
          const v = (font.fontMatrix?.[3] ?? 0.001) * s.size, bb = font.bbox;      // negative when glyphs are stored upside down
          if (bb && bb[3] - bb[1] > 0) { asc = Math.max(0, bb[3] * v, bb[1] * v); desc = Math.min(0, bb[1] * v, bb[3] * v); }
          else { const ws = list.filter((q) => q?.width).map((q) => q.width * Math.abs(v)); asc = 1.3 * (ws.reduce((p, q) => p + q, 0) / (ws.length || 1)); desc = -0.25 * asc; if (v < 0) [asc, desc] = [-desc, -asc]; }
          tall = asc - desc;
        }
        const em = Math.hypot(m[2], m[3]) * tall;
        for (let g = 0; g < list.length; g++) {
          const gl = list[g];
          if (typeof gl === "number") { x += (upright * gl * s.size) / 1000; continue; }
          if (!gl) continue;
          const sp = ((gl.isSpace ? s.ws : 0) + s.cs) * s.dir;
          let w, box;
          if (font.vertical) {
            const vm = gl.vmetric ?? [-gl.width, gl.width / 2, 880];
            w = -vm[0] * k - sp;
            box = rectOf(m, t.x - vm[1] * k, t.y + x - Math.abs(vm[0]) * k, t.x + vm[1] * k, t.y + x);
            glyphs.push({ op: i, g, ch: gl.unicode ?? "", box, em, base: pt(m, t.x, t.y + x), adv: (w * 1000) / s.size, mode: s.mode & 3, layerOff: marks.some((q) => q.oc), clip: s.clip, fill: s.fill, font: font.name ?? s.font, annot, space: !!gl.isSpace });
            x += w; continue;
          }
          w = gl.width * k + sp;
          const x0 = t.x + x * hs, x1 = t.x + (x + gl.width * k) * hs;
          box = rectOf(m, x0, t.y + s.rise + desc, x1, t.y + s.rise + asc);
          glyphs.push({ op: i, g, ch: gl.unicode ?? "", box, em, base: pt(m, x0, t.y + s.rise), end: pt(m, x1, t.y + s.rise), adv: (-w * 1000) / s.size, mode: s.mode & 3, layerOff: marks.some((q) => q.oc), clip: s.clip, fill: s.fill, font: font.name ?? s.font, annot, space: !!gl.isSpace || /^\s*$/.test(gl.unicode ?? "") });
          x += w;
        }
        if (font.vertical) t.y += x; else t.x += x * hs;
        break;
      }
      default:
        if (imageOps.has(fn)) {
          if (fn === OPS.paintImageXObjectRepeat || fn === OPS.paintImageMaskXObjectRepeat || fn === OPS.paintInlineImageXObjectGroup || fn === OPS.paintImageMaskXObjectGroup) { images.push({ op: i, box: s.clip, full: s.clip, alpha: s.ca, group: true, annot }); break; }
          const full = rectOf(s.ctm, 0, 0, 1, 1), vis = inter(full, s.clip);
          const mask = fn === OPS.paintImageMaskXObject || fn === OPS.paintSolidColorImageMask;
          if (vis) images.push({ op: i, box: vis, full, alpha: s.ca, mask, masked: s.masked, annot, id: typeof a[0] === "string" ? a[0] : null });
        }
    }
  }
  return { glyphs, shapes, images };
}

export class Pixels {
  constructor(data, w, h) { this.d = data; this.w = w; this.h = h; }
  clip(r, inset = 0) { const x0 = Math.max(0, Math.ceil(r[0] + inset)), y0 = Math.max(0, Math.ceil(r[1] + inset)), x1 = Math.min(this.w, Math.floor(r[2] - inset)), y1 = Math.min(this.h, Math.floor(r[3] - inset)); return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null; }
  changed(other, r, tol = 10) {
    const c = this.clip(r); if (!c) return { n: 0, area: 0 };
    let n = 0; const a = this.d, b = other.d;
    for (let y = c[1]; y < c[3]; y++) for (let x = c[0], i = (y * this.w + x) * 4; x < c[2]; x++, i += 4) if (Math.abs(a[i] - b[i]) > tol || Math.abs(a[i + 1] - b[i + 1]) > tol || Math.abs(a[i + 2] - b[i + 2]) > tol) n++;
    return { n, area: (c[2] - c[0]) * (c[3] - c[1]) };
  }
  stats(r, inset = 0) {
    const c = this.clip(r, inset) ?? this.clip(r); if (!c) return null;
    let n = 0, sl = 0, sq = 0, dark = 0; const rgb = [0, 0, 0], d = this.d;
    for (let y = c[1]; y < c[3]; y++) for (let x = c[0], i = (y * this.w + x) * 4; x < c[2]; x++, i += 4) {
      const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      n++; sl += l; sq += l * l; if (l < 70) dark++; rgb[0] += d[i]; rgb[1] += d[i + 1]; rgb[2] += d[i + 2];
    }
    const mean = sl / n;
    return { mean, std: Math.sqrt(Math.max(0, sq / n - mean * mean)), dark: dark / n, rgb: rgb.map((v) => Math.round(v / n)) };
  }
  // Detail left after removing anything constant along a row or a column, so
  // that ruled lines and grid lines do not count as content.
  detail(r, inset = 2) {
    const c = this.clip(r, inset); if (!c) return { std: 0, frac: 0 };
    const W = c[2] - c[0], H = c[3] - c[1]; if (W < 4 || H < 4) return { std: 0, frac: 0 };
    const L = new Float32Array(W * H), row = new Float32Array(H), col = new Float32Array(W); let all = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((y + c[1]) * this.w + x + c[0]) * 4, l = 0.299 * this.d[i] + 0.587 * this.d[i + 1] + 0.114 * this.d[i + 2]; L[y * W + x] = l; row[y] += l; col[x] += l; all += l; }
    all /= W * H; let sq = 0, n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const e = L[y * W + x] - row[y] / W - col[x] / H + all; sq += e * e; if (Math.abs(e) > 24) n++; }
    return { std: Math.sqrt(sq / (W * H)), frac: n / (W * H) };
  }
}

export function describe(st) {
  if (!st) return "an area outside the page";
  if (st.std > 9) return "a pattern or picture";
  const [r, g, b] = st.rgb, spread = Math.max(r, g, b) - Math.min(r, g, b);
  if (spread > 40) return "a colored shape";
  return st.mean < 60 ? "a black shape" : st.mean > 235 ? "a white shape" : "a gray shape";
}

// Joins characters into lines in painting order.
export function runs(list) {
  const out = [];
  let cur = null;
  for (const g of list) {
    const p = cur?.last;
    if (p) {
      const dx = g.base[0] - (p.end ?? p.base)[0], dy = g.base[1] - (p.end ?? p.base)[1];
      const ux = p.end ? p.end[0] - p.base[0] : 1, uy = p.end ? p.end[1] - p.base[1] : 0, n = Math.hypot(ux, uy) || 1;
      const along = n > 0.01 ? (dx * ux + dy * uy) / n : dx, across = n > 0.01 ? Math.abs(dx * uy - dy * ux) / n : Math.abs(dy), em = Math.max(p.em, 1);
      if (across > em * 0.45 || along > em * 1.6 || along < -em * 0.9 || g.annot !== p.annot) cur = null;
      else if (along > em * 0.2 && !cur.text.endsWith(" ") && !g.space) cur.text += " ";
    }
    if (!cur) { cur = { text: "", box: g.box, glyphs: [], op0: g.op }; out.push(cur); }
    cur.text += g.ch || "\ufffd"; cur.box = union(cur.box, g.box); cur.glyphs.push(g); cur.last = g;
  }
  for (const r of out) { r.text = r.text.replace(/\s+/g, " ").trim(); }
  return out.filter((r) => r.text);
}

// Overlapping characters are placed in different layers, so each layer can be
// withheld on its own and every changed pixel has one possible source.
export function layerise(glyphs) {
  const cell = 24, grid = new Map(); let max = 0;
  for (const g of glyphs) {
    if (g.space) { g.layer = 0; continue; }
    const used = new Set(), near = new Set(), keys = [];
    for (let x = Math.floor(g.box[0] / cell); x <= Math.floor(g.box[2] / cell) && keys.length < 400; x++) for (let y = Math.floor(g.box[1] / cell); y <= Math.floor(g.box[3] / cell) && keys.length < 400; y++) keys.push(`${x},${y}`);
    for (const k of keys) for (const o of grid.get(k) ?? []) near.add(o);
    for (const o of near) { if (o.op === g.op) continue; const v = area(inter(o.box, g.box)); if (v > 0.12 * Math.min(area(o.box), area(g.box))) { used.add(o.layer); (g.over ??= []).push(o); (o.over ??= []).push(g); } }
    let l = 0; while (used.has(l) && l < MAX_LAYERS - 1) l++;
    g.layer = l; max = Math.max(max, l);
    for (const k of keys) { if (!grid.has(k)) grid.set(k, []); grid.get(k).push(g); }
  }
  return max + 1;
}

const level = (g) => g.end && Math.abs(g.end[1] - g.base[1]) < 0.5;

function words(glyphs) {
  const out = []; let cur = null, prev = null;
  for (const g of glyphs) {
    if (g.space) { cur = null; prev = null; continue; }
    if (prev && level(g) && g.base[0] - prev.end[0] > g.em * 0.2) cur = null;
    if (!cur) out.push(cur = { text: "", box: g.box });
    cur.text += g.ch; cur.box = union(cur.box, g.box); prev = level(g) ? g : null;
  }
  return out;
}

// Joins runs that share a line, so that a label and its value are read
// together even when a wide gap separates them.
function rows(list) {
  const out = [], mid = (r) => (r.box[1] + r.box[3]) / 2;
  for (const r of [...list].sort((a, b) => mid(a) - mid(b))) {
    const g = r.glyphs.find((q) => !q.space), last = out.at(-1);
    if (g && level(g) && last?.flat && Math.abs(mid(last.parts.at(-1)) - mid(r)) < g.em * 0.35) last.parts.push(r);
    else out.push({ flat: !!(g && level(g)), parts: [r] });
  }
  return out.map(({ parts }) => { parts.sort((a, b) => a.box[0] - b.box[0]); return { text: parts.map((r) => r.text).join(" "), box: parts.map((r) => r.box).reduce(union), glyphs: parts.flatMap((r) => r.glyphs), parts }; });
}

// Boxes around each occurrence of a term inside one run of characters.
function locate(glyphs, term) {
  const chars = [], t = squash(term), out = [];
  for (const g of glyphs) for (const c of squash(g.ch)) chars.push([c, g]);
  if (!t) return out;
  const s = chars.map((c) => c[0]).join("");
  for (let i = s.indexOf(t); i >= 0; i = s.indexOf(t, i + t.length)) {
    const own = chars.slice(i, i + t.length).map((c) => c[1]);
    if (t.length < 6 && !/^\d+$/.test(t)) { const a = glyphs[glyphs.indexOf(own[0]) - 1], z = glyphs[glyphs.indexOf(own.at(-1)) + 1]; if ([a, z].some((g) => g && /[\p{L}\p{N}]/u.test(g.ch) && Math.abs(g.box[1] - own[0].box[1]) < g.em * 0.5 && Math.min(Math.abs(g.box[2] - own[0].box[0]), Math.abs(g.box[0] - own.at(-1).box[2])) < g.em * 0.15)) continue; }
    // Signs such as "(" or "$" belong to the value when the term includes them.
    for (const [edge, step, signs] of [[own[0], -1, [...term.trim().match(/^[^\p{L}\p{N}]*/u)[0].replace(/\s/g, "")].reverse()], [own.at(-1), 1, [...term.trim().match(/[^\p{L}\p{N}]*$/u)[0].replace(/\s/g, "")]]]) {
      let k = glyphs.indexOf(edge); for (const c of signs) { const g = glyphs[k += step]; if (g?.ch !== c) break; own.push(g); }
    }
    out.push(own.map((g) => g.box).reduce(union));
  }
  return out;
}

export async function openPage(page, pdfjs, canvasFactory, { scale = 2, ocConfig } = {}) {
  const raw = page.getViewport({ scale: 1 });
  scale = Math.min(scale, Math.sqrt(MAX_PIXELS / Math.max(1, raw.width * raw.height)));
  const viewport = page.getViewport({ scale }), OPS = pdfjs.OPS;
  const w = Math.max(1, Math.ceil(viewport.width)), h = Math.max(1, Math.ceil(viewport.height));
  const paint = async (operationsFilter, after) => {
    const canvas = canvasFactory(w, h), ctx = canvas.getContext("2d", { willReadFrequently: true });
    await page.render({ canvasContext: ctx, canvas: null, viewport, intent: "display", annotationMode: pdfjs.AnnotationMode.ENABLE, ...(ocConfig ? { optionalContentConfigPromise: Promise.resolve(ocConfig) } : {}), operationsFilter }).promise;
    after?.();
    return { canvas, ctx, px: new Pixels(ctx.getImageData(0, 0, w, h).data, w, h) };
  };
  return { page, pdfjs, canvasFactory, viewport, scale, w, h, OPS, paint };
}

const isText = (OPS, fn) => fn === OPS.showText || fn === OPS.showSpacedText;

// Withholds selected characters while keeping the pen position they would
// have produced, so that everything after them stays where it was.
export function withhold(OPS, glyphs) {
  const byOp = new Map();
  for (const g of glyphs) { if (!byOp.has(g.op)) byOp.set(g.op, new Map()); byOp.get(g.op).set(g.g, g.adv); }
  const touched = new Map();
  return {
    filter: (i, list) => {
      if (byOp.has(i) && isText(OPS, list.fnArray[i]) && !touched.has(i)) {
        const old = list.argsArray[i], m = byOp.get(i);
        touched.set(i, [list, old]);
        list.argsArray[i] = [old[0].map((x, k) => (m.has(k) ? m.get(k) : x)), ...old.slice(1)];
      }
      return true;
    },
    undo: () => { for (const [i, [list, old]] of touched) list.argsArray[i] = old; },
  };
}

export async function examinePage(view, { annotations = [], redactQuads = [] } = {}) {
  const { page, OPS, paint, w, h, viewport } = view, pageBox = [0, 0, w, h], notes = [];
  // The list must come from the painter itself: getOperatorList() returns a
  // differently optimized one whose positions do not line up.
  let opList = { fnArray: [], argsArray: [] };
  const seen = await paint((i, l) => { opList = l; return true; });
  const fonts = (id) => { try { return page.commonObjs.has(id) ? page.commonObjs.get(id) : null; } catch { return null; } };
  const model = walk(opList, OPS, viewport.transform, fonts, view.oc);
  const { glyphs, shapes, images } = model;
  const px = 72 / 72 * view.scale;                     // canvas pixels per point

  // 1. Which characters are visible?
  let noText = seen;
  if (glyphs.length) {
    noText = await paint((i, l) => !isText(OPS, l.fnArray[i]));
    const layers = layerise(glyphs);
    const diffs = [];
    if (layers === 1) diffs.push(noText);
    else for (let l = 0; l < layers; l++) { const wh = withhold(OPS, glyphs.filter((g) => g.layer === l)); try { diffs.push(await paint(wh.filter)); } finally { wh.undo(); } }
    for (const g of glyphs) {
      if (g.space) continue;
      const inset = Math.min((g.box[2] - g.box[0]) * 0.14, 3), r = [g.box[0] + inset, g.box[1], g.box[2] - inset, g.box[3]];
      const hit = (p) => { const c = seen.px.changed(p.px, r); return c.n >= Math.max(2, c.area * 0.02); };
      g.visible = hit(diffs[g.layer] ?? noText);
      // The same letter struck twice in one place hides itself from a single-layer test.
      if (!g.visible && g.over?.some((o) => o.ch === g.ch) && hit(noText)) g.visible = true;
      g.outside = !inter(g.box, pageBox) || !inside(pageBox, (g.box[0] + g.box[2]) / 2, (g.box[1] + g.box[3]) / 2);
      if (g.visible && g.em / view.scale < 1.2) g.visible = false, g.tiny = true;
    }
    for (let i = 0; i < glyphs.length; i++) {           // punctuation and spaces follow their neighbours
      const g = glyphs[i];
      if (g.space || (!g.visible && !/[\p{L}\p{N}]/u.test(g.ch))) {
        const prev = glyphs.slice(Math.max(0, i - 3), i).reverse().find((q) => q.op === g.op && /[\p{L}\p{N}]/u.test(q.ch)), next = glyphs.slice(i + 1, i + 4).find((q) => q.op === g.op && /[\p{L}\p{N}]/u.test(q.ch));
        if (g.space) g.visible = prev || next ? !!(prev?.visible ?? true) && !!(next?.visible ?? true) : true;
        else if ((prev?.visible ?? true) && (next?.visible ?? true) && (prev || next)) g.visible = true;
        g.outside ??= (prev ?? next)?.outside;
      }
    }
  }

  // 2. Why is each hidden character hidden?
  const opaque = [...shapes.filter((c) => c.alpha >= 0.99 && !c.masked), ...images.filter((c) => c.alpha >= 0.99 && !c.group && !c.mask).map((c) => ({ ...c, kind: "image" }))].sort((a, b) => a.op - b.op);
  const cause = (g) => {
    if (g.layerOff) return { why: "layer" };
    if (g.outside) return { why: "outside" };
    const cx = (g.box[0] + g.box[2]) / 2, cy = (g.box[1] + g.box[3]) / 2;
    let cover = null;
    for (const c of opaque) if (c.op > g.op && inside(c.box, cx, cy)) cover = c;
    if (cover && !(g.mode === 3 && cover.kind === "image" && area(cover.box) > 0.5 * w * h)) return { why: "cover", cover };
    if (g.mode === 3) return { why: "invisible", cover };
    if (!inside(g.clip, cx, cy)) return { why: "clipped" };
    return { why: g.tiny ? "tiny" : "color" };
  };
  // A letter whose edge peeks out between fully covered ones belongs with them.
  for (let i = 1; i < glyphs.length - 1; i++) {
    const g = glyphs[i]; if (!g.visible || g.space) continue;
    const near = (d) => { for (let k = 1; k <= 3; k++) { const q = glyphs[i + d * k]; if (!q || q.op !== g.op) return null; if (!q.visible && !q.space) return q; } return null; };
    const a = near(-1), z = near(1); if (!a || !z) continue;
    const c = cause(g).cover; if (c && cause(a).cover === c && cause(z).cover === c) g.visible = false;
  }
  const hidden = glyphs.filter((g) => !g.visible);
  for (const g of hidden) Object.assign(g, cause(g));
  const groups = new Map();
  for (const g of hidden) { const k = g.why + (g.cover ? `:${g.cover.kind === "image" ? "image" : g.cover.annot ?? "shape"}` : ""); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(g); }

  const findings = [], scanLayer = []; let ocrChars = 0;
  const toPdf = (r) => { const p = viewport.convertToPdfPoint(r[0], r[1]), q = viewport.convertToPdfPoint(r[2], r[3]); return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])].map((v) => +v.toFixed(1)); };
  const norm = (r) => { const c = inter(r, pageBox) ?? r; return [c[0] / w, c[1] / h, c[2] / w, c[3] / h]; };
  for (const list of groups.values()) for (const run of runs(list)) {
    if (!/[\p{L}\p{N}]/u.test(run.text)) continue;
    const alnum = run.text.replace(/[^\p{L}\p{N}]/gu, "");
    const g0 = run.glyphs.find((g) => !g.space) ?? run.glyphs[0], st = seen.px.stats(run.box), ns = noText.px.stats(run.box);
    const scanLike = images.some((im) => area(inter(im.box, pageBox)) > 0.45 * w * h);
    const isOcr = scanLike && (g0.why === "invisible" || (g0.why === "cover" && g0.cover.kind === "image" && area(g0.cover.box) > 0.45 * w * h));
    if (isOcr) {
      const solid = st && (st.dark > 0.85 || st.std < 4);
      if (!solid) { ocrChars += alnum.length; scanLayer.push(run.text); continue; }
      if (alnum.length < 3) continue;
      findings.push({ check: "covered-text", level: st.mean < 128 ? "exposed" : "review", why: "ocr", surface: describe(st), run, box: run.box });
      continue;
    }
    if (g0.why === "color" && alnum.length < (ns && ns.mean < 90 ? 2 : 3)) continue;   // short words matter under black, not on blank paper
    if (/^YVer\d\w*$/.test(alnum)) continue;                                       // marker that Acrobat signatures leave behind
    if (alnum.length === 1 && g0.why !== "cover") continue;
    if (/^(.)\1*$/.test(alnum) && alnum.length > 2) { notes.push("filler"); continue; }        // XXXX placed under a box on purpose
    if (/^(redacted|redaction|privileged?|confidential|sealed|namesredacted|nameredacted)+$/i.test(alnum)) continue;
    const check = { layer: "hidden-layer-text", outside: "off-page-text" }[g0.why] ?? "covered-text";
    const level = ["outside", "tiny", "clipped", "invisible"].includes(g0.why) ? "review" : "exposed";
    const seenAs = g0.cover ? noText.px.stats(inter(run.box, g0.cover.box) ?? run.box, 1.5 * px) : ns;
    findings.push({ check, level, why: g0.why, cover: g0.cover, surface: g0.why === "cover" ? (g0.cover.annot ? `an annotation drawn as ${describe(seenAs)}`  : g0.cover.kind === "image" ? "a picture" : describe(seenAs)) : describe(ns), run, box: g0.cover && area(g0.cover.box) < 0.4 * w * h ? inter(g0.cover.box, pageBox) ?? run.box : run.box });
  }

  // The same words hidden many times over are a stamped label rather than a secret.
  const same = new Map();
  for (const f of findings) { const k = `${f.why}|${f.run.text}`; if (!same.has(k)) same.set(k, []); same.get(k).push(f); }
  for (const list of same.values()) if (list.length >= 3) {
    const [first, ...rest] = list;
    first.repeats = list.length; first.level = "review"; first.boxes = list.map((f) => f.box);
    for (const f of rest) findings.splice(findings.indexOf(f), 1);
  }

  // Recognition works on a sharper painting that leaves out the page's own text.
  let finer = null;
  const sharp = async (drop) => { finer ??= await openPage(page, view.pdfjs, view.canvasFactory, { scale: DPI / 72, ocConfig: view.oc }); return finer.paint((i, l) => !drop?.has(i) && !isText(OPS, l.fnArray[i])); };

  // 3. Is anything other than text underneath an opaque shape?
  const minW = 6 * px, minH = 4 * px;
  const candidates = opaque.filter((c) => { const b = inter(c.box, pageBox); return b && b[2] - b[0] >= minW && b[3] - b[1] >= minH && area(b) < 0.6 * w * h && (c.kind !== "image" || (seen.px.stats(b, 2)?.std ?? 99) < 3); });
  const beneath = candidates.filter((c) => c.kind !== "scribble" && (images.some((im) => im.op < c.op && im.op !== c.op && area(inter(im.box, c.box)) > 0.2 * area(c.box)) || opList.fnArray.some((fn, i) => i < c.op && fn === OPS.constructPath && i !== c.op) || c.annot));
  let lifted = null;
  if (beneath.length > 3000) notes.push("too-many-shapes");
  else if (beneath.length) {
    const drop = new Set(beneath.map((c) => c.op));
    lifted = await paint((i, l) => !drop.has(i) && !isText(OPS, l.fnArray[i]));
    const done = [];
    for (const c of beneath) {
      const b = inter(c.box, pageBox), top = noText.px.stats(b, 2 * px / 2);
      if (!top || (top.std > 4 && c.kind !== "pattern") || done.some((d) => area(inter(d, b)) > 0.85 * area(b))) continue;
      const d = lifted.px.detail(b, 1.5 * px);
      if (d.std < 6 || d.frac < 0.006) continue;
      const changed = noText.px.changed(lifted.px, b);
      if (changed.n < changed.area * 0.01) continue;
      const dark = top.mean < 70;
      done.push(b);
      const overImage = images.some((im) => im.op < c.op && area(inter(im.box, b)) > 0.5 * area(b));
      const plain = top.mean > 235 && top.std < 4;
      const words = view.read ? await readArea((await sharp(drop)).px, b.map((v) => (v * DPI) / 72 / view.scale), view.read) : "";
      if (words) { findings.push({ check: "covered-graphics", level: "exposed", surface: describe(top), box: b, cover: c, overImage, fromPicture: true, run: { text: words, box: b } }); continue; }
      findings.push({ check: "covered-graphics", level: dark ? "exposed" : (overImage || plain) && area(b) < 0.2 * w * h ? "review" : "note", surface: describe(top), box: b, cover: c, overImage });
    }
  }

  // 4. Redaction marks that were never applied.
  for (const q of redactQuads) {
    const boxes = q.rects.map((r) => { const a = viewport.convertToViewportPoint(r[0], r[1]), z = viewport.convertToViewportPoint(r[2], r[3]); return [Math.min(a[0], z[0]), Math.min(a[1], z[1]), Math.max(a[0], z[0]), Math.max(a[1], z[1])]; });
    const under = runs(glyphs.filter((g) => boxes.some((b) => inside(b, (g.box[0] + g.box[2]) / 2, (g.box[1] + g.box[3]) / 2))));
    findings.push({ check: "unapplied-redaction", level: "exposed", box: boxes.reduce(union), boxes, run: under.length ? { text: under.map((r) => r.text).join(" / "), glyphs: under.flatMap((r) => r.glyphs) } : null });
  }

  // 5. Pictures stored larger than they are shown.
  for (const im of images) {
    const shown = area(inter(im.box, pageBox)), full = area(im.full);
    if (im.group || im.mask || !full || shown / full > 0.93 || full < 40 * 40 * px * px) continue;
    findings.push({ check: "cropped-image", level: "review", box: inter(im.box, pageBox) ?? im.box, hiddenShare: 1 - shown / full });
  }

  // 6. Boxes that fit a removed word so closely that they still measure it.
  const visible = glyphs.filter((g) => g.visible && !g.outside && /[\p{L}\p{N}]/u.test(g.ch));
  const upright = visible.filter((g) => g.end && Math.abs(g.end[1] - g.base[1]) < 0.5);
  for (const c of candidates) {
    if (c.kind !== "fill" || findings.some((f) => f.box && (f.check === "covered-text" || f.check === "covered-graphics") && area(inter(f.box, c.box)) > 0.3 * area(c.box))) continue;
    const st = noText.px.stats(c.box, px); if (!st || st.mean > 90 || st.std > 4) continue;
    if (visible.some((g) => inside(c.box, (g.box[0] + g.box[2]) / 2, (g.box[1] + g.box[3]) / 2))) continue;
    const mid = (c.box[1] + c.box[3]) / 2, tall = c.box[3] - c.box[1];
    const line = upright.filter((g) => g.box[1] < mid && g.box[3] > mid && tall < g.em * 2.4);
    const left = line.filter((g) => g.box[2] <= c.box[0] + g.em * 0.25).sort((a, b) => b.box[2] - a.box[2])[0], right = line.filter((g) => g.box[0] >= c.box[2] - g.em * 0.25).sort((a, b) => a.box[0] - b.box[0])[0];
    if (!left || !right) continue;
    const em = left.em, wEm = (c.box[2] - c.box[0]) / em;
    if (c.box[0] - left.box[2] > em * 0.7 || right.box[0] - c.box[2] > em * 0.7 || wEm > 14) continue;
    findings.push({ check: "width-leak", level: "note", box: c.box, widthPt: (c.box[2] - c.box[0]) / view.scale, gapPt: (right.box[0] - left.box[2]) / view.scale, font: left.font, sizePt: em / view.scale });
  }

  // 7. Words that are part of a picture, or lettering stored as outlines.
  let pictured = [], unsure = false, readFailed = null;
  if (view.read) {
    const shown = images.filter((im) => !im.group).map((im) => inter(im.box, pageBox)).filter(Boolean), share = shown.reduce((s, b) => s + area(b), 0) / (w * h);
    const outlined = visible.length < 40 && noText.px.detail([0, 0, w, h], 0).frac > 0.004;
    if (share > 0.004 || outlined) try {
      const got = await readPage((await sharp()).px, view.read, { sideways: share > 0.45 });
      pictured = got.lines; unsure = got.unsure;
    } catch (e) { readFailed = e.message; }
  }

  const visibleRuns = runs(glyphs.filter((g) => g.visible && !g.outside));
  const visibleText = visibleRuns.map((r) => r.text).join("\n");
  const allText = runs(glyphs).map((r) => r.text).join("\n");
  const visibleBoxes = visibleRuns.map((r) => ({ text: r.text, box: norm(r.box), words: words(r.glyphs).map((w) => ({ text: w.text, box: norm(w.box) })), find: (term) => locate(r.glyphs, term).map(norm) }));
  const visibleLines = rows(visibleRuns).map((r) => ({ text: r.text, box: norm(r.box), find: (term) => locate(r.glyphs, term).map(norm), parts: r.parts.map((q) => visibleBoxes[visibleRuns.indexOf(q)]) }));
  for (const f of findings) { f.text = f.run?.text?.replace(/^[\s,;:]+|[\s,;:]+$/g, "") ?? null; f.bbox = toPdf(f.box); f.view = (f.boxes ?? [f.box]).map(norm); f.glyphBox = f.run && f.run.box ? norm(f.run.box) : null; f.liftOps = f.cover ? [f.cover.op] : []; delete f.run; delete f.cover; delete f.box; delete f.boxes; }
  return { findings, pictured, unsure, readFailed, scanLayer: scanLayer.join("\n"), visibleText, allText, visibleBoxes, visibleLines, notes, ocrChars, characters: glyphs.filter((g) => !g.space).length, shapes: shapes.length, images: images.length, width: raw(view)[0], height: raw(view)[1] };
}
const raw = (v) => [v.w / v.scale, v.h / v.scale];
