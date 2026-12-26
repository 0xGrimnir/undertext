// SPDX-License-Identifier: Apache-2.0
// Examination of everything in the file that is not painted on a page.

import { PdfStream, PdfRef, PdfString, contentStrings, latin1 } from "./cos.js";
import { classify, contains, fold } from "./patterns.js";

const INFO_ROUTINE = new Set(["Producer", "Creator", "CreationDate", "ModDate", "Trapped"]);
const BIG = 400;

function pdfDate(s) { const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(s ?? ""); return m ? `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"}${m[4] ? ` ${m[4]}:${m[5] ?? "00"}` : ""}` : s; }

const xmlText = (s) => s.replace(/<[^>]*>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export function readXmp(xml) {
  const out = [];
  const plain = /<([\w-]+:[\w-]+)(?:\s[^>]*)?>([^<]+)<\/\1>/g, seen = new Set();
  const add = (k, v) => { v = xmlText(v); const id = `${k}=${v}`; if (v && !seen.has(id)) { seen.add(id); out.push([k, v]); } };
  for (const m of xml.matchAll(/<([\w-]+:[\w-]+)(?:\s[^>]*)?>\s*<rdf:(?:Alt|Seq|Bag)[^>]*>([\s\S]*?)<\/rdf:(?:Alt|Seq|Bag)>\s*<\/\1>/g)) for (const li of m[2].matchAll(/<rdf:li([^>]*)>([^<]*)/g)) { if (li[2].trim()) add(m[1], li[2]); }
  for (const m of xml.matchAll(plain)) if (m[1] !== "rdf:li") add(m[1], m[2]);
  for (const m of xml.matchAll(/<rdf:Description([^>]*)>/g)) for (const a of m[1].matchAll(/([\w-]+:[\w-]+)="([^"]*)"/g)) if (!/^(xmlns|rdf):/.test(a[1])) add(a[1], a[2]);
  const history = [...xml.matchAll(/<rdf:li[^>]*stEvt:[^>]*>/g)].map((m) => Object.fromEntries([...m[0].matchAll(/stEvt:(\w+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
  return { fields: out, history };
}

// Reads the Exif block of a JPEG stream far enough to report who, what,
// when and where.
export function readExif(b) {
  let p = 2;
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  while (p + 4 < b.length && b[p] === 0xff) {
    const mk = b[p + 1], len = (b[p + 2] << 8) | b[p + 3];
    if (mk === 0xda) break;
    if (mk === 0xe1 && latin1(b, p + 4, p + 8) === "Exif") {
      const t = p + 10, dv = new DataView(b.buffer, b.byteOffset + t, Math.min(len - 8, b.length - t)), le = dv.getUint16(0) === 0x4949, out = {};
      const ifd = (o, names) => {
        const n = dv.getUint16(o, le), r = {};
        for (let i = 0; i < n; i++) {
          const e = o + 2 + i * 12, tag = dv.getUint16(e, le), type = dv.getUint16(e + 2, le), cnt = dv.getUint32(e + 4, le);
          if (!names[tag]) continue;
          const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] ?? 1, at = size * cnt > 4 ? dv.getUint32(e + 8, le) : e + 8;
          if (type === 2) { let s = ""; for (let k = 0; k < Math.min(cnt, 200); k++) { const c = dv.getUint8(at + k); if (c) s += String.fromCharCode(c); } r[names[tag]] = s.trim(); }
          else if (type === 5) r[names[tag]] = Array.from({ length: Math.min(cnt, 4) }, (_, k) => dv.getUint32(at + k * 8, le) / (dv.getUint32(at + k * 8 + 4, le) || 1));
          else if (type === 4) r[names[tag]] = dv.getUint32(at, le);
        }
        return r;
      };
      try {
        const m = ifd(dv.getUint32(4, le), { 0x10f: "Make", 0x110: "Model", 0x131: "Software", 0x132: "Modified", 0x13b: "Artist", 0x8298: "Copyright", 0x8769: "x", 0x8825: "g" });
        if (m.x) Object.assign(m, ifd(m.x, { 0x9003: "Taken", 0xa430: "Camera owner", 0xa431: "Camera serial number" }));
        if (m.g) { const g = ifd(m.g, { 1: "a", 2: "lat", 3: "o", 4: "lon" }); if (g.lat && g.lon) { const d = (v) => v[0] + (v[1] ?? 0) / 60 + (v[2] ?? 0) / 3600; m["GPS position"] = `${(d(g.lat) * (g.a === "S" ? -1 : 1)).toFixed(5)}, ${(d(g.lon) * (g.o === "W" ? -1 : 1)).toFixed(5)}`; } }
        delete m.x; delete m.g;
        for (const [k, v] of Object.entries(m)) if (v) out[k] = v;
      } catch { /* damaged Exif */ }
      return Object.keys(out).length ? out : null;
    }
    p += 2 + len;
  }
  return null;
}

function nameTree(cos, node, out = [], depth = 0) {
  const d = cos.dict(node);
  if (!d || depth > 40) return out;
  const names = cos.get(d.get("Names"));
  if (Array.isArray(names)) for (let i = 0; i + 1 < names.length; i += 2) out.push([cos.textOf(names[i]), names[i + 1]]);
  for (const k of cos.get(d.get("Kids")) ?? []) nameTree(cos, k, out, depth + 1);
  return out;
}

const newWords = (text, visible) => [...new Set(fold(text).match(/[\p{L}\p{N}][\p{L}\p{N}'-]{2,}/gu) ?? [])].filter((w) => !contains(visible, w));

export function examineObjects(cos, { visibleText }) {
  const findings = [], surfaces = [], root = cos.dict(cos.trailer.get("Root")) ?? new Map(), pages = cos.pages();
  const add = (check, level, text, extra = {}) => findings.push({ check, level, text, ...extra });
  const surface = (where, text, page) => { if (text) surfaces.push({ where, text, page }); };
  const pageIndex = new Map(pages.map((p, i) => [p.key, i + 1]));

  // Document information dictionary
  const info = cos.dict(cos.trailer.get("Info")), fields = [];
  if (info) for (const [k, v] of info) { const s = cos.textOf(v); if (s?.trim()) fields.push([k, /Date$/.test(k) ? pdfDate(s) : s]); }
  if (fields.length) {
    const personal = fields.filter(([k]) => !INFO_ROUTINE.has(k));
    add("document-metadata", personal.length ? "review" : "note", null, { fields });
    for (const [k, v] of fields) surface(`Document information, ${k}`, v);
  }

  // XMP packets, for the document and for any single object
  for (const d of cos.table.values()) {
    if (!(d.value instanceof PdfStream) || cos.nameOf(d.value.dict.get("Type")) !== "Metadata" || !cos.reachable().has(d.key)) continue;
    const data = cos.streamData(d.value); if (!data) continue;
    const x = readXmp(new TextDecoder().decode(data));
    if (!x.fields.length && !x.history.length) continue;
    const personal = x.fields.some(([k]) => /creator$|title|description|subject|author|manager|company|keywords|rights/i.test(k)) || x.history.length;
    const main = root.get("Metadata")?.key === d.key;
    add("xmp-metadata", personal ? "review" : "note", null, { fields: x.fields, history: x.history, scope: main ? "document" : "embedded object" });
    for (const [k, v] of x.fields) surface(`XMP metadata, ${k}`, v);
  }

  // Attachments
  const names = cos.dict(root.get("Names")), seenFiles = new Set();
  const file = (spec, page) => {
    const d = cos.dict(spec); if (!d) return;
    const ef = cos.dict(d.get("EF")), st = cos.get(ef?.get("UF") ?? ef?.get("F"));
    if (!(st instanceof PdfStream) || seenFiles.has(st.start)) return;
    seenFiles.add(st.start);
    const name = cos.textOf(d.get("UF")) ?? cos.textOf(d.get("F")) ?? "unnamed", data = cos.streamData(st);
    add("embedded-file", "review", name, { page, bytes: data?.length ?? st.end - st.start, description: cos.textOf(d.get("Desc")) });
    surface(`Attachment name`, name, page);
    if (data) { const head = latin1(data, 0, Math.min(data.length, 4e6)); surface(`Inside attachment ${name}`, /[\0]/.test(head.slice(0, 2000)) ? (head.match(/[\x20-\x7e]{5,}/g) ?? []).join("\n") : new TextDecoder().decode(data.subarray(0, 4e6)), page); }
  };
  for (const [, v] of nameTree(cos, names?.get("EmbeddedFiles"))) file(v);
  for (const v of [].concat(cos.get(root.get("AF")) ?? [])) file(v);

  // Annotations, page by page
  const redactQuads = new Map();
  pages.forEach((p, i) => {
    const page = i + 1;
    for (const v of [].concat(cos.get(p.dict.get("AF")) ?? [])) file(v, page);
    if (p.dict.has("Thumb")) add("page-thumbnail", "review", null, { page });
    if (p.dict.has("PieceInfo")) add("application-data", "note", `Private data saved by ${[...(cos.dict(p.dict.get("PieceInfo"))?.keys() ?? [])].join(", ")}`, { page });
    for (const ref of cos.get(p.dict.get("Annots")) ?? []) {
      const a = cos.dict(ref); if (!a) continue;
      const type = cos.nameOf(a.get("Subtype")), rect = (cos.get(a.get("Rect")) ?? []).map((v) => cos.get(v)), flags = cos.get(a.get("F")) ?? 0;
      if (type === "Redact") {
        const q = (cos.get(a.get("QuadPoints")) ?? []).map((v) => cos.get(v)), rects = [];
        for (let k = 0; k + 7 < q.length; k += 8) { const xs = [q[k], q[k + 2], q[k + 4], q[k + 6]], ys = [q[k + 1], q[k + 3], q[k + 5], q[k + 7]]; rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]); }
        if (!redactQuads.has(page)) redactQuads.set(page, []);
        redactQuads.get(page).push({ rects: rects.length ? rects : [rect] });
      }
      if (type === "FileAttachment") file(a.get("FS"), page);
      const uri = cos.textOf(cos.dict(a.get("A"))?.get("URI")); if (uri) surface("Link target", uri, page);
      if (type === "Widget" || type === "Link") continue;
      const contents = cos.textOf(a.get("Contents")), author = cos.textOf(a.get("T")), subj = cos.textOf(a.get("Subj")), rc = cos.get(a.get("RC"));
      const rich = rc instanceof PdfString ? xmlText(rc.text) : rc instanceof PdfStream ? xmlText(new TextDecoder().decode(cos.streamData(rc) ?? new Uint8Array())) : null;
      const text = contents || rich;
      if (type === "FreeText" && text && contains(visibleText, text.slice(0, 40))) { if (author) surface("Annotation author", author, page); continue; }
      if (text || author) { add("annotation-content", text ? "review" : "note", text || `${type} annotation by ${author}`, { page, author, kind: type, concealed: !!(flags & 2 || flags & 32), subject: subj, rect }); surface(`${type} annotation`, [text, author, subj].filter(Boolean).join(" "), page); }
    }
  });

  // Form fields
  const form = cos.dict(root.get("AcroForm"));
  if (form) {
    const seen = new Set(); let count = 0;
    const visit = (ref, prefix, inh) => {
      const key = ref instanceof PdfRef ? ref.key : null; if (key) { if (seen.has(key)) return; seen.add(key); }
      const d = cos.dict(ref); if (!d) return;
      const part = cos.textOf(d.get("T")), name = [prefix, part].filter(Boolean).join("."), v = cos.get(d.get("V")) ?? inh.v, ft = cos.nameOf(d.get("FT")) ?? inh.ft;
      const kids = cos.get(d.get("Kids")), fieldKids = (kids ?? []).filter((k) => cos.dict(k)?.has("T"));
      if (fieldKids.length) { for (const k of fieldKids) visit(k, name, { v, ft }); return; }
      count++;
      const val = v instanceof PdfStream ? new TextDecoder().decode(cos.streamData(v) ?? new Uint8Array()) : cos.textOf(v), dv = cos.textOf(d.get("DV")), widgets = kids ? kids.map((k) => cos.dict(k)) : [d];
      const concealed = widgets.length > 0 && widgets.every((x) => { const f = cos.get(x?.get("F")) ?? 0, r = (cos.get(x?.get("Rect")) ?? []).map((q) => cos.get(q)); return f & 2 || f & 32 || (r.length === 4 && (Math.abs(r[2] - r[0]) < 1 || Math.abs(r[3] - r[1]) < 1)); });
      if (ft === "Btn") return;
      const trivial = (x) => !x || /^\s*(-?\d{1,2}(\.0+)?|yes|no|on|off|true|false|\W+)\s*$/i.test(x);
      if (val) surface(`Form field ${name}`, val); if (dv) surface(`Form field ${name}, default`, dv);
      if (!trivial(val) && ft !== "Sig" && (concealed || !contains(visibleText, val))) add("form-value", concealed ? "exposed" : "review", val, { field: name, concealed });
      if (!trivial(dv) && dv !== val && !contains(visibleText, dv)) add("form-value", "review", dv, { field: name, isDefault: true });
    };
    for (const f of cos.get(form.get("Fields")) ?? []) visit(f, "", {});
    const xfa = cos.get(form.get("XFA"));
    if (xfa) { const parts = (Array.isArray(xfa) ? xfa : [xfa]).map((x) => cos.get(x)).filter((x) => x instanceof PdfStream).map((x) => new TextDecoder().decode(cos.streamData(x) ?? new Uint8Array())); const t = xmlText(parts.join(" ")); add("form-value", "review", `XFA form data, ${t.length} characters`, { field: "XFA" }); surface("XFA form data", t); }
    if (count) findings.formFields = count;
  }

  // Accessibility text and bookmarks
  const alt = (kind, text, page, struct) => {
    if (!text?.trim()) return;
    surface(kind, text, page);
    const extra = newWords(text, visibleText);
    if (!extra.length) return;
    const routine = kind === "Alternate text" && /^(Figure|Formula|Link|Form|Table)$/.test(struct ?? "") && !classify(text).length;
    if (!routine) add("accessibility-text", "review", text, { kind, page });
  };
  for (const d of cos.table.values()) {
    if (!cos.reachable().has(d.key)) continue;
    const v = cos.dict(d.value); if (!v || !(cos.nameOf(v.get("Type")) === "StructElem" || (v.has("S") && v.has("P")))) continue;
    const page = pageIndex.get(v.get("Pg")?.key), s = cos.nameOf(v.get("S"));
    for (const [k, l] of [["ActualText", "Replacement text"], ["Alt", "Alternate text"], ["E", "Expanded abbreviation"]]) { const x = cos.get(v.get(k)); if (x instanceof PdfString) alt(l, x.text, page, s); }
  }
  pages.forEach((p, i) => {
    const props = cos.dict(cos.dict(p.resources)?.get("Properties"));
    if (props) for (const v of props.values()) { const x = cos.get(cos.dict(v)?.get("ActualText")); if (x instanceof PdfString) alt("Replacement text", x.text, i + 1); }
    for (const c of [].concat(cos.get(p.dict.get("Contents")) ?? [])) {
      const st = cos.get(c); if (!(st instanceof PdfStream)) continue;
      const data = cos.streamData(st); if (!data || latin1(data, 0, Math.min(data.length, 2e6)).indexOf("/ActualText") < 0) continue;
      for (const m of latin1(data).matchAll(/\/ActualText\s*(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>)/g)) {
        const raw = m[1][0] === "<" ? Uint8Array.from((m[1].replace(/[^0-9A-Fa-f]/g, "").match(/../g) ?? []).map((h) => parseInt(h, 16))) : Uint8Array.from([...m[1].slice(1, -1).replace(/\\([()\\])/g, "$1")].map((ch) => ch.charCodeAt(0)));
        alt("Replacement text", new PdfString(raw).text, i + 1);
      }
    }
  });
  const seenOutline = new Set();
  const outline = (ref) => { for (let r = ref; r && !seenOutline.has(r.key ?? r); ) { seenOutline.add(r.key ?? r); const d = cos.dict(r); if (!d) break; const t = cos.textOf(d.get("Title")); if (t) { surface("Bookmark", t); if (newWords(t, visibleText).length) add("bookmark-text", classify(t).length ? "review" : "note", t); } if (d.has("First")) outline(d.get("First")); r = d.get("Next"); } };
  outline(cos.dict(root.get("Outlines"))?.get("First"));

  // Photographs
  for (const d of cos.table.values()) {
    if (!(d.value instanceof PdfStream) || !cos.reachable().has(d.key)) continue;
    const fl = cos.get(d.value.dict.get("Filter")), last = Array.isArray(fl) ? cos.nameOf(fl.at(-1)) : cos.nameOf(fl);
    if (last !== "DCTDecode" && last !== "DCT") continue;
    const jpg = cos.streamData(d.value, { stopAtImage: false }); const ex = jpg && readExif(jpg);
    if (ex) { add("image-metadata", "review", null, { fields: Object.entries(ex), object: d.key }); for (const [k, v] of Object.entries(ex)) surface(`Photograph metadata, ${k}`, String(v)); }
  }

  // Objects nothing refers to, superseded copies, and pages outside the page tree
  const reach = cos.reachable(), listed = new Set(pages.map((p) => p.key)), current = new Set([...cos.table.values()]);
  const streams = [];
  for (const d of cos.definitions) {
    const v = d.value, dict = cos.dict(v); if (!dict) continue;
    const type = cos.nameOf(dict.get("Type")), superseded = !current.has(d);
    if (type === "Page" && !superseded && !listed.has(d.key) && reach.has(d.key)) {
      const texts = [].concat(cos.get(dict.get("Contents")) ?? []).map((c) => cos.get(c)).filter((c) => c instanceof PdfStream).flatMap((c) => contentStrings(cos.streamData(c) ?? new Uint8Array()).lines);
      const lost = texts.filter((l) => !contains(visibleText, l));
      add("orphaned-content", lost.length || !texts.length ? "exposed" : "review", lost.slice(0, 40).join("\n").slice(0, BIG * 4) || null, { kind: "page", object: d.key }); surface("Removed page still stored", texts.join("\n"));
      continue;
    }
    if (!(v instanceof PdfStream) || (!superseded && reach.has(d.key)) || type === "ObjStm" || type === "XRef") continue;
    if (superseded && cos.revisions.length > 1) continue;                    // handled as an earlier revision
    if (cos.nameOf(dict.get("Subtype")) === "Image") { if ((cos.get(dict.get("Width")) ?? 0) * (cos.get(dict.get("Height")) ?? 0) > 1e4) add("orphaned-content", "review", null, { kind: "image", object: d.key, size: `${cos.get(dict.get("Width"))} × ${cos.get(dict.get("Height"))}` }); continue; }
    if (dict.has("Length1") || dict.has("FunctionType") || /CIDFont|Type1C|OpenType/.test(cos.nameOf(dict.get("Subtype")) ?? "")) continue;
    const data = cos.streamData(v); if (!data) continue;
    const c = contentStrings(data);
    if (c.ops) streams.push({ key: d.key, ...c });
  }
  for (const s of streams) {
    const lines = s.lines.filter((l) => /[\p{L}\p{N}]{2}/u.test(l)), missing = lines.filter((l) => !contains(visibleText, l));
    const legible = lines.join("").replace(/[\x20-\x7e\u00a0-\u024f]/g, "").length < lines.join("").length * 0.2;
    if (legible && lines.length && !missing.length) { add("orphaned-content", "note", null, { kind: "duplicate", object: s.key }); continue; }
    add("orphaned-content", legible && missing.length ? "exposed" : "review", legible ? missing.join("\n").slice(0, BIG * 4) : null, { kind: "text", object: s.key, operators: s.ops });
    if (legible) surface("Unreferenced page content", lines.join("\n"));
  }

  // Scripts and automatic actions are context, not leaks
  const js = nameTree(cos, names?.get("JavaScript")).length; const oa = cos.dict(root.get("OpenAction"));
  if (js || (oa && cos.nameOf(oa.get("S")) === "JavaScript")) add("active-content", "note", "The document contains JavaScript.");
  for (const f of findings) if (f.fields) f.fields = f.fields.map(([k, v]) => [k, String(v)]);
  return { findings, surfaces, redactQuads };
}
