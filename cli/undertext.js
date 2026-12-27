#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile, stat, readdir } from "node:fs/promises";
import { basename, join, extname } from "node:path";
import { parseArgs } from "node:util";
import { audit, openSightings, VERSION } from "../src/audit.js";
import { KINDS, findTerm, findValues, toBoxes } from "../src/redact.js";
import { repair } from "../src/repair.js";
import { shareable, toMarkdown, VERDICT } from "../src/report.js";
import { CHECKS, LEVEL_LABEL, explain } from "../src/checks.js";

const HELP = `undertext ${VERSION}
Finds content that a redacted PDF still gives away. Nothing leaves this computer.

Usage
  undertext [options] <file or folder> ...

Options
  --term <text>       Report every place where this text still occurs (repeatable)
  --terms <file>      Read such terms from a file, one per line
  --json              Print a JSON report
  --markdown          Print a Markdown report
  --reveal            Show recovered values in full (they are masked by default)
  --fix <file>        Write a repaired copy, then examine that copy
  --cover-visible     In that copy, also black out listed terms and covered values
                      that are printed in plain sight elsewhere
  --redact <list>     In that copy, also black out recognized values: "all", or
                      any of ${KINDS.map((k) => k.key).join(", ")}
  --redact-term <text> In that copy, also black out this name or phrase (repeatable)
  --searchable        Keep a text layer of the visible words in the repaired copy
  --dpi <number>      Resolution of the repaired copy (default 200)
  --no-pictures       Do not read the words in scans and other pictures, which is
                      faster but leaves them unexamined
  --password <text>   Password for an encrypted file
  --fail-on <level>   Exit with status 1 at "exposed" (default), "review" or "never"
  -h, --help          Show this text
  -v, --version       Show the version

Exit status
  0  nothing at or above the chosen level
  1  something was found at or above the chosen level
  2  a file could not be examined, or some checks did not run
`;

const fail = (m) => { console.error(`undertext: ${m}`); process.exit(2); };
let opts, files;
try {
  ({ values: opts, positionals: files } = parseArgs({ allowPositionals: true, options: {
    term: { type: "string", multiple: true, default: [] }, terms: { type: "string" }, json: { type: "boolean" }, markdown: { type: "boolean" }, reveal: { type: "boolean", default: false },
    fix: { type: "string" }, searchable: { type: "boolean", default: false }, "cover-visible": { type: "boolean", default: false }, redact: { type: "string" }, "redact-term": { type: "string", multiple: true, default: [] }, dpi: { type: "string", default: "200" }, password: { type: "string" }, "no-pictures": { type: "boolean", default: false }, "fail-on": { type: "string", default: "exposed" },
    help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" } } }));
} catch (e) { fail(e.message); }
if (opts.version) { console.log(VERSION); process.exit(0); }
if (opts.help || !files.length) { console.log(HELP); process.exit(opts.help ? 0 : 2); }
if (!["exposed", "review", "never"].includes(opts["fail-on"])) fail(`--fail-on does not accept "${opts["fail-on"]}"`);
const dpi = Number(opts.dpi); if (!(dpi >= 72 && dpi <= 600)) fail("--dpi must be between 72 and 600");

const kinds = opts.redact === undefined ? [] : opts.redact === "all" ? KINDS.map((k) => k.key) : opts.redact.split(",").map((k) => k.trim()).filter(Boolean);
for (const k of kinds) if (!KINDS.some((q) => q.key === k)) fail(`--redact does not know "${k}"`);
if ((kinds.length || opts["redact-term"].length) && !opts.fix) fail("--redact and --redact-term need --fix <file>, because the original is never changed");

const list = [];
for (const f of files) {
  const s = await stat(f).catch(() => null);
  if (!s) fail(`cannot find ${f}`);
  if (s.isDirectory()) { for (const n of (await readdir(f, { recursive: true })).sort()) if (extname(n).toLowerCase() === ".pdf") list.push(join(f, n)); } else list.push(f);
}
if (!list.length) fail("no PDF files found");
if (opts.fix && list.length > 1) fail("--fix works on one file at a time");
const terms = [...opts.term]; if (opts.terms) terms.push(...(await readFile(opts.terms, "utf8")).split(/\r?\n/));

const { env } = await import("../src/node.js");
env.encode = async (c, kind) => new Uint8Array(await c.encode(kind, kind === "jpeg" ? 88 : undefined));
const reports = []; let status = 0;
const examine = async (bytes, name, password, onPage) => audit(bytes, env, { terms, password, name, onPage, readPictures: !opts["no-pictures"] });
const show = (r) => {
  console.log(`\n${r.file.name}\n${VERDICT[r.summary.verdict]}`);
  for (const f of r.findings) {
    console.log(`\n  [${LEVEL_LABEL[f.level]}] ${CHECKS[f.check].title}${f.page ? `, page ${f.page}` : ""}`);
    console.log(`    ${explain(f)}`);
    if (f.text) for (const l of f.text.split("\n").slice(0, 12)) console.log(`      ${l}`);
    if (f.fields) for (const [k, v] of f.fields.slice(0, 20)) console.log(`      ${k}: ${v.replace(/\s+/g, " ").slice(0, 160)}`);
    if (f.kinds?.length) console.log(`    Recognized as: ${f.kinds.join(", ")}`);
  }
  for (const l of r.limits) console.log(`\n  Limit: ${l}`);
};
const grade = (r) => { if (r.summary.verdict === "incomplete") status = Math.max(status, 2); const hit = opts["fail-on"] === "review" ? r.summary.exposed + r.summary.review : r.summary.exposed; if (opts["fail-on"] !== "never" && hit && status < 2) status = 1; };

for (const f of list) {
  try {
    const bytes = new Uint8Array(await readFile(f));
    const text = new Map(), full = await examine(bytes, basename(f), opts.password, (n, lines) => text.set(n, lines));
    let r = shareable(full, { reveal: opts.reveal });
    if (opts.fix) {
      const extra = opts["cover-visible"] ? openSightings(full) : new Map(), chosen = findValues(text).filter((v) => kinds.includes(v.key));
      toBoxes(chosen.flatMap((v) => v.places), extra);
      for (const t of opts["redact-term"]) { const places = findTerm(text, t); if (!places.length) console.error(`undertext: "${t}" does not occur in the visible text`); toBoxes(places, extra); }
      const fixed = await repair(bytes, env, { dpi, searchable: opts.searchable, password: opts.password, extraBoxes: extra, pictured: opts["no-pictures"] ? new Map() : new Map([...text].map(([n, lines]) => [n, lines.filter((l) => l.pictured)])) });
      await writeFile(opts.fix, fixed.bytes);
      const after = shareable(await examine(fixed.bytes, basename(opts.fix)), { reveal: opts.reveal });
      if (!opts.json && !opts.markdown) { show(r); console.log(`\nWrote ${opts.fix} and examined it:`); }
      r = opts.json ? { before: r, after } : after; reports.push(r); grade(after);
      if (!opts.json) opts.markdown ? console.log(toMarkdown(after)) : show(after);
      continue;
    }
    reports.push(r); grade(r);
    if (opts.markdown) console.log(toMarkdown(r)); else if (!opts.json) show(r);
  } catch (e) {
    status = 2;
    const why = e.name === "PasswordException" ? "the file needs a password (use --password)" : e.message;
    reports.push({ file: { name: basename(f) }, error: why }); console.error(`undertext: ${f}: ${why}`);
  }
}
if (opts.json) console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
process.exit(status);
