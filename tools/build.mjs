// SPDX-License-Identifier: Apache-2.0
// Builds docs/undertext.html: the whole application in one file.
import { build } from "esbuild";
import { zipSync } from "fflate";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const P = "node_modules/pdfjs-dist/", files = {};
for (const d of ["cmaps", "standard_fonts"]) for (const f of readdirSync(P + d)) if (/\.(bcmap|pfb|ttf)$/.test(f)) files[f] = readFileSync(`${P}${d}/${f}`);
for (const f of ["jbig2.wasm", "openjpeg.wasm", "qcms_bg.wasm"]) files[f] = readFileSync(`${P}wasm/${f}`);
const packed = Buffer.from(zipSync(files, { level: 9, mtime: new Date("2026-01-01T12:00:00Z") })).toString("base64"), sample = readFileSync("web/sample.pdf").toString("base64");
const out = await build({
  entryPoints: ["web/app.js"], bundle: true, format: "iife", minify: true, write: false, target: "es2022", legalComments: "inline", charset: "utf8", loader: { ".mjs": "js" },
  external: ["node:*", "fs", "module", "url", "path"], define: { "import.meta.url": '""' }, logLevel: "error",
  plugins: [{ name: "data", setup(b) { b.onResolve({ filter: /^undertext:/ }, (a) => ({ path: a.path, namespace: "data" })); b.onLoad({ filter: /.*/, namespace: "data" }, (a) => ({ contents: a.path.endsWith("sample") ? sample : packed, loader: "text" })); } }],
});
const js = out.outputFiles[0].text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
const face = (name, file) => `@font-face{font-family:"${name}";font-weight:300 700;font-display:swap;src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource-variable/${file}`).toString("base64")}) format("woff2")}`;
const css = readFileSync("web/style.css", "utf8").replace("/*FONTS*/", () => face("Familjen Grotesk Variable", "familjen-grotesk/files/familjen-grotesk-latin-wght-normal.woff2") + face("Spline Sans Mono Variable", "spline-sans-mono/files/spline-sans-mono-latin-wght-normal.woff2"));
const hash = createHash("sha256").update(js).digest("base64");
// The browser itself enforces the promise that nothing is sent anywhere.
const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; font-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
const page = (guard) => readFileSync("web/index.html", "utf8").replace("<!--CSP-->", () => guard).replace("/*CSS*/", () => css).replace("<!--JS-->", () => `<script>${js}</script>`);
writeFileSync("docs/undertext.html", page(csp));
console.log(`docs/undertext.html ${(page(csp).length / 1048576).toFixed(1)} MB`);
