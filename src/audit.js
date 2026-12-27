// SPDX-License-Identifier: Apache-2.0
import { CosDocument } from "./cos.js";
import { examineObjects } from "./document.js";
import { openPage, examinePage } from "./page.js";
import { classify, contains, squash, fold } from "./patterns.js";
import { CHECKS, order } from "./checks.js";

export const VERSION = "0.3.0";
const MAX_REVISIONS = 12;
const OPEN = ["Visible page text", "Words in a picture"];            // places a reader can see

async function digest(bytes) {
  const h = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function pageText(page) {
  const tc = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
  const lines = []; let cur = "", y = null;
  for (const it of tc.items) { if (it.str === undefined) continue; const ny = Math.round(it.transform[5]); if (y !== null && ny !== y && cur) { lines.push(cur); cur = ""; } cur += it.str; y = ny; if (it.hasEOL) { lines.push(cur); cur = ""; y = null; } }
  if (cur) lines.push(cur);
  return lines.map((l) => l.trim()).filter(Boolean);
}

// Did something that used to be drawn disappear between two saves?
async function sketch(page, pdfjs, canvasFactory) {
  const v = await openPage(page, pdfjs, canvasFactory, { scale: 0.75 });
  const px = (await v.paint()).px; page.cleanup();
  return px;
}
function vanished(p, q) {
  if (p.w !== q.w || p.h !== q.h) return 0;
  let n = 0; const S = 8;
  for (let y = 0; y + S <= p.h; y += S) for (let x = 0; x + S <= p.w; x += S) { const r = [x, y, x + S, y + S]; if (p.changed(q, r, 24).n < 6) continue; if (p.stats(r).std > 12 && q.stats(r).std < 4) n++; }
  return n;
}

// Everything still in plain sight that the reader asked to have covered:
// listed terms and values that were covered in one place only.
export function openSightings(report) {
  const out = new Map();
  for (const f of report.findings) if (f.page && f.view?.length && (f.check === "visible-elsewhere" || (f.check === "term-present" && OPEN.includes(f.where)))) out.set(f.page, [...(out.get(f.page) ?? []), ...f.view]);
  return out;
}

export async function audit(bytes, env, { password, terms = [], onProgress = () => {}, onPage = () => {}, readPictures = true, signal, name = null } = {}) {
  const { pdfjs, canvasFactory, documentOptions = {} } = env;
  const started = Date.now(), findings = [], coverage = {}, limits = [];
  const stop = () => { if (signal?.aborted) throw new DOMException("The examination was cancelled.", "AbortError"); };
  const open = (data) => pdfjs.getDocument({ ...documentOptions, data: data.slice(), password, verbosity: 0, isEvalSupported: false, enableXfa: false, stopAtErrors: false }).promise;
  if (!bytes.length) throw new Error("The file is empty.");
  const sha256 = await digest(bytes);
  onProgress({ stage: "open" });
  const doc = await open(bytes);
  const oc = await doc.getOptionalContentConfig({ intent: "display" });

  let cos = null, cosError = null;
  try { cos = new CosDocument(bytes); } catch (e) { cosError = e.message; }
  const deep = cos && !cos.encrypted;
  let pre = null;
  if (deep) { try { pre = examineObjects(cos, { visibleText: "" }).redactQuads; } catch { pre = new Map(); } }

  // Pages
  const pages = [], surfaces = [], skipped = [];
  let failed = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    stop(); onProgress({ stage: "page", page: n, pages: doc.numPages });
    try {
      const page = await doc.getPage(n), view = await openPage(page, pdfjs, canvasFactory, { ocConfig: oc });
      view.oc = oc;
      const reading = typeof readPictures === "function" ? readPictures() : readPictures;
      view.read = reading && env.read ? env.read : null;
      let quads = pre?.get(n) ?? [];
      if (!deep) quads = (await page.getAnnotations({ intent: "display" })).filter((a) => a.subtype === "Redact").map((a) => ({ rects: [a.rect] }));
      const r = await examinePage(view, { redactQuads: quads });
      for (const f of r.findings) findings.push({ ...f, page: n });
      pages.push({ page: n, ...r, findings: undefined });
      r.visibleBoxes.push(...r.pictured);
      onPage(n, [...r.visibleLines, ...r.pictured]);
      if (!reading && r.images) skipped.push(n);
      if (r.unsure) limits.push(`The words in the picture on page ${n} could not be read reliably. It may be faint, handwritten or in a language other than English.`);
      if (r.readFailed) limits.push(`The pictures on page ${n} could not be read: ${r.readFailed}`);
      if (r.notes.includes("too-many-shapes")) limits.push(`Page ${n} has too many shapes to lift one by one, so covered pictures were not checked there.`);
      page.cleanup();
    } catch (e) { if (e.name === "AbortError") throw e; failed++; pages.push({ page: n, error: e.message, visibleText: "", allText: "" }); limits.push(`Page ${n} could not be examined: ${e.message}`); }
  }
  if (skipped.length) limits.push(`Words in pictures were not read on ${skipped.length === 1 ? "page" : "pages"} ${ranges(skipped)}, because reading was switched off.`);
  const inPictures = (p) => (p.pictured ?? []).map((l) => l.text).join("\n");
  const visibleText = pages.flatMap((p) => [p.visibleText, inPictures(p)]).join("\n");
  for (const p of pages) {
    surfaces.push({ where: "Visible page text", text: p.visibleText, page: p.page });
    if (p.pictured?.length) surfaces.push({ where: "Words in a picture", text: inPictures(p), page: p.page, has: (t) => p.pictured.some((l) => l.has(t)) });
    if (p.scanLayer) surfaces.push({ where: "Searchable text of a scan", text: p.scanLayer, page: p.page });
  }
  for (const f of findings) if (f.text) surfaces.push({ where: CHECKS[f.check].title, text: f.text, page: f.page });
  const state = failed === 0 ? "done" : failed === doc.numPages ? "not run" : "partial";
  for (const c of ["covered-text", "covered-graphics", "unapplied-redaction", "hidden-layer-text", "off-page-text", "visible-elsewhere", "cropped-image", "width-leak"]) coverage[c] = state;

  // Structure
  stop(); onProgress({ stage: "structure" });
  const structural = ["orphaned-content", "form-value", "annotation-content", "accessibility-text", "bookmark-text", "embedded-file", "document-metadata", "xmp-metadata", "image-metadata", "page-thumbnail", "application-data", "active-content"];
  if (deep) {
    try { const r = examineObjects(cos, { visibleText }); findings.push(...r.findings); surfaces.push(...r.surfaces); for (const c of structural) coverage[c] = "done"; for (const w of cos.warnings) limits.push(w); }
    catch (e) { for (const c of structural) coverage[c] = "not run"; limits.push(`The object structure could not be read: ${e.message}`); }
  } else {
    for (const c of structural) coverage[c] = "not run";
    limits.push(cosError ? `The object structure could not be read: ${cosError}` : "The file is encrypted, so leftover objects, tags, thumbnails and photograph metadata were not examined. Save an unencrypted copy for a full examination.");
    await viaViewer(doc, findings, surfaces, coverage, visibleText);
  }

  // Earlier saves
  stop(); onProgress({ stage: "revisions" });
  if (cos) {
    const ends = cos.revisions.slice(0, -1).filter((e) => e < bytes.length - 8), total = cos.revisions.length;
    coverage["earlier-revision"] = "done";
    if (ends.length > MAX_REVISIONS) { limits.push(`Only the ${MAX_REVISIONS} most recent of ${ends.length} earlier saves were compared.`); coverage["earlier-revision"] = "partial"; }
    const nowAll = squash(pages.map((p) => p.allText).join("\n")); let reported = false;
    const known = new Set(), latest = new Map();
    for (const end of ends.slice(-MAX_REVISIONS)) {
      stop();
      const revision = cos.revisions.indexOf(end) + 1; let old;
      onProgress({ stage: "revisions", revision, revisions: total });
      try { old = await open(bytes.subarray(0, end)); } catch { limits.push(`Save ${revision} is present but could not be opened on its own.`); coverage["earlier-revision"] = "partial"; continue; }
      const gone = []; let where = new Set(), blocks = 0;
      for (let n = 1; n <= old.numPages; n++) {
        const p = await old.getPage(n), lines = await pageText(p);
        surfaces.push({ where: `Earlier save ${revision}`, text: lines.join("\n"), page: n });
        for (const l of lines) { const k = squash(l); if (k.length > 1 && !nowAll.includes(k) && !known.has(k)) { known.add(k); gone.push(l); where.add(n); } }
        if (n <= doc.numPages && n <= 60) { if (!latest.has(n)) latest.set(n, await sketch(await doc.getPage(n), pdfjs, canvasFactory)); const v = vanished(await sketch(p, pdfjs, canvasFactory), latest.get(n)); if (v >= 3) { blocks += v; where.add(n); } } else if (n > doc.numPages) where.add(n);
      }
      if (gone.length || blocks) { reported = true; findings.push({ check: "earlier-revision", level: "exposed", text: gone.join("\n").slice(0, 4000) || null, revision, total, lines: gone.length, pages: [...where].sort((a, b) => a - b), end }); }
      await old.loadingTask.destroy();
    }
    if (total > 1 && !reported) findings.push({ check: "earlier-revision", level: "note", text: null, revision: null, total });
  } else coverage["earlier-revision"] = "not run";

  // Covered values that are also in plain sight
  const covered = findings.filter((f) => f.text && f.page && ["covered-text", "covered-graphics", "unapplied-redaction", "hidden-layer-text"].includes(f.check));
  const told = new Set();
  for (const f of covered) for (const part of f.text.split(/ \/ |\n/)) {
    const k = squash(part); if (k.length < 6 || told.has(k) || (!classify(part).length && part.trim().split(/\s+/).length < 2)) continue;
    told.add(k);
    for (const p of pages) {
      const own = findings.filter((q) => q.page === p.page && q.check !== "visible-elsewhere" && q.view).flatMap((q) => [...q.view, ...(q.glyphBox ? [q.glyphBox] : [])]);
      const view = (p.visibleBoxes ?? []).filter((v) => contains(v.text, part) || v.has?.(part)).flatMap((v) => v.find(part)).filter((b) => !own.some((m) => overlap(m, b) > 0.3));
      if (view.length) findings.push({ check: "visible-elsewhere", level: "exposed", text: part, page: p.page, from: f.page, view });
    }
  }

  // The reader's own list
  const list = [...new Set(terms.map((t) => t.trim()).filter((t) => squash(t).length > 1))];
  coverage["term-present"] = list.length ? "done" : "no list given";
  for (const term of list) for (const s of surfaces) if (contains(s.text, term) || s.has?.(term)) {
    if (findings.some((f) => f.check === "term-present" && f.text === term && f.where === s.where && f.page === s.page)) continue;
    const p = OPEN.includes(s.where) ? pages.find((q) => q.page === s.page) : null;
    findings.push({ check: "term-present", level: "exposed", text: term, where: s.where, page: s.page, view: p?.visibleBoxes?.filter((v) => !!v.pictured === (s.where === OPEN[1])).flatMap((v) => v.find(term)) });
  }

  for (const f of findings) { const src = f.text ?? (f.fields ?? []).map((x) => x[1]).join("\n"); f.kinds = src ? classify(src).filter((k) => !(f.fields && k.label === "Date")).map((k) => k.label) : []; }
  findings.sort(order);
  findings.forEach((f, i) => { f.id = i + 1; });
  const count = (l) => findings.filter((f) => f.level === l).length;
  const missed = Object.entries(coverage).filter(([, v]) => v === "not run" || v === "partial").map(([k]) => k);
  const report = {
    tool: "Undertext", version: VERSION, examined: new Date(started).toISOString(), durationMs: Date.now() - started,
    file: { name, bytes: bytes.length, sha256, pages: doc.numPages, encrypted: !!cos?.encrypted, linearized: !!cos?.linearized, saves: cos?.revisions.length ?? null },
    summary: { verdict: count("exposed") ? "exposed" : missed.length ? "incomplete" : count("review") ? "review" : "nothing-found", exposed: count("exposed"), review: count("review"), note: count("note") },
    findings, coverage, limits,
    pages: pages.map((p) => ({ page: p.page, characters: p.characters ?? 0, searchableScanCharacters: p.ocrChars ?? 0, wordsInPictures: (p.pictured ?? []).reduce((s, l) => s + l.words.length, 0), images: p.images ?? 0, width: p.width, height: p.height, error: p.error })),
  };
  await doc.loadingTask.destroy();
  return report;
}

const ranges = (list) => { const out = []; for (const n of list) { const last = out.at(-1); if (last && last[1] === n - 1) last[1] = n; else out.push([n, n]); } return out.map(([a, b]) => (a === b ? `${a}` : `${a}\u2013${b}`)).join(", "); };
function overlap(a, b) { const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]); return w > 0 && h > 0 ? (w * h) / Math.max(1e-9, (b[2] - b[0]) * (b[3] - b[1])) : 0; }

// An encrypted file is read through the viewer library, which holds the key.
async function viaViewer(doc, findings, surfaces, coverage, visibleText) {
  try {
    const { info, metadata } = await doc.getMetadata();
    const skip = new Set(["PDFFormatVersion", "Language", "EncryptFilterName", "IsLinearized", "IsAcroFormPresent", "IsXFAPresent", "IsCollectionPresent", "IsSignaturesPresent", "Custom"]);
    const fields = Object.entries({ ...info, ...(info.Custom ?? {}) }).filter(([k, v]) => !skip.has(k) && (typeof v === "string" || v?.name) && String(v?.name ?? v).trim()).map(([k, v]) => [k, String(v?.name ?? v)]);
    if (fields.length) findings.push({ check: "document-metadata", level: fields.some(([k]) => !/^(Producer|Creator|CreationDate|ModDate|Trapped)$/.test(k)) ? "review" : "note", text: null, fields });
    for (const [k, v] of fields) surfaces.push({ where: `Document information, ${k}`, text: v });
    coverage["document-metadata"] = "done";
    const xf = metadata ? [...metadata].map(([k, v]) => [k, [].concat(v).join(", ")]) : [];
    if (xf.length) findings.push({ check: "xmp-metadata", level: "review", text: null, fields: xf, scope: "document" });
    coverage["xmp-metadata"] = "done";
    const at = await doc.getAttachments();
    for (const [, a] of at instanceof Map ? at : Object.entries(at ?? {})) { findings.push({ check: "embedded-file", level: "review", text: a.filename, bytes: a.content?.length ?? 0 }); surfaces.push({ where: "Attachment name", text: a.filename }); }
    coverage["embedded-file"] = "done";
    const walk = (items) => { for (const o of items ?? []) { surfaces.push({ where: "Bookmark", text: o.title }); if ((fold(o.title).match(/[\p{L}\p{N}]{3,}/gu) ?? []).some((w) => !contains(visibleText, w))) findings.push({ check: "bookmark-text", level: "note", text: o.title }); walk(o.items); } };
    walk(await doc.getOutline()); coverage["bookmark-text"] = "done";
    for (let n = 1; n <= doc.numPages; n++) for (const a of await (await doc.getPage(n)).getAnnotations({ intent: "any" })) {
      const text = a.contentsObj?.str, author = a.titleObj?.str;
      if (a.subtype === "Widget") { const v = [].concat(a.fieldValue ?? []).join(", "); if (v && a.fieldType !== "Btn") { surfaces.push({ where: `Form field ${a.fieldName}`, text: v, page: n }); if (a.hidden || !contains(visibleText, v)) findings.push({ check: "form-value", level: a.hidden ? "exposed" : "review", text: v, field: a.fieldName, concealed: !!a.hidden, page: n }); } }
      else if (a.subtype !== "Link" && text) { findings.push({ check: "annotation-content", level: "review", text, author, kind: a.subtype, page: n, concealed: !!a.hidden }); surfaces.push({ where: `${a.subtype} annotation`, text, page: n }); }
    }
    coverage["annotation-content"] = coverage["form-value"] = "done";
  } catch { /* coverage keeps "not run" for whatever was not reached */ }
}
