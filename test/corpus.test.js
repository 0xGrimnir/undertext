// SPDX-License-Identifier: Apache-2.0
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { audit, openSightings } from "../src/audit.js";
import { repair } from "../src/repair.js";
import { shareable, toMarkdown } from "../src/report.js";
import { classify, mask, contains } from "../src/patterns.js";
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
  assert.match(text, /NOTICE OF PAYMENT/); assert.doesNotMatch(text, SECRET);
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

test("values are recognised by their check digits", () => {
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
