// SPDX-License-Identifier: Apache-2.0
// Draws the pictures on the project site from web/sample.pdf with the engine itself.
import { readFileSync, writeFileSync } from "node:fs";
import { env } from "../src/node.js";
import { openPage } from "../src/page.js";
import { audit } from "../src/audit.js";
const bytes = new Uint8Array(readFileSync("web/sample.pdf")), S = 2.6;
const report = await audit(bytes, env), first = report.findings.filter((f) => f.page === 1);
const doc = await env.pdfjs.getDocument({ ...env.documentOptions, data: bytes.slice(), verbosity: 0 }).promise;
const view = await openPage(await doc.getPage(1), env.pdfjs, env.canvasFactory, { scale: S });
const { OPS } = view, isText = (i, l) => l.fnArray[i] === OPS.showText || l.fnArray[i] === OPS.showSpacedText;
const lift = new Set(first.flatMap((f) => f.liftOps));
const printed = await view.paint(), stored = await view.paint((i) => !lift.has(i)), bare = await view.paint((i, l) => !isText(i, l));
const cut = async (src, [x0, y0, x1, y1], name) => { const c = env.canvasFactory(Math.round((x1 - x0) * S), Math.round((y1 - y0) * S)); c.getContext("2d").drawImage(src, -x0 * S, -y0 * S); const b = await c.encode("webp", 90); writeFileSync(`docs/figures/${name}.webp`, b); console.log(name, c.width, c.height, b.length); };
const sheet = [48, 56, 564, 610];
await cut(printed.canvas, sheet, "printed"); await cut(stored.canvas, sheet, "stored");
// Pixels that change when the text is withheld, in black, and boxes round the characters that changed nothing, in red.
const diff = env.canvasFactory(view.w, view.h), d = diff.getContext("2d"), im = d.createImageData(view.w, view.h);
for (let i = 0; i < im.data.length; i += 4) { const e = Math.max(...[0, 1, 2].map((k) => Math.abs(printed.px.d[i + k] - bare.px.d[i + k]))); im.data[i] = im.data[i + 1] = im.data[i + 2] = 255 - Math.min(255, e); im.data[i + 3] = 255; }
d.putImageData(im, 0, 0); d.strokeStyle = "#c4161c"; d.fillStyle = "rgba(196,22,28,.1)"; d.lineWidth = 3;
for (const f of first) if (f.check === "covered-text") { const [a, b, c, e] = f.glyphBox.map((v, k) => v * (k % 2 ? view.h : view.w)); d.fillRect(a, b, c - a, e - b); d.strokeRect(a, b, c - a, e - b); }
const lines = [78, 296, 520, 358];
await cut(printed.canvas, lines, "with-text"); await cut(bare.canvas, lines, "without-text"); await cut(diff, lines, "difference");
process.exit();
