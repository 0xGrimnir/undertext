// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { audit, openSightings } from "../src/audit.js";
import { findTerm, findValues, toBoxes } from "../src/redact.js";
import { repair } from "../src/repair.js";
import { shareable, toMarkdown } from "../src/report.js";
import { classify, mask, contains, values } from "../src/patterns.js";
import { env } from "../src/node.js";

env.encode = async (c, kind) => new Uint8Array(await c.encode(kind));
const load = (n) => new Uint8Array(readFileSync(new URL(`./corpus/${n}.pdf`, import.meta.url)));
const manifest = JSON.parse(readFileSync(new URL("./corpus/manifest.json", import.meta.url)));
const SECRET = /Mary Major|123-45-6789/;

for (const [name, { expect, note }] of Object.entries(manifest)) {
  test(`${name}: ${note}`, async () => {
    const r = await audit(load(name), env);
    const got = [...new Set(r.findings.filter((f) => f.level !== "note" || f.check === "width-leak").map((f) => f.check))].sort();
    assert.deepEqual(got, [...expect].sort());
  });
}

test("every leaking file is quiet after repair, with and without a text layer", async () => {
  for (const name of Object.keys(manifest).filter((n) => n.startsWith("leak"))) for (const searchable of [false, true]) {
    const before = await audit(load(name), env), fixed = await repair(load(name), env, { dpi: 100, searchable, extraBoxes: openSightings(before) });
    const after = await audit(fixed.bytes, env, { terms: name === "leak-13-cropped-page" ? ["John Stiles"] : [] });
    assert.deepEqual(after.findings.map((f) => f.check), [], `${name}, searchable ${searchable}`);
    assert.equal(after.file.saves, 1);
  }
});

test("a searchable copy keeps visible words and drops covered ones", async () => {
  const fixed = await repair(load("leak-01-black-boxes"), env, { dpi: 100, searchable: true });
  const doc = await env.pdfjs.getDocument({ ...env.documentOptions, data: fixed.bytes, verbosity: 0 }).promise;
  const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join(" ");
  assert.match(text, /NOTICE\s+OF\s+PAYMENT/); assert.doesNotMatch(text, SECRET);
});

test("listed terms are found in every part of the file", async () => {
  const where = async (n, t) => (await audit(load(n), env, { terms: [t] })).findings.filter((f) => f.check === "term-present").map((f) => f.where).join("|");
  assert.match(await where("leak-17-attachment", "123456789"), /Inside attachment/);
  assert.match(await where("leak-16-metadata", "john stiles"), /XMP metadata.*|Document information/);
  assert.match(await where("leak-15-earlier-revision", "Mary Major"), /Earlier save 1/);
  assert.match(await where("leak-19-hidden-form-field", "123-45-6789"), /Form field payee_id/);
  assert.equal(await where("clean-03-proper-redaction", "Mary Major"), "");
});

test("a masked report does not repeat recovered values", async () => {
  for (const name of Object.keys(manifest)) {
    const r = shareable(await audit(load(name), env));
    assert.doesNotMatch(JSON.stringify(r) + toMarkdown(r), SECRET, name);
  }
});

test("values are recognized by their check digits", () => {
  const kinds = (s) => classify(s).map((k) => k.label);
  assert.deepEqual(kinds("4111 1111 1111 1111"), ["Payment card number"]);
  assert.deepEqual(kinds("4111 1111 1111 1112"), []);
  assert.deepEqual(kinds("021000021"), ["US bank routing number"]);
  assert.deepEqual(kinds("GB82 WEST 1234 5698 7654 32"), ["IBAN"]);
  assert.deepEqual(kinds("000-12-3456"), []);
  assert.equal(mask("Mary 123-45-6789"), "M••• •••-••-••89");
  assert.ok(contains("Mr. O\u2019Neil Bucking-\nham", "buckingham") && !contains("unrelated anecdote", "ann"));
});

test("a locked file asks for its password and a damaged one is refused", async () => {
  await assert.rejects(audit(new Uint8Array([37, 80, 68, 70]), env));
  await assert.rejects(audit(new Uint8Array(), env), /empty/);
});

test("sensitive values are found by kind, once each", () => {
  const got = (s) => values(s).map((v) => `${v.key}:${v.value}`);
  assert.deepEqual(got("SSN: 123456789 and SSN 123-45-6789"), ["ssn:123456789", "ssn:123-45-6789"]);
  assert.deepEqual(got("DOB: 04/12/1980, seen on 05/01/2026"), ["birth:04/12/1980", "date:05/01/2026"]);
  assert.deepEqual(got("Account no. 4000 1234 56, opened by jane@example.org"), ["account:4000 1234 56", "email:jane@example.org"]);
  assert.deepEqual(got("Call (202) 555-0142 or +44 20 7946 0958"), ["phone:(202) 555-0142", "phone:+44 20 7946 0958"]);
  assert.deepEqual(got("MRN 00482913, passport number X1234567"), ["record:00482913", "identity:X1234567"]);
  assert.deepEqual(got("Host 192.0.2.44, build 1.2.3.400"), ["ip:192.0.2.44"]);
  assert.deepEqual(got("See section 12 of account rules, page 40"), []);
});

test("chosen values and names are blacked out, and their neighbors stay", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("../web/sample.pdf", import.meta.url))), text = new Map();
  await audit(bytes, env, { onPage: (n, lines) => text.set(n, lines) });
  const phone = findValues(text).filter((v) => v.key === "phone");
  assert.deepEqual(phone.map((v) => [v.value, v.places.length]), [["(202) 555-0142", 1]]);
  const name = findTerm(text, "J. Stiles"); assert.equal(name.length, 1);
  assert.deepEqual(findTerm(text, "Jane Roe"), [], "covered text is not in plain sight");
  const read = async (extraBoxes) => { const fixed = await repair(bytes, env, { dpi: 100, searchable: true, extraBoxes }); const doc = await env.pdfjs.getDocument({ ...env.documentOptions, data: fixed.bytes, verbosity: 0 }).promise; return (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join("").replace(/\s+/g, " "); };
  assert.match(await read(new Map()), /555-0142.*Stiles/);
  const after = await read(toBoxes([...phone[0].places, ...name]));
  assert.doesNotMatch(after, /555-0142|Stiles/); assert.match(after, /note taker/); assert.match(after, /Direct line/);
});

test("a phrase that continues on the next line is found on both", async () => {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.TimesRoman), p = d.addPage([400, 300]);
  p.drawText("The committee then heard from Richard", { x: 40, y: 240, size: 12, font: f });
  p.drawText("Miles, who called +1 202 555 0143 (twice).", { x: 40, y: 225, size: 12, font: f });
  p.drawText("Miles of road were surveyed.", { x: 40, y: 120, size: 12, font: f });
  const text = new Map(); await audit(await d.save(), env, { onPage: (n, lines) => text.set(n, lines) });
  const at = findTerm(text, "Richard Miles"); assert.equal(at.length, 2);
  assert.ok(at[0].box[0] > 0.4 && at[1].box[0] < 0.12 && at[1].box[1] < 0.3);
  assert.equal(findTerm(text, "Miles").length, 2);
  assert.equal(findTerm(text, "Mile").length, 0, "part of a short word is not a match");
  assert.deepEqual(findValues(text).map((v) => v.value), ["+1 202 555 0143"]);
});

const lines = async (name, options = {}) => { const text = new Map(), report = await audit(load(name), env, { ...options, onPage: (n, l) => text.set(n, l) }); return { text, report }; };

test("words in worn, sideways and outlined pages are read and can be marked", async () => {
  for (const name of ["clean-10-worn-scan", "clean-11-sideways-scan", "clean-12-outlined-lettering"]) {
    const { text, report } = await lines(name);
    assert.deepEqual(findValues(text).map((v) => `${v.key}:${v.value}`), ["ssn:123-45-6789", "email:john@example.org", "phone:(202) 555-0142", "date:14 October 2026"], name);
    assert.equal(findTerm(text, "Stiles").length, 2, name);
    assert.ok(report.pages[0].wordsInPictures > 30); assert.deepEqual(report.limits, []);
  }
  const at = findTerm((await lines("clean-11-sideways-scan")).text, "Intake form")[0].box;
  assert.ok(at[3] - at[1] > (at[2] - at[0]) * 2, "a box on a sideways scan stands upright");
});

test("words marked in a scan are gone from the picture and from its text", async () => {
  const { text } = await lines("clean-10-worn-scan"), pictured = text;
  const places = [...findValues(text).filter((v) => v.key !== "date").flatMap((v) => v.places), ...findTerm(text, "Stiles")];
  const fixed = await repair(load("clean-10-worn-scan"), env, { dpi: 150, searchable: true, pictured, extraBoxes: toBoxes(places) });
  const terms = ["Stiles", "123-45-6789", "john@example.org", "555-0142"], after = await audit(fixed.bytes, env, { terms: [...terms, "INTAKE FORM"] });
  assert.deepEqual([...new Set(after.findings.map((f) => f.text))], ["INTAKE FORM"], "only the unmarked words can still be read");
  assert.deepEqual(after.findings.map((f) => f.where).sort(), ["Searchable text of a scan", "Words in a picture"]);
});

test("words under a box on a scan are read from the stored picture", async () => {
  const r = await audit(load("leak-09-scan-under-boxes"), env);
  assert.deepEqual(r.findings.map((f) => f.text), ["Mary Major", "123-45-6789", "$62,750.00"]);
  assert.ok(r.findings.every((f) => f.fromPicture && f.level === "exposed"));
});

test("reading pictures can be switched off, and the report says so", async () => {
  const { text, report } = await lines("clean-10-worn-scan", { readPictures: false });
  assert.equal(text.get(1).length, 0); assert.match(report.limits.join(), /not read on page 1/);
});
