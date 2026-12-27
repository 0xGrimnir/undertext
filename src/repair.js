// SPDX-License-Identifier: Apache-2.0
// Writes a new PDF in which nothing hidden survives.
//
// Pages are repainted as pictures. The new file is assembled from those
// pictures alone, so no text, object, comment, layer, tag, attachment or
// earlier save from the original can be carried across by accident.

import { PDFDocument, StandardFonts, PDFName, PDFOperator, PDFNumber } from "pdf-lib";
import { openPage, examinePage } from "./page.js";
import { CosDocument } from "./cos.js";
import { examineObjects } from "./document.js";

const op = (name, ...args) => PDFOperator.of(name, args.map((a) => (typeof a === "number" ? PDFNumber.of(a) : a)));

/**
 * @param {Uint8Array} bytes
 * @param {object} env {pdfjs, canvasFactory, documentOptions, encode(canvas, kind) -> Promise<Uint8Array>}
 * @param {object} options {dpi, searchable, password, extraBoxes: Map<page, [[x0,y0,x1,y1] in page fractions]>,
 * pictured: Map<page, lines> when the words in pictures were already read by audit(), onProgress}
 */
export async function repair(bytes, env, { dpi = 200, searchable = false, password, extraBoxes = new Map(), pictured, onProgress = () => {} } = {}) {
  const { pdfjs, canvasFactory, documentOptions = {}, encode } = env;
  const doc = await pdfjs.getDocument({ ...documentOptions, data: bytes.slice(), password, verbosity: 0, isEvalSupported: false, enableXfa: false }).promise;
  const oc = await doc.getOptionalContentConfig({ intent: "display" });
  let quads = new Map();
  try { const cos = new CosDocument(bytes); if (!cos.encrypted) quads = examineObjects(cos, { visibleText: "" }).redactQuads; } catch { /* page annotations are used instead */ }
  const out = await PDFDocument.create({ updateMetadata: false });
  const font = searchable ? await out.embedFont(StandardFonts.Helvetica) : null;
  let dropped = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    onProgress({ page: n, pages: doc.numPages });
    const page = await doc.getPage(n), view = await openPage(page, pdfjs, canvasFactory, { scale: dpi / 72, ocConfig: oc });
    view.oc = oc;
    const { canvas, ctx } = await view.paint();
    const marks = quads.get(n) ?? (await page.getAnnotations({ intent: "display" })).filter((a) => a.subtype === "Redact").map((a) => ({ rects: [a.rect] }));
    const black = [];
    for (const q of marks) for (const r of q.rects) { const a = view.viewport.convertToViewportPoint(r[0], r[1]), z = view.viewport.convertToViewportPoint(r[2], r[3]); black.push([Math.min(a[0], z[0]), Math.min(a[1], z[1]), Math.max(a[0], z[0]), Math.max(a[1], z[1])]); }
    for (const r of extraBoxes.get(n) ?? []) black.push([r[0] * view.w, r[1] * view.h, r[2] * view.w, r[3] * view.h]);
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.fillStyle = "#000";
    for (const r of black) ctx.fillRect(Math.floor(r[0]) - 1, Math.floor(r[1]) - 1, Math.ceil(r[2] - r[0]) + 3, Math.ceil(r[3] - r[1]) + 3);

    const png = await encode(canvas, "png"), jpg = png.length > 700e3 ? await encode(canvas, "jpeg") : null;
    const img = jpg && jpg.length < png.length * 0.7 ? await out.embedJpg(jpg) : await out.embedPng(png);
    const W = view.w / view.scale, H = view.h / view.scale, np = out.addPage([W, H]);
    if (searchable) {
      const small = await openPage(page, pdfjs, canvasFactory, { ocConfig: oc }); small.oc = oc; small.read = pictured ? null : env.read;
      const seen = await examinePage(small, { redactQuads: [] });
      const key = np.node.newFontDictionary("Text", font.ref), ops = [op("BT"), op("Tr", 3)];
      // Words are placed one by one, so a black area removes only the words it touches.
      for (const run of [...seen.visibleBoxes, ...(pictured?.get(n) ?? seen.pictured)]) for (const [i, v] of run.words.entries()) {
        if (v.sure < 30) continue;
        const box = [v.box[0] * view.w, v.box[1] * view.h, v.box[2] * view.w, v.box[3] * view.h];
        if (black.some((b) => Math.min(b[2], box[2]) > Math.max(b[0], box[0]) && Math.min(b[3], box[3]) - Math.max(b[1], box[1]) > (box[3] - box[1]) * 0.2)) { dropped++; continue; }
        const text = [...v.text].filter((c) => { try { font.encodeText(c); return true; } catch { return false; } }).join("");
        if (!text.trim()) continue;
        const h = (v.box[3] - v.box[1]) * H, size = Math.max(1, h * 0.85), w = font.widthOfTextAtSize(text, size);
        if (h > (v.box[2] - v.box[0]) * W * 3 && text.length > 3) continue;              // vertical runs are left to the picture
        ops.push(op("Tz", Math.max(5, Math.min(400, (((v.box[2] - v.box[0]) * W) / Math.max(w, 0.01)) * 100))), op("Tf", key, size), op("Tm", 1, 0, 0, 1, v.box[0] * W, H - v.box[3] * H + h * 0.2), op("Tj", font.encodeText(i < run.words.length - 1 ? `${text} ` : text)));
      }
      ops.push(op("ET")); np.pushOperators(...ops);
    }
    np.drawImage(img, { x: 0, y: 0, width: W, height: H });
    page.cleanup();
  }
  await doc.loadingTask.destroy();
  out.context.trailerInfo.Info = undefined;
  out.catalog.delete(PDFName.of("Metadata"));
  return { bytes: await out.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false }), droppedWords: dropped };
}
