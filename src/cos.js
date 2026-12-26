// SPDX-License-Identifier: Apache-2.0
// Low-level reader for PDF object syntax.
//
// A viewer only follows the objects it needs. An audit has to see everything
// that is physically present, including superseded and unreferenced objects,
// so this reader walks the file from the first byte to the last.

import { Inflate } from "fflate";

const MAX_INFLATED = 64 * 1024 * 1024;
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

export class PdfName { constructor(name) { this.name = name; } }
export class PdfRef { constructor(num, gen) { this.num = num; this.gen = gen; } get key() { return `${this.num} ${this.gen}`; } }
export class PdfString { constructor(bytes) { this.bytes = bytes; } get text() { return decodeText(this.bytes); } }
export class PdfStream { constructor(dict, start, end) { this.dict = dict; this.start = start; this.end = end; } }

const PDFDOC = {
  0x18: 0x2d8, 0x19: 0x2c7, 0x1a: 0x2c6, 0x1b: 0x2d9, 0x1c: 0x2dd, 0x1d: 0x2db, 0x1e: 0x2da, 0x1f: 0x2dc,
  0x80: 0x2022, 0x81: 0x2020, 0x82: 0x2021, 0x83: 0x2026, 0x84: 0x2014, 0x85: 0x2013, 0x86: 0x192, 0x87: 0x2044,
  0x88: 0x2039, 0x89: 0x203a, 0x8a: 0x2212, 0x8b: 0x2030, 0x8c: 0x201e, 0x8d: 0x201c, 0x8e: 0x201d, 0x8f: 0x2018,
  0x90: 0x2019, 0x91: 0x201a, 0x92: 0x2122, 0x93: 0xfb01, 0x94: 0xfb02, 0x95: 0x141, 0x96: 0x152, 0x97: 0x160,
  0x98: 0x178, 0x99: 0x17d, 0x9a: 0x131, 0x9b: 0x142, 0x9c: 0x153, 0x9d: 0x161, 0x9e: 0x17e, 0xa0: 0x20ac,
};

export function decodeText(b) {
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3));
  let s = "";
  for (const c of b) s += String.fromCharCode(PDFDOC[c] ?? c);
  return s;
}

export function latin1(bytes, start = 0, end = bytes.length) {
  let s = "";
  for (let i = start; i < end; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(end, i + 8192)));
  return s;
}

export function indexOf(hay, needle, from = 0, to = hay.length) {
  const n = needle.length, first = needle.charCodeAt(0);
  outer: for (let i = hay.indexOf(first, from); i !== -1 && i + n <= to; i = hay.indexOf(first, i + 1)) {
    for (let j = 1; j < n; j++) if (hay[i + j] !== needle.charCodeAt(j)) continue outer;
    return i;
  }
  return -1;
}

export class Lexer {
  constructor(bytes, pos = 0, end = bytes.length) { this.b = bytes; this.p = pos; this.end = end; this.depth = 0; }
  skip() {
    while (this.p < this.end) {
      const c = this.b[this.p];
      if (WS.has(c)) this.p++;
      else if (c === 37) { while (this.p < this.end && this.b[this.p] !== 10 && this.b[this.p] !== 13) this.p++; } else break;
    }
  }
  word() {
    const s = this.p;
    while (this.p < this.end && !WS.has(this.b[this.p]) && !DELIM.has(this.b[this.p])) this.p++;
    return latin1(this.b, s, this.p);
  }
  // Returns a value, or {op: "..."} for a bare keyword, or undefined at the end.
  next() {
    this.skip();
    if (this.p >= this.end) return undefined;
    const c = this.b[this.p];
    if (c === 47) { this.p++; return new PdfName(this.word().replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))); }
    if (c === 40) return this.literal();
    if (c === 60) { if (this.b[this.p + 1] === 60) { this.p += 2; return this.dict(); } return this.hex(); }
    if (c === 91) { this.p++; return this.array(); }
    if (c === 93 || c === 123 || c === 125 || c === 41) { this.p++; return { op: String.fromCharCode(c) }; }
    if (c === 62) { this.p += this.b[this.p + 1] === 62 ? 2 : 1; return { op: ">>" }; }
    const w = this.word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) {
      if (/^\d+$/.test(w)) {                      // possible "n g R"
        const save = this.p;
        this.skip();
        const g = this.word();
        if (/^\d+$/.test(g)) {
          this.skip();
          if (this.b[this.p] === 82 && (this.p + 1 >= this.end || WS.has(this.b[this.p + 1]) || DELIM.has(this.b[this.p + 1]))) { this.p++; return new PdfRef(+w, +g); }
        }
        this.p = save;
      }
      return parseFloat(w);
    }
    if (w === "true") return true;
    if (w === "false") return false;
    if (w === "null") return null;
    if (w === "") { this.p++; return { op: "" }; }
    return { op: w };
  }
  literal() {
    const out = []; let depth = 1; this.p++;
    while (this.p < this.end) {
      let c = this.b[this.p++];
      if (c === 92) {
        c = this.b[this.p++];
        const m = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[c];
        if (m !== undefined) out.push(m);
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let i = 0; i < 2 && this.b[this.p] >= 48 && this.b[this.p] <= 55; i++) v = v * 8 + this.b[this.p++] - 48;
          out.push(v & 255);
        } else if (c === 13) { if (this.b[this.p] === 10) this.p++; } else if (c !== 10) out.push(c);
        continue;
      }
      if (c === 40) depth++;
      if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return new PdfString(Uint8Array.from(out));
  }
  hex() {
    this.p++; let s = "";
    while (this.p < this.end && this.b[this.p] !== 62) { const ch = String.fromCharCode(this.b[this.p++]); if (/[0-9a-fA-F]/.test(ch)) s += ch; }
    this.p++;
    if (s.length % 2) s += "0";
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return new PdfString(out);
  }
  array() {
    const out = [];
    if (++this.depth > 200) throw new Error("nesting too deep");
    for (;;) { const v = this.next(); if (v === undefined || v?.op === "]") break; if (v?.op === undefined || v === null) out.push(v); if (v?.op === "endobj") break; }
    this.depth--;
    return out;
  }
  dict() {
    const out = new Map();
    if (++this.depth > 200) throw new Error("nesting too deep");
    for (;;) {
      const k = this.next();
      if (k === undefined || k?.op === ">>" || k?.op === "endobj" || k?.op === "stream") break;
      if (!(k instanceof PdfName)) continue;
      const v = this.next();
      if (v === undefined || v?.op === ">>") break;
      if (v?.op !== undefined) continue;
      out.set(k.name, v);
    }
    this.depth--;
    return out;
  }
}

function inflate(data) {
  const chunks = []; let total = 0;
  const run = (bytes) => {
    const inf = new Inflate((c) => { total += c.length; if (total > MAX_INFLATED) throw new Error("stream too large"); chunks.push(c); });
    inf.push(bytes, true);
  };
  const header = (data[0] & 15) === 8 && ((data[0] << 8) | data[1]) % 31 === 0;
  try { run(header ? data.subarray(2) : data); } catch (e) { if (!chunks.length) return null; }   // keep what decoded before the damage
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function unpredict(data, parms) {
  const pred = parms?.get?.("Predictor") ?? 1;
  if (pred < 10) return data;
  const cols = parms.get("Columns") ?? 1, bpp = Math.max(1, ((parms.get("Colors") ?? 1) * (parms.get("BitsPerComponent") ?? 8)) >> 3);
  const row = Math.ceil((cols * (parms.get("Colors") ?? 1) * (parms.get("BitsPerComponent") ?? 8)) / 8);
  const n = Math.floor(data.length / (row + 1)), out = new Uint8Array(n * row);
  for (let r = 0; r < n; r++) {
    const t = data[r * (row + 1)];
    for (let i = 0; i < row; i++) {
      const x = data[r * (row + 1) + 1 + i], a = i >= bpp ? out[r * row + i - bpp] : 0, b = r ? out[(r - 1) * row + i] : 0, c = r && i >= bpp ? out[(r - 1) * row + i - bpp] : 0;
      let v = x;
      if (t === 1) v += a; else if (t === 2) v += b; else if (t === 3) v += (a + b) >> 1;
      else if (t === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[r * row + i] = v;
    }
  }
  return out;
}

function ascii85(data) {
  const out = []; let t = [];
  for (const c of data) {
    if (WS.has(c)) continue;
    if (c === 126) break;
    if (c === 122 && !t.length) { out.push(0, 0, 0, 0); continue; }
    t.push(c - 33);
    if (t.length === 5) { let n = 0; for (const v of t) n = n * 85 + v; out.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); t = []; }
  }
  if (t.length > 1) { const k = t.length; while (t.length < 5) t.push(84); let n = 0; for (const v of t) n = n * 85 + v; out.push(...[(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255].slice(0, k - 1)); }
  return Uint8Array.from(out);
}

export class CosDocument {
  constructor(bytes) {
    this.bytes = bytes;
    this.definitions = [];          // every object definition in file order
    this.table = new Map();         // current definition by "num gen"
    this.trailers = [];
    this.eofs = [];
    this.warnings = [];
    this.#scan();
    this.trailer = new Map();
    for (const t of this.trailers) for (const [k, v] of t.dict) this.trailer.set(k, v);
    this.encrypted = this.trailer.has("Encrypt");
    if (!this.encrypted) this.#objectStreams();
    this.revisions = this.#revisions();
  }

  #scan() {
    const b = this.bytes, n = b.length;
    let p = 0;
    while (p < n) {
      const c = b[p];
      if (c === 37) {                                   // comment or end-of-file marker
        if (b[p + 1] === 37 && b[p + 2] === 69 && b[p + 3] === 79 && b[p + 4] === 70) {
          let e = p + 5;
          if (b[e] === 13) e++;
          if (b[e] === 10) e++;
          this.eofs.push(e); p = e; continue;
        }
        while (p < n && b[p] !== 10 && b[p] !== 13) p++;
        continue;
      }
      if (c >= 48 && c <= 57 && (p === 0 || WS.has(b[p - 1]) || DELIM.has(b[p - 1]) || b[p - 1] === 106 /* endobj9 0 obj */)) {
        const m = /^(\d{1,10})[\0\t\n\f\r ]+(\d{1,5})[\0\t\n\f\r ]+obj/.exec(latin1(b, p, Math.min(n, p + 40)));
        if (m) { p = this.#object(+m[1], +m[2], p, p + m[0].length); continue; }
        while (p < n && b[p] >= 48 && b[p] <= 57) p++;
        continue;
      }
      if (c === 116 && latin1(b, p, p + 7) === "trailer") {
        const lx = new Lexer(b, p + 7);
        try { const d = lx.next(); if (d instanceof Map) { this.trailers.push({ offset: p, dict: d }); p = lx.p; continue; } } catch { /* damaged trailer */ }
        p += 7; continue;
      }
      p++;
    }
  }

  #object(num, gen, offset, pos) {
    const b = this.bytes, lx = new Lexer(b, pos);
    let value;
    try { value = lx.next(); } catch { value = null; }
    if (value?.op !== undefined && value !== null) { value = null; }
    let end = lx.p;
    if (value instanceof Map) {
      lx.skip();
      if (latin1(b, lx.p, lx.p + 6) === "stream") {
        let s = lx.p + 6;
        if (b[s] === 13) s++;
        if (b[s] === 10) s++;
        let e = -1;
        const len = value.get("Length");
        if (typeof len === "number" && s + len <= b.length && /^\s*endstream/.test(latin1(b, s + len, s + len + 14))) e = s + len;
        if (e < 0) { const i = indexOf(b, "endstream", s); e = i < 0 ? b.length : i; if (b[e - 1] === 10) e--; if (b[e - 1] === 13) e--; }
        value = new PdfStream(value, s, Math.max(s, e));
        end = Math.min(b.length, e + 1);
        const k = indexOf(b, "endstream", e, Math.min(b.length, e + 20));
        if (k >= 0) end = k + 9;
      }
    }
    const def = { num, gen, key: `${num} ${gen}`, offset, end, value, via: null };
    this.definitions.push(def);
    this.table.set(def.key, def);
    if (value instanceof PdfStream && this.nameOf(value.dict.get("Type")) === "XRef") this.trailers.push({ offset, dict: value.dict });
    return end;
  }

  #objectStreams() {
    for (const holder of this.definitions.filter((d) => d.value instanceof PdfStream && this.nameOf(d.value.dict.get("Type")) === "ObjStm")) {
      const data = this.streamData(holder.value);
      if (!data) { this.warnings.push(`Object stream ${holder.key} could not be decoded.`); continue; }
      const n = this.get(holder.value.dict.get("N")) ?? 0, first = this.get(holder.value.dict.get("First")) ?? 0;
      const lx = new Lexer(data), idx = [];
      for (let i = 0; i < n; i++) { const a = lx.next(), o = lx.next(); if (typeof a !== "number" || typeof o !== "number") break; idx.push([a, o]); }
      for (const [num, off] of idx) {
        let value = null;
        try { value = new Lexer(data, first + off).next(); } catch { /* damaged entry */ }
        const def = { num, gen: 0, key: `${num} 0`, offset: holder.offset, end: holder.end, value, via: holder.key };
        this.definitions.push(def);
      }
    }
    // Later file positions win, whichever way an object was stored.
    this.table.clear();
    for (const d of [...this.definitions].sort((a, z) => a.offset - z.offset)) this.table.set(d.key, d);
  }

  // Ends of complete, independently openable saves. A linearized file carries
  // an extra %%EOF near its start that belongs to the same save.
  #revisions() {
    let ends = this.eofs.slice();
    const first = this.definitions.slice().sort((a, z) => a.offset - z.offset)[0]?.value;
    this.linearized = first instanceof Map && first.has("Linearized");
    if (this.linearized) {
      const L = first.get("L");
      const cut = typeof L === "number" && ends.some((e) => Math.abs(e - L) <= 2) ? L : null;
      ends = cut === null ? ends.slice(1) : ends.filter((e) => e >= cut - 2);
    }
    const out = [];
    let prev = 0;
    for (const e of ends) {                             // two markers with no object between them are one save
      if (this.definitions.some((d) => d.offset >= prev && d.offset < e)) out.push(e); else if (out.length) out[out.length - 1] = e;
      prev = e;
    }
    return out;
  }

  get(v, depth = 0) {
    while (v instanceof PdfRef && depth++ < 32) v = this.table.get(v.key)?.value ?? null;
    return v;
  }
  dict(v) { v = this.get(v); return v instanceof PdfStream ? v.dict : v instanceof Map ? v : null; }
  nameOf(v) { v = this.get(v); return v instanceof PdfName ? v.name : null; }
  textOf(v) { v = this.get(v); return v instanceof PdfString ? v.text : v instanceof PdfName ? v.name : typeof v === "number" ? String(v) : null; }

  streamData(stream, { stopAtImage = true } = {}) {
    if (this.encrypted) return null;
    let data = this.bytes.subarray(stream.start, stream.end);
    let f = this.get(stream.dict.get("Filter")), parms = this.get(stream.dict.get("DecodeParms"));
    f = f == null ? [] : Array.isArray(f) ? f : [f];
    parms = Array.isArray(parms) ? parms : [parms];
    for (let i = 0; i < f.length; i++) {
      const name = this.nameOf(f[i]);
      if (name === "FlateDecode" || name === "Fl") { data = inflate(data); if (!data) return null; data = unpredict(data, this.dict(parms[i])); }
      else if (name === "ASCIIHexDecode" || name === "AHx") data = new Lexer(Uint8Array.from([60, ...data, 62])).hex().bytes;
      else if (name === "ASCII85Decode" || name === "A85") data = ascii85(data);
      else return stopAtImage ? null : data;
    }
    return data;
  }

  reachable() {
    if (this._reach) return this._reach;
    const seen = new Set(), stack = ["Root", "Info", "Encrypt"].map((k) => this.trailer.get(k));
    while (stack.length) {
      const v = stack.pop();
      if (v instanceof PdfRef) { if (seen.has(v.key)) continue; seen.add(v.key); const d = this.table.get(v.key); if (d) stack.push(d.value); }
      else if (v instanceof PdfStream) stack.push(v.dict);
      else if (v instanceof Map) stack.push(...v.values());
      else if (Array.isArray(v)) for (const x of v) stack.push(x);
    }
    return (this._reach = seen);
  }

  pages() {
    if (this._pages) return this._pages;
    const out = [], seen = new Set();
    const walk = (ref, inherited) => {
      const key = ref instanceof PdfRef ? ref.key : null;
      if (key) { if (seen.has(key)) return; seen.add(key); }
      const d = this.dict(ref);
      if (!d) return;
      const kids = this.get(d.get("Kids"));
      const inh = { resources: d.get("Resources") ?? inherited.resources };
      if (Array.isArray(kids)) for (const k of kids) walk(k, inh);
      else out.push({ key, dict: d, resources: inh.resources });
    };
    walk(this.dict(this.trailer.get("Root"))?.get("Pages"), {});
    return (this._pages = out);
  }
}

// Best-effort strings from a content stream whose fonts may be unknown.
export function contentStrings(data) {
  const lx = new Lexer(data), args = []; let ops = 0, line = "", y = null; const lines = [];
  const flush = () => { if (line.trim()) lines.push(line.trim()); line = ""; };
  try {
    for (let guard = 0; guard < 2e6; guard++) {
      const v = lx.next();
      if (v === undefined) break;
      if (v?.op === undefined || v === null) { args.push(v); if (args.length > 64) args.shift(); continue; }
      const last = args.at(-1);
      if (v.op === "Tj" || v.op === "'" || v.op === '"') { ops++; if (v.op !== "Tj") flush(); if (last instanceof PdfString) line += last.text; }
      else if (v.op === "TJ" && Array.isArray(last)) { ops++; for (const a of last) line += a instanceof PdfString ? a.text : typeof a === "number" && a < -200 ? " " : ""; }
      else if (v.op === "Tm") { if (args.at(-1) !== y) flush(); y = args.at(-1); }
      else if (v.op === "T*" || ((v.op === "Td" || v.op === "TD") && args.at(-1) !== 0) || v.op === "ET") flush();
      else if (v.op === "BI") { const e = indexOf(data, "EI", lx.p); if (e < 0) break; lx.p = e + 2; }
      args.length = 0;
    }
  } catch { /* not a content stream */ }
  flush();
  return { ops, lines };
}
