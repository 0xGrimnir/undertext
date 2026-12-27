// SPDX-License-Identifier: Apache-2.0
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { unzipSync } from "fflate";
import { audit, openSightings, VERSION } from "../src/audit.js";
import { openPage } from "../src/page.js";
import { repair } from "../src/repair.js";
import { KINDS, findTerm, findValues, toBoxes } from "../src/redact.js";
import { CHECKS, LEVEL_LABEL, REMEDY, explain } from "../src/checks.js";
import { mask, squash } from "../src/patterns.js";
import { shareable, toMarkdown, VERDICT } from "../src/report.js";
import packed from "undertext:resources";
import sampleData from "undertext:sample";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); for (const [k, v] of Object.entries(props.attrs ?? {})) n.setAttribute(k, v); n.append(...kids.filter((k) => k != null)); return n; };
const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const pause = () => new Promise((r) => setTimeout(r));

// Fonts, character maps and decoders travel inside this page. Nothing is fetched.
let resources = null;
class Bundled { async fetch({ filename }) { resources ??= unzipSync(bytesOf(packed)); const d = resources[filename]; if (!d) throw new Error(`Missing resource ${filename}`); return d.slice(); } }
const env = {
  pdfjs,
  canvasFactory: (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h }),
  documentOptions: { BinaryDataFactory: Bundled, cMapUrl: "bundled/", cMapPacked: true, standardFontDataUrl: "bundled/", wasmUrl: "bundled/", useWorkerFetch: false, useSystemFonts: false },
  encode: (canvas, kind) => new Promise((ok, no) => canvas.toBlob(async (b) => (b ? ok(new Uint8Array(await b.arrayBuffer())) : no(new Error("The page picture could not be encoded."))), `image/${kind}`, 0.88)),
};

// The text recognition engine is unpacked when a page with a picture is first met.
let worker = null, asked = 0; const waiting = new Map();
function startReader() {
  const code = $("reader-code"), files = code.dataset.files?.split(" "), part = (id) => $(id).textContent;
  const w = new Worker(code.dataset.src ?? URL.createObjectURL(new Blob([code.textContent], { type: "text/javascript" })));
  const ask = (message) => new Promise((ok, no) => { const id = ++asked; waiting.set(id, { ok, no }); w.postMessage({ id, ...message }); });
  w.onmessage = ({ data }) => { const q = waiting.get(data.id); waiting.delete(data.id); data.error ? q?.no(new Error(data.error)) : q?.ok(data.words); };
  w.onerror = (e) => { e.preventDefault?.(); for (const q of waiting.values()) q.no(new Error("Text recognition could not start in this browser.")); waiting.clear(); };
  const ready = ask({ setup: files ? { files } : { engine: part("reader-engine"), language: part("reader-language") } }); ready.catch(() => {});
  return async (picture) => { await ready; return ask({ picture }); };
}
env.read = async (picture) => (worker ??= startReader())(picture);

const files = [];
let current = null, page = 1, chosen = null, reveal = false, revealed = 0, drawing = 0, stop = null, queue = Promise.resolve();

// ---------------------------------------------------------------- examining
async function examine(entry) {
  entry.state = "running"; stop = new AbortController();
  $("progress").hidden = false;
  const bar = $("progress").querySelector("i"), text = $("progress").querySelector("span");
  const onProgress = async (p) => { text.textContent = p.stage === "page" ? `Page ${p.page} of ${p.pages}` : p.stage === "revisions" ? (p.revision ? `Comparing save ${p.revision} of ${p.revisions}` : "Comparing earlier saves") : p.stage === "structure" ? "Reading the file structure" : "Opening"; if (p.stage === "page") bar.style.width = `${(p.page / p.pages) * 90}%`; };
  try {
    for (;;) {
      const text = new Map(); try { entry.report = await audit(entry.bytes, env, { password: entry.password, terms: terms(), onProgress, onPage: (n, lines) => text.set(n, lines), signal: stop.signal, name: entry.name, readPictures: () => $("pictures").checked }); entry.text = text; entry.values = findValues(text); break; }
      catch (e) { if (e.name !== "PasswordException") throw e; const p = await askPassword(entry, e.code === 2); if (p === null) throw new Error("This file needs a password."); entry.password = p; }
    }
    entry.state = "done"; entry.error = null;
  } catch (e) { entry.state = "failed"; entry.error = e.name === "AbortError" ? "The examination was stopped before it finished." : e.name === "InvalidPDFException" ? "This file is not a readable PDF." : e.message; }
  $("progress").hidden = true; bar.style.width = "0";
}

function askPassword(entry, wrong) {
  return new Promise((done) => {
    const d = $("secret"); $("secret-name").textContent = wrong ? `That password did not open ${entry.name}. Try again.` : entry.name; $("secret-value").value = "";
    d.addEventListener("close", () => done(d.returnValue === "ok" ? $("secret-value").value : null), { once: true });
    d.returnValue = ""; d.showModal();
  });
}

function add(name, bytes, isSample = false) {
  const entry = { name, bytes, isSample, state: "waiting", marks: { drawn: [], values: [], phrases: [], left: [] }, past: [] };
  files.push(entry);
  return entry;
}

async function openFiles(list) {
  const picked = [...list].filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!picked.length) { say("Choose a PDF file."); return; }
  stop?.abort();
  for (let i = files.length - 1; i >= 0; i--) if (files[i].isSample) files.splice(i, 1);
  reveal = false;
  const entries = []; for (const f of picked) entries.push(add(f.name, new Uint8Array(await f.arrayBuffer())));
  show(entries[0]);
  queue = queue.then(async () => { for (const e of entries) { if (e.state !== "waiting") continue; await examine(e); if (current === e) show(e); else fileList(); } });
}

function openSample() {
  let s = files.find((f) => f.isSample);
  if (!s) s = add("Sample: interview memorandum.pdf", bytesOf(sampleData), true);
  reveal = true; show(s);
  if (s.state === "waiting") queue = queue.then(async () => { await examine(s); if (current === s) show(s); });
}

// ---------------------------------------------------------------- showing
const say = (t) => { $("verdict").textContent = t; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function headline(r) {
  const s = r.summary;
  if (s.verdict === "exposed") return `${plural(s.exposed, "item", "items")} can be recovered from this file.`;
  return VERDICT[s.verdict];
}

function fileList() {
  $("pick").replaceChildren(...files.map((f, i) => el("option", { value: i, selected: f === current }, `${f.name}${f.state === "done" ? (f.report.summary.exposed ? ` (${f.report.summary.exposed} recoverable)` : "") : f.state === "failed" ? " (not examined)" : " (waiting)"}`)));
}

function show(entry) {
  const changed = current !== entry; current = entry;
  if (changed) { page = 1; chosen = null; lift(0); }
  fileList(); $("fixed").replaceChildren(); $("term-result").textContent = "";
  $("fix").disabled = entry.state !== "done"; $("stored-label").textContent = "As stored";
  if (entry.state === "failed") say(entry.error);
  else if (entry.state !== "done") say(`Examining ${entry.name.replace(/\.pdf$/i, "")}.`);
  else {
    say(entry.isSample ? `${plural(entry.report.summary.exposed, "item", "items")} can be recovered from this sample document.` : headline(entry.report));
    const first = entry.report.findings.find((f) => f.view && f.page); if (changed && first) page = first.page;
    if (entry.isSample && changed) { if (mode === "clean") kept = 61; else setTimeout(() => mode !== "clean" && lift(61), 60); }
  }
  if (entry.state === "done" && !changed) { const first = entry.report.findings.find((f) => f.view && f.page); if (first && !chosen) page = first.page; if (entry.isSample && mode !== "clean") lift(61); }
  listFindings(); listChecks(); listMarks(); draw();
}

function valueNode(text, long) { return el("span", { className: `v${long ? " long" : ""}` }, reveal ? text : mask(text)); }

function listFindings() {
  const box = $("findings"), r = current?.report; box.replaceChildren();
  if (!r) { box.append(el("p", { className: "none" }, current?.state === "failed" ? "Open another file, or save an unprotected copy of this one and open that." : "Results appear here when the examination finishes.")); return; }
  const top = el("div", { className: "bar" });
  top.append(el("p", {}, reveal ? "Recovered values are shown in full." : "Recovered values are masked."), el("button", { type: "button", className: "link", onclick: () => { reveal = !reveal; listFindings(); listChecks(); } }, reveal ? "Mask values" : "Show values"));
  if (r.findings.length) box.append(top);
  else box.append(el("p", { className: "none" }, r.summary.verdict === "incomplete" ? "Nothing was found, but some checks did not run. See Report." : "None of the checks found anything. Look at each page yourself before release. Words in pictures are read by text recognition, which can miss some."));
  for (const level of ["exposed", "review", "note"]) {
    const list = r.findings.filter((f) => f.level === level); if (!list.length) continue;
    box.append(el("h3", { className: `group ${level}` }, el("span", {}, LEVEL_LABEL[level]), el("span", {}, String(list.length))));
    const ol = el("ol"); box.append(ol);
    for (const f of list) {
      const on = chosen === f.id, long = (f.text?.length ?? 0) > 60;
      const row = el("button", { type: "button", className: "row", id: `f${f.id}`, attrs: { "aria-expanded": on } }, el("span", { className: "n" }, String(f.id)), el("span", { className: "t" }, CHECKS[f.check].title), el("span", { className: "p" }, f.page ? `Page ${f.page}` : f.pages?.length ? `Page ${f.pages.slice(0, 3).join(", ")}` : ""));
      if (f.text) row.append(valueNode(f.text, long));
      row.onclick = () => choose(on ? null : f);
      const li = el("li", {}, row);
      if (on) {
        const more = el("div", { className: "more" }, el("p", {}, explain(f)));
        if (f.repeats) more.append(el("p", {}, `The same text is hidden ${f.repeats} times on this page.`));
        if (f.kinds?.length) more.append(el("p", {}, `Recognized as: ${f.kinds.join(", ")}.`));
        if (f.fields) { const shown = reveal ? f.fields : shareable(r).findings.find((q) => q.id === f.id).fields; more.append(el("dl", {}, ...shown.flatMap(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]))); }
        for (const h of f.history ?? []) more.append(el("p", {}, [h.when, h.action, h.softwareAgent].filter(Boolean).join(", ")));
        if (REMEDY[f.check]) more.append(el("p", {}, REMEDY[f.check]));
        li.append(more);
      }
      ol.append(li);
    }
  }
}

function choose(f) {
  chosen = f?.id ?? null;
  listFindings();
  if (!f) { draw(); return; }
  $(`f${f.id}`)?.focus({ preventScroll: true });
  const target = f.page ?? f.pages?.[0];
  if (target) page = target;
  if (f.check === "earlier-revision" && f.end) lift(50); else if (f.view) { const need = 100 - Math.max(0, Math.min(...f.view.map((v) => v[0])) * 100 - 2); if (revealed < need) lift(need); }
  $("stored-label").textContent = f.end ? `Save ${f.revision}` : "As stored";
  draw();
}

async function docFor(entry) {
  if (!entry.doc) entry.doc = await pdfjs.getDocument({ ...env.documentOptions, data: entry.bytes.slice(), password: entry.password, verbosity: 0, isEvalSupported: false }).promise;
  return entry.doc;
}

async function draw() {
  const mine = ++drawing, entry = current; if (!entry) return;
  let doc;
  try { doc = await docFor(entry); } catch { if (mine === drawing) { $("where").textContent = "No page to show"; $("marks").replaceChildren(); for (const c of [$("printed"), $("stored")]) c.width = c.height = 0; } return; }
  if (mine !== drawing) return;
  page = Math.min(Math.max(1, page), doc.numPages);
  $("where").textContent = `Page ${page} of ${doc.numPages}`; $("prev").disabled = page <= 1; $("next").disabled = page >= doc.numPages;
  const p = await doc.getPage(page), oc = await doc.getOptionalContentConfig({ intent: "display" });
  const base = p.getViewport({ scale: 1 }), scale = Math.min(3, (($("sheet").clientWidth || 700) * Math.min(2, devicePixelRatio || 1)) / base.width);
  const view = await openPage(p, pdfjs, env.canvasFactory, { scale, ocConfig: oc });
  const found = (entry.report?.findings ?? []).filter((f) => f.page === page);
  const printed = await view.paint(); if (mine !== drawing) return;
  const pick = entry.report?.findings.find((f) => f.id === chosen);
  let stored;
  if (pick?.end) {
    const old = await pdfjs.getDocument({ ...env.documentOptions, data: entry.bytes.slice(0, pick.end), password: entry.password, verbosity: 0, isEvalSupported: false }).promise;
    if (page <= old.numPages) stored = await (await openPage(await old.getPage(page), pdfjs, env.canvasFactory, { scale })).paint();
  } else {
    const drop = new Set(found.flatMap((f) => f.liftOps ?? []));
    stored = await view.paint((i) => !drop.has(i));
    const c = stored.ctx; c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1;
    for (const f of found) if (f.text && !f.liftOps?.length && f.why && f.why !== "cover" && f.why !== "outside" && f.glyphBox) {
      const [x0, y0, x1, y1] = [f.glyphBox[0] * view.w, f.glyphBox[1] * view.h, f.glyphBox[2] * view.w, f.glyphBox[3] * view.h], h = y1 - y0;
      c.fillStyle = "#fff"; c.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, h + 4); c.fillStyle = "#c4161c"; c.font = `${Math.max(8, h * 0.78)}px "Familjen Grotesk Variable", sans-serif`; c.textBaseline = "alphabetic"; c.fillText(f.text, x0, y1 - h * 0.24, x1 - x0);
    }
  }
  if (mine !== drawing) return;
  for (const [id, src] of [["printed", printed], ["stored", stored ?? printed]]) { const c = $(id); c.width = src.canvas.width; c.height = src.canvas.height; c.getContext("2d").drawImage(src.canvas, 0, 0); }
  $("printed").setAttribute("role", "img"); $("printed").setAttribute("aria-label", `Page ${page} as printed`);
  // Numbers stand in the page margin so that they never cover the text.
  const rowsAt = [];
  const tagAt = (y) => { const near = rowsAt.filter((r) => Math.abs(r - y) < 0.016).length; rowsAt.push(y); return near; };
  $("marks").replaceChildren(...found.flatMap((f) => (f.view ?? []).flatMap((v, i) => {
    const b = el("button", { type: "button", className: chosen === f.id ? "on" : "", onclick: () => { tab("findings"); choose(f); $(`f${f.id}`)?.scrollIntoView({ block: "nearest" }); }, attrs: { "aria-label": `Finding ${f.id}: ${CHECKS[f.check].title}`, "data-level": f.level } });
    const pad = 0.003; Object.assign(b.style, { left: `${(v[0] - pad) * 100}%`, top: `${(v[1] - pad * 0.6) * 100}%`, width: `${(v[2] - v[0] + pad * 2) * 100}%`, height: `${(v[3] - v[1] + pad * 1.2) * 100}%` });
    if (i > 0) return [b];
    const t = el("button", { type: "button", className: `tag${chosen === f.id ? " on" : ""}`, onclick: b.onclick, attrs: { "data-level": f.level, "aria-hidden": "true", tabindex: "-1" } }, String(f.id));
    t.style.top = `${Math.max(0, (v[1] + v[3]) / 2) * 100}%`; t.style.setProperty("--n", tagAt((v[1] + v[3]) / 2)); return [b, t];
  })));
  paintAreas();
  if (mode !== "clean") $("marks").querySelector(".on")?.scrollIntoView({ block: "center", behavior: "smooth" });
}

function lift(v) {
  revealed = Math.max(0, Math.min(100, v)); $("lift").value = revealed;
  $("sheet").style.setProperty("--cut", `${100 - revealed}%`);
  $("sheet").dataset.at = revealed < 14 ? "printed" : revealed > 86 ? "stored" : "both";
  $("lift").setAttribute("aria-valuetext", revealed < 1 ? "As printed" : `${Math.round(revealed)} percent of the page shown as stored`);
}

function listChecks() {
  const box = $("checks"), r = current?.report; box.replaceChildren();
  if (!r) { box.append(el("p", {}, "The list of checks appears here when the examination finishes.")); return; }
  const state = { done: "Done", partial: "Partly done", "not run": "Not run", "no list given": "No terms given" };
  const facts = [["File", r.file.name], ["Size", `${r.file.bytes.toLocaleString("en-US")} bytes, ${plural(r.file.pages, "page", "pages")}`], ["Words in pictures", r.pages.some((p) => p.wordsInPictures) ? `${r.pages.reduce((s, p) => s + p.wordsInPictures, 0).toLocaleString("en-US")} read on ${plural(r.pages.filter((p) => p.wordsInPictures).length, "page", "pages")}` : "None read"], ["Saves inside", String(r.file.saves ?? "Unknown")], ["SHA-256", r.file.sha256], ["Examined", `${r.examined.slice(0, 16).replace("T", " ")} UTC with Undertext ${VERSION}`]];
  const name = r.file.name.replace(/\.pdf$/i, "").replace(/[^\w.-]+/g, "-");
  box.append(el("h2", {}, "Report"), el("p", {}, reveal ? "The report will contain recovered values in full. Treat it as confidential." : "The report will contain masked values, so it can be shared. Choose Show values under Findings to include them."),
    el("div", { className: "acts" }, el("button", { type: "button", className: "btn main", onclick: (e) => save(e.target, `${name}-report.md`, new Blob([toMarkdown(shareable(r, { reveal }))], { type: "text/markdown" })) }, "Save as Markdown"), el("button", { type: "button", className: "btn", onclick: (e) => save(e.target, `${name}-report.json`, new Blob([JSON.stringify(shareable(r, { reveal }), null, 2)], { type: "application/json" })) }, "Save as JSON")),
    el("table", { className: "facts" }, el("tbody", {}, ...facts.map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", {}, v))))));
  if (r.limits.length) box.append(el("h2", {}, "Limits of this examination"), el("ul", { className: "limits" }, ...r.limits.map((l) => el("li", {}, l))));
  box.append(el("h2", {}, "What was checked"), el("table", {}, el("tbody", {}, ...Object.entries(CHECKS).map(([k, c]) => { const n = r.findings.filter((f) => f.check === k).length, s = r.coverage[k] ?? "not run"; return el("tr", {}, el("td", {}, c.title, el("small", {}, c.scope)), el("td", {}, n ? el("span", { className: r.findings.some((f) => f.check === k && f.level === "exposed") ? "bad" : "" }, `${n} found`) : s === "done" ? "Nothing found" : state[s])); }))));
}

// ---------------------------------------------------------------- marking
// Marks are never changed in place, so Undo is a matter of going back one.
let mode = "findings";
const key = ({ page, box }) => `${page}:${box.map((v) => v.toFixed(4)).join()}`;
const mark = (change) => { const e = current; e.past.push(e.marks); e.marks = { ...e.marks, ...change }; listMarks(); paintAreas(); };
const without = (list, x) => list.filter((q) => q !== x);
// A fresh choice of a value or phrase marks all its places again.
const again = (places) => { const own = new Set(places.map(key)); return current.marks.left.filter((k) => !own.has(k)); };

function areas(e) {
  const m = e.marks, left = new Set(m.left), seen = new Set(), out = [];
  const put = (p, drawn) => { const k = key(p); if (left.has(k) && !drawn || seen.has(k)) return; seen.add(k); out.push({ ...p, drawn }); };
  for (const v of e.values ?? []) if (m.values.includes(v.id)) v.places.forEach((p) => put(p));
  for (const p of m.phrases) p.places.forEach((q) => put(q));
  for (const d of m.drawn) put(d, d);
  return out;
}

function paintAreas() {
  const box = $("areas"); if (!current) return;
  // Areas that the option in the panel adds are shown as well, so nothing in the copy is a surprise.
  const auto = ($("also").checked && current.report ? openSightings(current.report).get(page) ?? [] : []).map((b) => { const i = el("i", { className: "auto" }); place(i, b); return i; });
  box.replaceChildren(...auto, ...areas(current).filter((a) => a.page === page).map((a, i) => {
    const b = el("button", { type: "button", attrs: { "aria-label": `Remove marked area ${i + 1}` }, onclick: () => mark(a.drawn ? { drawn: without(current.marks.drawn, a.drawn) } : { left: [...current.marks.left, key(a)] }) });
    place(b, a.box); return b;
  }));
}
const place = (node, b) => Object.assign(node.style, { left: `${b[0] * 100}%`, top: `${b[1] * 100}%`, width: `${(b[2] - b[0]) * 100}%`, height: `${(b[3] - b[1]) * 100}%` });

const opened = new Set();
function listMarks() {
  const e = current, box = $("found"), m = e.marks, list = e.values ?? [], done = e.state === "done"; box.replaceChildren(); $("phrases").replaceChildren();
  const n = areas(e), on = new Set(n.map((a) => a.page)).size;
  $("count").textContent = n.length ? `${plural(n.length, "area", "areas")} marked on ${plural(on, "page", "pages")}.` : "Nothing is marked yet.";
  const more = $("also").checked && e.report ? [...openSightings(e.report).values()].reduce((s, b) => s + b.length, 0) : 0;
  if (more) $("count").textContent += ` ${plural(more, "more place", "more places")}, shown with a dashed edge, will be blacked out because ${more === 1 ? "it repeats" : "they repeat"} a covered value or a search term.`;
  $("undo").disabled = !e.past.length; $("clear").disabled = !n.length; $("repeat").hidden = !m.drawn.length || (e.report?.file.pages ?? 1) < 2; $("phrase").querySelector("button").disabled = !done;
  if (done) {
    const usual = list.filter((v) => !KINDS.find((k) => k.key === v.key).common), all = usual.length && usual.every((v) => m.values.includes(v.id));
    box.append(el("div", { className: "bar" }, el("h3", {}, "Recognized in the visible text"), usual.length ? el("button", { type: "button", className: "link", title: "Dates and amounts are left for you to choose", onclick: () => mark(all ? { values: m.values.filter((id) => !usual.some((v) => v.id === id)) } : { values: [...new Set([...m.values, ...usual.map((v) => v.id)])], left: again(usual.flatMap((v) => v.places)) }) }, all ? "Unmark all" : "Mark all but dates and amounts") : null));
    if (!list.length) box.append(el("p", {}, "No numbers, addresses or dates of a known form were recognized. Look through the pages yourself."));
    if ([...(e.text?.values() ?? [])].some((l) => l.some((x) => x.pictured))) box.append(el("p", { className: "hint" }, "This file has words in pictures. They were read by text recognition, so compare them with the page and look for any that were missed."));
  }
  for (const k of KINDS) {
    const own = list.filter((v) => v.key === k.key); if (!own.length) continue;
    const yes = own.filter((v) => m.values.includes(v.id)).length;
    const every = el("input", { type: "checkbox", checked: yes === own.length, indeterminate: yes > 0 && yes < own.length, attrs: { "aria-label": `Mark every value of this kind: ${k.label}` }, onchange: (ev) => { const ids = own.map((v) => v.id); mark(ev.target.checked ? { values: [...new Set([...m.values, ...ids])], left: again(own.flatMap((v) => v.places)) } : { values: m.values.filter((id) => !ids.includes(id)) }); } });
    const body = el("ul"), d = el("details", { open: opened.has(k.key) }, el("summary", {}, el("span", {}, k.label), el("span", {}, yes ? `${yes} of ${own.length}` : String(own.length))), body);
    const fill = () => { if (body.childNodes.length) return; body.append(...own.slice(0, 400).map((v) => el("li", {}, el("label", {}, el("input", { type: "checkbox", checked: m.values.includes(v.id), onchange: (ev) => mark(ev.target.checked ? { values: [...m.values, v.id], left: again(v.places) } : { values: without(m.values, v.id) }) }), el("span", { className: "v" }, v.value)), goTo(v.places)))); if (own.length > 400) body.append(el("li", {}, `${own.length - 400} more are not listed. The box above marks them all.`)); };
    if (d.open) fill();
    d.addEventListener("toggle", () => { if (d.open) { opened.add(k.key); fill(); } else opened.delete(k.key); });
    box.append(el("div", { className: "kind" }, every, d));
  }
  $("phrases").append(...m.phrases.map((p) => el("p", {}, el("span", {}, `${p.text}, ${plural(p.places.length, "place", "places")}`), goTo(p.places), el("button", { type: "button", className: "link", onclick: () => mark({ phrases: without(m.phrases, p) }), attrs: { "aria-label": `Remove the marks for ${p.text}` } }, "Remove"))));
}
const goTo = (places) => { const at = [...new Set(places.map((p) => p.page))]; return el("button", { type: "button", className: "link", onclick: () => { page = at[(at.indexOf(page) + 1) % at.length]; draw(); }, attrs: { "aria-label": at.length > 1 ? `Go to the next of ${at.length} pages` : `Go to page ${at[0]}` } }, at.length > 1 ? `${at.length} pages` : `Page ${at[0]}`); };

$("phrase").onsubmit = (ev) => {
  ev.preventDefault(); const field = $("phrase-text"), text = field.value.trim(); if (!text || current?.state !== "done") return;
  if (current.marks.phrases.some((p) => squash(p.text) === squash(text))) { field.value = ""; return; }
  const places = findTerm(current.text, text);
  if (!places.length) { $("count").textContent = `\u201c${text}\u201d does not occur in the visible text. If you can see it, it is part of a picture that could not be read, so draw a box over it.`; return; }
  mark({ phrases: [...current.marks.phrases, { text, places }], left: again(places) }); field.value = "";
  if (!places.some((p) => p.page === page)) { page = places[0].page; draw(); }
};
const undo = () => { const e = current; if (!e?.past.length) return; e.marks = e.past.pop(); listMarks(); paintAreas(); };
$("undo").onclick = undo;
$("also").onchange = () => { listMarks(); paintAreas(); };
$("clear").onclick = () => mark({ drawn: [], values: [], phrases: [], left: [] });
$("repeat").onclick = () => { const { box } = current.marks.drawn.at(-1), had = new Set(current.marks.drawn.map(key)); mark({ drawn: [...current.marks.drawn, ...Array.from({ length: current.report.file.pages }, (_, i) => ({ page: i + 1, box })).filter((d) => !had.has(key(d)))] }); };
const pen = (on) => { $("draw").setAttribute("aria-pressed", on); $("sheet").toggleAttribute("data-draw", on && mode === "clean"); };
$("draw").onclick = () => pen($("draw").getAttribute("aria-pressed") !== "true");
$("areas").onpointerdown = (e) => {
  if (e.target !== $("areas") || e.button !== 0 || !e.isPrimary) return;
  e.preventDefault(); const host = $("areas"), r = host.getBoundingClientRect(), entry = current, at = page;
  const spot = (q) => [Math.max(0, Math.min(1, (q.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (q.clientY - r.top) / r.height))], a = spot(e);
  const ghost = el("i"); host.append(ghost); host.setPointerCapture(e.pointerId); let b = null;
  const stopDrawing = () => { host.onpointermove = host.onpointerup = host.onpointercancel = null; removeEventListener("keydown", onKey); ghost.remove(); };
  const onKey = (k) => { if (k.key === "Escape") stopDrawing(); };
  addEventListener("keydown", onKey);
  host.onpointermove = (q) => { const z = spot(q); b = [Math.min(a[0], z[0]), Math.min(a[1], z[1]), Math.max(a[0], z[0]), Math.max(a[1], z[1])]; place(ghost, b); };
  host.onpointercancel = stopDrawing;
  host.onpointerup = () => { stopDrawing(); if (b && entry === current && at === page && (b[2] - b[0]) * r.width > 4 && (b[3] - b[1]) * r.height > 4) mark({ drawn: [...entry.marks.drawn, { page: at, box: b }] }); };
};
addEventListener("keydown", (e) => { if (mode === "clean" && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName ?? "")) { e.preventDefault(); undo(); } });

// ---------------------------------------------------------------- saving
function save(button, name, blob) {
  const label = button.textContent;
  try {
    const a = el("a", { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (e) { button.textContent = "The file could not be saved here"; setTimeout(() => { button.textContent = label; }, 4000); }
}

const terms = () => $("list").value.split(/\r?\n/).map((t) => t.trim()).filter(Boolean);

$("search").onclick = async (ev) => {
  const n = terms().length; if (!n) { $("term-result").textContent = "Enter at least one term first."; return; }
  ev.target.disabled = true; $("term-result").textContent = "Searching.";
  queue = queue.then(async () => { for (const f of files) if (f.state === "done") await examine(f); });
  await queue; ev.target.disabled = false;
  const hits = files.map((f) => [f, (f.report?.findings ?? []).filter((x) => x.check === "term-present")]), total = hits.reduce((s, [, h]) => s + h.length, 0);
  const keep = current; chosen = null; show(keep);
  $("term-result").textContent = total ? `${plural(new Set(hits.flatMap(([, h]) => h.map((x) => x.text))).size, "term", "terms")} found in ${plural(total, "place", "places")}. They are listed under Findings.` : `None of the ${plural(n, "term", "terms")} occurs in the open ${files.length === 1 ? "file" : "files"}.`;
};

$("fix").onclick = async (ev) => {
  const entry = current, r = entry.report, out = $("fixed"), b = ev.target; b.disabled = true;
  out.replaceChildren(el("p", {}, "Painting the pages."));
  try {
    await pause();
    const own = areas(entry), left = new Set(entry.marks.left), whole = (p) => p.places.every((q) => !left.has(key(q)));
    const extra = toBoxes(own, $("also").checked ? openSightings(r) : new Map());
    // The copy is searched for every value that was marked throughout.
    const gone = [...(entry.values ?? []).filter((v) => entry.marks.values.includes(v.id) && whole(v)).map((v) => v.value), ...entry.marks.phrases.filter(whole).map((p) => p.text)].filter((t) => squash(t).length > 5);
    const done = await repair(entry.bytes, env, { dpi: +$("dpi").value, searchable: $("searchable").checked, password: entry.password, extraBoxes: extra, pictured: new Map([...entry.text].map(([n, lines]) => [n, lines.filter((l) => l.pictured)])), onProgress: (p) => { out.firstChild.textContent = `Painting page ${p.page} of ${p.pages}.`; } });
    out.firstChild.textContent = "Examining the clean copy.";
    const after = await audit(done.bytes, env, { terms: [...new Set([...terms(), ...gone])], readPictures: () => $("pictures").checked, name: entry.name.replace(/^Sample: /, "").replace(/\.pdf$/i, "") + "-clean.pdf" });
    if (current !== entry) return;
    const s = after.summary, blob = new Blob([done.bytes], { type: "application/pdf" });
    out.replaceChildren(el("div", { className: "out" }, el("h2", {}, s.exposed ? `${plural(s.exposed, "item", "items")} still to deal with` : "The clean copy is ready"),
      el("p", {}, s.exposed ? "The copy still shows covered values, search terms or marked words in plain sight. Draw boxes over them, or tick the option above." : `The original had ${plural(r.summary.exposed, "recoverable item", "recoverable items")} and ${r.summary.review} to review. The copy was examined the same way and has ${s.exposed} and ${s.review}.`),
      own.length ? el("p", {}, `${plural(own.length, "marked area was", "marked areas were")} painted black. The words beneath are not in the copy.`) : null,
      el("p", {}, `${after.file.pages === 1 ? "One page" : `${after.file.pages} pages`}, ${(after.file.bytes / 1048576).toFixed(1)} MB. Look through it before you send it.`),
      el("button", { type: "button", className: "btn main", onclick: (e) => save(e.target, after.file.name, blob) }, "Save the clean copy")));
  } catch (e) { out.replaceChildren(el("p", {}, `The clean copy could not be written: ${e.message}`)); }
  finally { b.disabled = false; }
};

// ---------------------------------------------------------------- controls
let kept = 0;
const tabs = ["findings", "terms", "checks", "clean"];
function tab(name) {
  const before = mode; mode = name; const red = name === "clean";
  $("pen").hidden = !red; $("sheet").toggleAttribute("data-redact", red); document.querySelector("label.lift").hidden = red;
  if (red && before !== "clean") { kept = revealed; lift(0); } else if (!red && before === "clean") lift(kept);
  pen($("draw").getAttribute("aria-pressed") === "true"); $(`t-${name}`).scrollIntoView({ block: "nearest", inline: "nearest" });
  for (const t of tabs) { const on = t === name; $(t).hidden = !on; $(`t-${t}`).setAttribute("aria-selected", on); $(`t-${t}`).tabIndex = on ? 0 : -1; }
}
tabs.forEach((t, i) => { $(`t-${t}`).onclick = () => tab(t); $(`t-${t}`).onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const n = tabs[(i + d + tabs.length) % tabs.length]; tab(n); $(`t-${n}`).focus(); } }; });
$("file").onchange = (e) => { openFiles(e.target.files); e.target.value = ""; };
$("sample").onclick = openSample;
$("pictures").onchange = () => { if (!$("pictures").checked) return; queue = queue.then(async () => { for (const f of files) if (f.state === "done" && f.report.limits.some((l) => l.startsWith("Words in pictures were not read"))) { await examine(f); if (current === f) show(f); } }); };
$("pick").onchange = (e) => show(files[+e.target.value]);
$("prev").onclick = () => { page--; chosen = null; listFindings(); draw(); };
$("next").onclick = () => { page++; chosen = null; listFindings(); draw(); };
$("cancel").onclick = () => stop?.abort();
$("lift").oninput = (e) => lift(+e.target.value);
$("edge").onpointerdown = (e) => { e.preventDefault(); $("edge").setPointerCapture(e.pointerId); const box = $("sheet").getBoundingClientRect(); $("edge").onpointermove = (m) => lift(100 - ((m.clientX - box.left) / box.width) * 100); $("edge").onpointerup = $("edge").onpointercancel = () => { $("edge").onpointermove = null; }; };
let depth = 0;
addEventListener("dragenter", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { depth++; $("drop").hidden = false; } });
addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; $("drop").hidden = true; } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => { e.preventDefault(); depth = 0; $("drop").hidden = true; if (e.dataTransfer.files.length) openFiles(e.dataTransfer.files); });
let width = 0, timer; new ResizeObserver(() => { const w = $("sheet").clientWidth; if (Math.abs(w - width) > 40) { width = w; clearTimeout(timer); timer = setTimeout(draw, 200); } }).observe($("sheet"));
if (!matchMedia("(pointer: fine)").matches) pen(false);   // on a touch screen, dragging scrolls until drawing is switched on
lift(0); openSample();
