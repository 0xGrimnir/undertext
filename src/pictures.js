// SPDX-License-Identifier: Apache-2.0
// Words that are part of a picture: scans, screenshots and lettering that was
// turned into outlines. The words come from recognition, so each keeps the
// engine's own estimate of how sure it is.
import { squash } from "./patterns.js";

export const DPI = 200;
const SURE = 15;                     // words below this are noise; doubtful ones are kept, because a miss is worse than a mistake
// Letters and digits that recognition confuses are treated as the same.
const loose = (s) => squash(s).replace(/0/g, "o").replace(/[1i]/g, "l");

// Grey values of a painted canvas, with solid black blocks turned white. Words
// that touch a black box are otherwise read together with it and come out wrong.
export function toGray(px) {
  const { w, h, d } = px, gray = new Uint8Array(w * h);
  for (let i = 0, k = 0; i < gray.length; i++, k += 4) gray[i] = (d[k] * 77 + d[k + 1] * 150 + d[k + 2] * 29) >> 8;
  const S = 6, cw = Math.floor(w / S), ch = Math.floor(h / S), solid = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    let ok = 1; for (let j = 0; j < S && ok; j++) for (let i = 0, o = (y * S + j) * w + x * S; i < S; i++) if (gray[o + i] > 70) { ok = 0; break; }
    solid[y * cw + x] = ok;
  }
  const seen = new Uint8Array(cw * ch);
  for (let s = 0; s < solid.length; s++) {
    if (!solid[s] || seen[s]) continue;
    let x0 = cw, y0 = ch, x1 = 0, y1 = 0, n = 0; const todo = [s]; seen[s] = 1;
    while (todo.length) {
      const c = todo.pop(), x = c % cw, y = (c - x) / cw; n++;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const [q, ok] of [[c - 1, x > 0], [c + 1, x < cw - 1], [c - cw, y > 0], [c + cw, y < ch - 1]]) if (ok && solid[q] && !seen[q]) { seen[q] = 1; todo.push(q); }
    }
    const across = x1 - x0 + 1, down = y1 - y0 + 1;
    // Light lettering on a dark bar leaves holes, and such a bar is kept.
    if (across < 4 || down < 2 || n < across * down * 0.96) continue;
    for (let y = Math.max(0, y0 * S - S); y < Math.min(h, (y1 + 2) * S); y++) for (let x = Math.max(0, x0 * S - S); x < Math.min(w, (x1 + 2) * S); x++) if (gray[y * w + x] < 200) gray[y * w + x] = 255;
  }
  return gray;
}

function crop(gray, w, [x0, y0, x1, y1]) {
  const cw = x1 - x0, out = new Uint8Array(cw * (y1 - y0));
  for (let y = y0; y < y1; y++) out.set(gray.subarray(y * w + x0, y * w + x1), (y - y0) * cw);
  return { gray: out, w: cw, h: y1 - y0 };
}
function turn({ gray, w, h }, quarter) {
  const out = new Uint8Array(gray.length), W = quarter % 2 ? h : w, H = quarter % 2 ? w : h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [X, Y] = quarter === 1 ? [h - 1 - y, x] : quarter === 2 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x]; out[Y * W + X] = gray[y * w + x]; }
  return { gray: out, w: W, h: H };
}
const back = ([x0, y0, x1, y1], quarter, w, h) => (quarter === 1 ? [y0, h - x1, y1, h - x0] : quarter === 2 ? [w - x1, h - y1, w - x0, h - y0] : quarter === 3 ? [w - y1, x0, w - y0, x1] : [x0, y0, x1, y1]);
const half = ({ gray, w, h }) => { const W = w >> 1, H = h >> 1, out = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = 2 * y * w + 2 * x; out[y * W + x] = (gray[o] + gray[o + 1] + gray[o + w] + gray[o + w + 1]) >> 2; } return { gray: out, w: W, h: H }; };

const real = (list) => list.filter((q) => /[\p{L}\p{N}]/u.test(q.text));
const mean = (list) => (list.length ? list.reduce((s, q) => s + q.sure, 0) / list.length : 0);

/** Reads a whole painted page. Returns its lines, and how sure the reading is. */
export async function readPage(px, read, { sideways = false } = {}) {
  let page = { gray: toGray(px), w: px.w, h: px.h }, quarter = 0;
  let found = real(await read({ ...page, dpi: DPI }));
  if (sideways && (mean(found) < 60 || found.length < 4)) {
    // A scan can lie on its side or upside down. Each direction is tried on a smaller copy.
    const small = half(page); let best = null;
    for (const q of [1, 3, 2]) { const got = real(await read({ ...turn(small, q), dpi: DPI / 2 })), m = mean(got); if (got.length >= 8 && m > 72 && (!best || m > best.m)) best = { q, m }; }
    if (best) { quarter = best.q; found = real(await read({ ...turn(page, quarter), dpi: DPI })); }
  }
  const good = found.filter((q) => q.sure >= (mean(found) < 60 ? 45 : SURE));
  return { lines: toLines(good, quarter, px.w, px.h), words: good.length, sure: mean(found), unsure: found.length >= 6 && mean(found) < 60 };
}

/** Reads one area, given in canvas pixels, and returns its words as text. */
export async function readArea(px, box, read) {
  const P = 12, b = [Math.max(0, Math.floor(box[0]) - P), Math.max(0, Math.floor(box[1]) - P), Math.min(px.w, Math.ceil(box[2]) + P), Math.min(px.h, Math.ceil(box[3]) + P)];
  if (b[2] - b[0] < 12 || b[3] - b[1] < 12) return "";
  const got = real(await read({ ...crop(toGray(px), px.w, b), dpi: DPI, block: true }));
  const own = got.filter((q) => { const x = b[0] + (q.box[0] + q.box[2]) / 2, y = b[1] + (q.box[1] + q.box[3]) / 2; return q.sure >= 65 && x > box[0] && x < box[2] && y > box[1] && y < box[3]; });
  const lines = new Map(); for (const q of own) lines.set(q.line, [...(lines.get(q.line) ?? []), q.text]);
  const text = [...lines.values()].map((l) => l.join(" ")).join("\n");
  return squash(text).length > 2 ? text : "";
}

const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

function toLines(list, quarter, w, h) {
  const W = quarter % 2 ? h : w, lines = new Map();
  for (const q of list) lines.set(q.line, [...(lines.get(q.line) ?? []), q]);
  // Columns that share a line are joined, so a label and its value stay together.
  const box = (l) => l.map((q) => q.box).reduce(union), rows = [];
  for (const l of [...lines.values()].sort((a, b) => box(a)[1] - box(b)[1])) {
    const b = box(l), tall = b[3] - b[1], row = rows.find((r) => { const c = box(r.at(-1)); return Math.abs((c[1] + c[3]) / 2 - (b[1] + b[3]) / 2) < Math.min(tall, c[3] - c[1]) * 0.35 && !r.some((o) => { const d = box(o); return Math.min(d[2], b[2]) > Math.max(d[0], b[0]) + W * 0.002; }); });
    if (row) row.push(l); else rows.push([l]);
  }
  const norm = (b) => { const q = back(b, quarter, w, h); return [Math.max(0, q[0] / w), Math.max(0, q[1] / h), Math.min(1, q[2] / w), Math.min(1, q[3] / h)]; };
  // Recognition fits its boxes tightly. A margin keeps the tips of crooked letters from showing beside a black area.
  const widen = (b) => { const m = 0.16 * Math.min((b[2] - b[0]) * w, (b[3] - b[1]) * h); return [Math.max(0, b[0] - m / w), Math.max(0, b[1] - m / h), Math.min(1, b[2] + m / w), Math.min(1, b[3] + m / h)]; };
  const make = (own) => {
    const all = own.map((q) => ({ text: q.text, sure: q.sure, box: norm(q.box) })), text = all.map((q) => q.text).join(" ");
    const find = (term) => {
      const t = loose(term), chars = all.flatMap((q) => [...loose(q.text)].map((c, i, s) => ({ c, q, first: i === 0, last: i === s.length - 1 }))), s = chars.map((c) => c.c).join(""), out = [];
      if (!t) return out;
      for (let i = s.indexOf(t); i >= 0; i = s.indexOf(t, i + t.length)) {
        if (t.length < 6 && !/^\d+$/.test(squash(term)) && !(chars[i].first && chars[i + t.length - 1].last)) continue;
        out.push(widen(chars.slice(i, i + t.length).map((c) => c.q.box).reduce(union)));
      }
      return out;
    };
    return { text, box: all.map((q) => q.box).reduce(union), words: all, pictured: true, find, has: (term) => squash(term).length > 1 && find(term).length > 0 };
  };
  return rows.map((r) => { r.sort((a, b) => box(a)[0] - box(b)[0]); return { ...make(r.flat()), parts: r.map(make) }; });
}

