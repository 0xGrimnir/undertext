// SPDX-License-Identifier: Apache-2.0
// Node.js environment for the engine.
import { createCanvas, DOMMatrix, ImageData, Path2D } from "@napi-rs/canvas";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
Object.assign(globalThis, { DOMMatrix: globalThis.DOMMatrix ?? DOMMatrix, ImageData: globalThis.ImageData ?? ImageData, Path2D: globalThis.Path2D ?? Path2D });
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
export const env = {
  pdfjs,
  canvasFactory: (w, h) => createCanvas(w, h),
  documentOptions: { standardFontDataUrl: join(root, "standard_fonts/"), cMapUrl: join(root, "cmaps/"), cMapPacked: true, wasmUrl: join(root, "wasm/"), iccUrl: join(root, "iccs/") },
};
