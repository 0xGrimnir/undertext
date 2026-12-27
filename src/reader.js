// SPDX-License-Identifier: Apache-2.0
// Reads the words in a picture. The recognition engine and its language data
// are handed in by the caller, so this file never opens a connection.

const heading = (w, h) => new TextEncoder().encode(`P5\n${w} ${h}\n255\n`);

/**
 * @param {Function} Core the Tesseract module factory
 * @param {Uint8Array} wasmBinary its compiled program
 * @param {Uint8Array} language trained data, already unpacked
 * @returns {Promise<(picture: {gray: Uint8Array, w: number, h: number, dpi: number, block?: boolean}) => Array>}
 */
export async function createReader(Core, wasmBinary, language) {
  const quiet = () => {}, m = await Core({ wasmBinary, print: quiet, printErr: quiet, TesseractProgress: quiet });
  m.FS.writeFile("eng.traineddata", language);
  const api = new m.TessBaseAPI();
  if (api.Init(null, "eng", 1) === -1) throw new Error("The text recognition data could not be loaded.");
  api.SetVariable("debug_file", "/dev/null");
  return ({ gray, w, h, dpi, block = false }) => {
    api.SetVariable("tessedit_pageseg_mode", block ? "6" : "3");
    const head = heading(w, h), file = new Uint8Array(head.length + gray.length); file.set(head); file.set(gray, head.length);
    m.FS.writeFile("/input", file);
    if (api.SetImageFile(1, 0) === 1) throw new Error("The picture could not be read.");
    api.SetVariable("user_defined_dpi", String(Math.round(dpi)));
    if (api.Recognize(null) !== 0) throw new Error("The picture could not be read.");
    const out = [];
    for (const row of api.GetTSVText(0).split("\n")) {
      const c = row.split("\t"); if (c[0] !== "5" || !c[11]?.trim()) continue;
      out.push({ text: c[11].trim(), sure: +c[10], line: `${c[2]}.${c[3]}.${c[4]}`, box: [+c[6], +c[7], +c[6] + +c[8], +c[7] + +c[9]] });
    }
    m.FS.unlink("/input");
    return out;
  };
}
