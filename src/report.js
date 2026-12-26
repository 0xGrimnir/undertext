// SPDX-License-Identifier: Apache-2.0
import { CHECKS, LEVEL_LABEL, REMEDY, explain } from "./checks.js";
import { mask } from "./patterns.js";

const SAFE_FIELDS = /^(Producer|Creator|CreationDate|ModDate|Trapped|Make|Model|Software|pdf:Producer|xmp:CreatorTool|xmp:\w+Date)$/;

// A copy of the report with recovered values masked, ready to be shared.
export function shareable(report, { reveal = false } = {}) {
  const r = structuredClone(report);
  if (reveal) return { ...r, masked: false };
  for (const f of r.findings) {
    if (f.text && !["active-content", "application-data"].includes(f.check)) f.text = mask(f.text);
    if (f.author) f.author = mask(f.author);
    if (f.description) f.description = mask(f.description);
    if (f.fields) f.fields = f.fields.map(([k, v]) => [k, SAFE_FIELDS.test(k) ? v : mask(v)]);
  }
  return { ...r, masked: true };
}

export const VERDICT = {
  exposed: "Hidden content can be recovered from this file.",
  incomplete: "No recoverable content was found, but some checks did not run.",
  review: "No recoverable content was found. Some items need a person to look at them.",
  "nothing-found": "None of the checks found anything.",
};

export function toMarkdown(report) {
  const o = [`# Redaction report: ${report.file.name ?? "document"}`, "", `**${VERDICT[report.summary.verdict]}**`, "",
    `| | |`, `|---|---|`, `| SHA-256 | \`${report.file.sha256}\` |`, `| Size | ${report.file.bytes.toLocaleString("en-US")} bytes, ${report.file.pages} ${report.file.pages === 1 ? "page" : "pages"} |`,
    `| Saves in the file | ${report.file.saves ?? "unknown"} |`, `| Examined | ${report.examined} |`, `| Tool | Undertext ${report.version} |`, `| Values | ${report.masked ? "masked" : "shown in full; treat this report as confidential"} |`, ""];
  for (const level of ["exposed", "review", "note"]) {
    const list = report.findings.filter((f) => f.level === level); if (!list.length) continue;
    o.push(`## ${LEVEL_LABEL[level]} (${list.length})`, "");
    for (const f of list) {
      o.push(`### ${f.id}. ${CHECKS[f.check].title}${f.page ? `, page ${f.page}` : ""}`, "", explain(f));
      if (f.repeats) o.push("", `The same text is hidden ${f.repeats} times on this page.`);
      if (f.text) o.push("", "```text", f.text.replace(/```/g, "'''"), "```");
      if (f.fields) o.push("", ...f.fields.map(([k, v]) => `- ${k}: ${v.replace(/\n/g, " ")}`));
      if (f.kinds?.length) o.push("", `Recognised as: ${f.kinds.join(", ")}.`);
      if (REMEDY[f.check]) o.push("", `Remedy: ${REMEDY[f.check]}`);
      o.push("");
    }
  }
  o.push("## What was checked", "", "| Check | Status | Scope |", "|---|---|---|", ...Object.entries(CHECKS).map(([k, c]) => `| ${c.title} | ${report.coverage[k] ?? "not run"} | ${c.scope} |`), "");
  if (report.limits.length) o.push("## Limits of this examination", "", ...report.limits.map((l) => `- ${l}`), "");
  o.push("Text that is part of a scanned picture and still legible is not read by this tool. Look at every page before release.", "");
  return o.join("\n");
}
