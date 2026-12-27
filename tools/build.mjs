// SPDX-License-Identifier: Apache-2.0
// Builds docs/undertext.html, which is the whole application in one file, and
// the browser extensions, which hold the same application as separate files.
//   node tools/build.mjs [folder]    also leaves the unpacked extensions in that folder
import { build } from "esbuild";
import { gzipSync, zipSync } from "fflate";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const P = "node_modules/pdfjs-dist/", files = {};
for (const d of ["cmaps", "standard_fonts"]) for (const f of readdirSync(P + d)) if (/\.(bcmap|pfb|ttf)$/.test(f)) files[f] = readFileSync(`${P}${d}/${f}`);
for (const f of ["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm"]) files[f] = readFileSync(`${P}wasm/${f}`);
const stamp = new Date(2026, 0, 1, 12);
const packed = Buffer.from(zipSync(files, { level: 9, mtime: stamp })).toString("base64"), sample = readFileSync("web/sample.pdf").toString("base64");
const out = await build({
  entryPoints: ["web/app.js"], bundle: true, format: "iife", minify: true, write: false, target: "es2022", legalComments: "inline", charset: "utf8", loader: { ".mjs": "js" },
  external: ["node:*", "fs", "module", "url", "path"], define: { "import.meta.url": '""' }, logLevel: "error",
  plugins: [{ name: "data", setup(b) { b.onResolve({ filter: /^undertext:/ }, (a) => ({ path: a.path, namespace: "data" })); b.onLoad({ filter: /.*/, namespace: "data" }, (a) => ({ contents: a.path.endsWith("sample") ? sample : packed, loader: "text" })); } }],
});
const safe = (t) => t.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--"), js = safe(out.outputFiles[0].text);
// Text recognition: a worker script, and its engine and language data as one archive.
const reader = safe((await build({ entryPoints: ["web/reader.js"], bundle: true, format: "iife", minify: true, write: false, target: "es2022", legalComments: "inline", charset: "utf8", external: ["node:*", "fs", "path", "crypto"], define: { __dirname: '""', __filename: '""' }, logLevel: "error" })).outputFiles[0].text);
const parts = { engine: Buffer.from(gzipSync(readFileSync("node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm"), { level: 9, mtime: 0 })), language: readFileSync("node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz") };
const plain = (id, text, more = "") => `<script type="text/plain" id="${id}"${more}>${text}</script>`;
const data = [plain("reader-code", reader), ...Object.entries(parts).map(([k, v]) => plain(`reader-${k}`, v.toString("base64")))].join("\n");
const face = (name, file) => `@font-face{font-family:"${name}";font-weight:300 700;font-display:swap;src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource-variable/${file}`).toString("base64")}) format("woff2")}`;
const css = readFileSync("web/style.css", "utf8").replace("/*FONTS*/", () => face("Familjen Grotesk Variable", "familjen-grotesk/files/familjen-grotesk-latin-wght-normal.woff2") + face("Spline Sans Mono Variable", "spline-sans-mono/files/spline-sans-mono-latin-wght-normal.woff2"));
const hash = createHash("sha256").update(js).digest("base64");
// The browser itself enforces the promise that nothing is sent anywhere.
const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; font-src data: blob:; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
const page = (guard) => readFileSync("web/index.html", "utf8").replace("<!--CSP-->", () => guard).replace("/*CSS*/", () => css).replace("<!--DATA-->", () => data).replace("<!--JS-->", () => `<script>${js}</script>`);
writeFileSync("docs/undertext.html", page(csp));
console.log(`docs/undertext.html ${(page(csp).length / 1048576).toFixed(1)} MB`);

// The extensions ask for no permissions. An extension page may not hold inline
// scripts, so the script and the styles are files of their own.
const { version, description } = JSON.parse(readFileSync("package.json", "utf8")), text = (s) => new TextEncoder().encode(s);
const icons = Object.fromEntries([16, 32, 48, 128].map((n) => [n, `icons/${n}.png`]));
const manifest = (own) => ({
  manifest_version: 3, name: "Undertext", version, description, homepage_url: "https://github.com/0xGrimnir/undertext", icons,
  action: { default_title: "Open Undertext", default_icon: icons },
  content_security_policy: { extension_pages: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data: blob:; worker-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'" }, ...own,
});
const kinds = {
  chrome: { minimum_chrome_version: "120", background: { service_worker: "open.js" } },
  firefox: { background: { scripts: ["open.js"] }, browser_specific_settings: { gecko: { id: "undertext@0xgrimnir.github.io", strict_min_version: "140.0", data_collection_permissions: { required: ["none"] } }, gecko_android: { strict_min_version: "142.0" } } },
};
const shell = readFileSync("web/index.html", "utf8").replace("<!--CSP-->\n", "").replace("<style>/*CSS*/</style>", '<link rel="stylesheet" href="undertext.css">').replace("<!--DATA-->", () => plain("reader-code", "", ' data-src="reader.js" data-files="reader-engine.js reader-language.js"')).replace("<!--JS-->", '<script src="undertext.js"></script>');
for (const [kind, own] of Object.entries(kinds)) {
  const set = { "manifest.json": text(`${JSON.stringify(manifest(own), null, 2)}\n`), "undertext.html": text(shell), "undertext.css": text(css), "undertext.js": text(js), "reader.js": text(reader), ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [`reader-${k}.js`, text(`(self.parts ??= {}).${k} = "${v.toString("base64")}";\n`)])), "open.js": readFileSync("extension/open.js"), LICENSE: readFileSync("LICENSE"), NOTICE: readFileSync("NOTICE"), "THIRD-PARTY.md": readFileSync("THIRD-PARTY.md"), ...Object.fromEntries(Object.values(icons).map((f) => [f, readFileSync(`extension/${f}`)])) };
  const zip = zipSync(Object.fromEntries(Object.entries(set).map(([k, v]) => [k, new Uint8Array(v)])), { level: 9, mtime: stamp });
  writeFileSync(`docs/undertext-${kind}.zip`, zip); console.log(`docs/undertext-${kind}.zip ${(zip.length / 1048576).toFixed(1)} MB`);
  if (process.argv[2]) for (const [k, v] of Object.entries(set)) { mkdirSync(`${process.argv[2]}/${kind}/icons`, { recursive: true }); writeFileSync(`${process.argv[2]}/${kind}/${k}`, v); }
}
