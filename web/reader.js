// SPDX-License-Identifier: Apache-2.0
// Text recognition runs in a worker, so the page stays usable meanwhile. The
// page hands over the engine and its data; nothing is fetched.
import Core from "tesseract.js-core/tesseract-core-simd-lstm.js";
import { gunzipSync } from "fflate";
import { createReader } from "../src/reader.js";

// Each part is gzip data in base64: handed over by the page, or loaded from the extension's own files.
const unpack = (b64) => gunzipSync(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
let reader = null;
self.onmessage = async ({ data }) => {
  let { id, setup, picture } = data;
  try {
    if (setup) { if (setup.files) { importScripts(...setup.files); setup = self.parts; } reader = createReader(Core, unpack(setup.engine), unpack(setup.language)); await reader; self.postMessage({ id }); return; }
    self.postMessage({ id, words: (await reader)(picture) });
  } catch (e) { self.postMessage({ id, error: e.message ?? String(e) }); }
};
