// SPDX-License-Identifier: Apache-2.0
// Node.js environment for the engine.
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
Object.assign(globalThis, { DOMMatrix: globalThis.DOMMatrix ?? DOMMatrix, ImageData: globalThis.ImageData ?? ImageData, Path2D: globalThis.Path2D ?? Path2D });
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
export const env = {
  pdfjs,
  canvasFactory: (w, h) => createCanvas(w, h),
  documentOptions: { standardFontDataUrl: join(root, "standard_fonts/"), cMapUrl: join(root, "cmaps/"), cMapPacked: true, wasmUrl: join(root, "wasm/"), iccUrl: join(root, "iccs/") },
};

// Reads the words in a picture. The engine is loaded when it is first needed.
let reader = null;
env.read = async (picture) => {
  reader ??= (async () => {
    const req = createRequire(import.meta.url), { createReader } = await import("./reader.js");
    return createReader(req("tesseract.js-core/tesseract-core-simd-lstm.js"), readFileSync(req.resolve("tesseract.js-core/tesseract-core-simd-lstm.wasm")), gunzipSync(readFileSync(join(dirname(req.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int", "eng.traineddata.gz"))));
  })();
  return (await reader)(picture);
};
