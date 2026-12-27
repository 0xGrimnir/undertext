// SPDX-License-Identifier: Apache-2.0
// Recognizes values that are usually redacted, using check digits where a
// format has one so that ordinary numbers are not mislabelled.

const digits = (s) => s.replace(/\D/g, "");
const luhn = (s) => { let t = 0, alt = false; for (let i = s.length - 1; i >= 0; i--) { let d = +s[i]; if (alt && (d *= 2) > 9) d -= 9; t += d; alt = !alt; } return t % 10 === 0; };
const aba = (s) => { const d = [...s].map(Number); return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + d[2] + d[5] + d[8]) % 10 === 0 && /^(0[1-9]|1[0-2]|2[1-9]|3[0-2]|6[1-9]|7[0-2]|80)/.test(s); };
const iban = (s) => { const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55); let m = 0; for (const c of r) m = (m * 10 + +c) % 97; return m === 1; };

const ip = (s) => s.split(".").every((n) => +n < 256 && String(+n) === n);
const DATE = String.raw`(?:\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)?\d{2}|(?:19|20)\d{2}-\d{2}-\d{2}|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (?:19|20)\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}, (?:19|20)\d{2})`;

// key, label, pattern, extra check. When a pattern has a group, the group is
// the value and the rest is the wording that introduces it.
const RULES = [
  ["ssn", "US Social Security number", /\b(?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4}\b/g],
  ["ssn", "US Social Security number", /\b(?:SSN|[Ss]ocial [Ss]ecurity(?: [Nn]o\.?| [Nn]umber)?)[^\d\n]{0,10}(\d{9})\b/g],
  ["itin", "US individual taxpayer number", /\b9\d{2}[- ](?:5\d|6[0-5]|7\d|8[0-8]|9[0-24-9])[- ]\d{4}\b/g],
  ["card", "Payment card number", /\b(?:\d[ -]?){12,18}\d\b/g, (m) => { const d = digits(m); return d.length >= 13 && d.length <= 19 && /^[2-6]/.test(d) && luhn(d); }],
  ["iban", "IBAN", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, (m) => iban(m.replace(/ /g, ""))],
  ["routing", "US bank routing number", /\b\d{9}\b/g, aba],
  ["ein", "US employer number", /\b\d{2}-\d{7}\b/g],
  ["account", "Account number", /\b(?:[Aa]ccounts?|ACCOUNT|[Aa]cct|ACCT|A\/C|a\/c|[Pp]olicy|[Mm]ember(?:ship)?|[Cc]ustomer)\b[^\d\n]{0,18}?((?:[A-Z]{1,4}-?)?\d[\d -]{3,22}\d)\b/g, (m) => digits(m).length >= 5],
  ["email", "Email address", /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g],
  ["phone", "Telephone number", /(?:\+?1[ .-]?)?(?:\(\d{3}\) ?|\b\d{3}[ .-])\d{3}[ .-]\d{4}\b/g],
  ["phone", "Telephone number", /\+(?!1\b)\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,5}\b/g, (m) => { const n = digits(m).length; return n >= 8 && n <= 15; }],
  ["birth", "Date of birth", new RegExp(String.raw`\b(?:DOB|D\.O\.B\.|[Dd]ate of [Bb]irth|[Bb]orn(?: on)?)[^\d\n]{0,8}?(${DATE})`, "g")],
  ["record", "Medical record number", /\b(?:MRN|[Mm]edical [Rr]ecord(?: [Nn]o\.?| [Nn]umber)?)[^\dA-Z\n]{0,6}([A-Z]{0,3}\d{4,12})\b/g],
  ["identity", "Passport or driver's license number", /\b(?:[Pp]assport|[Dd]river['\u2019]?s? [Ll]icense)(?: [Nn]o\.?| [Nn]umber)?[^\dA-Z\n]{0,6}([A-Z]{0,3}\d{5,12}[A-Z]?)\b/g],
  ["ip", "IP address", /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ip],
  ["date", "Date", new RegExp(String.raw`\b${DATE}\b`, "g")],
  ["money", "Money amount", /(?:[$€£]|\bUSD ?|\bEUR ?|\bGBP ?)\d[\d,]*(?:\.\d{2})?/g],
];
// Dates and amounts are common in every document, so they are offered but not suggested.
export const KINDS = [...new Map(RULES.map(([key, label]) => [key, { key, label, common: key === "date" || key === "money" }])).values()];

// Every recognized value in a piece of text. A stretch of text is given to the
// first rule that claims it, so a birth date is not also listed as a date.
export function values(text) {
  const out = [], taken = [];
  const order = [...RULES].sort((a, b) => (a[0] === "date") - (b[0] === "date"));
  for (const [key, label, re, ok] of order) for (const m of text.matchAll(re)) {
    const value = m[1] ?? m[0], from = m.index + m[0].lastIndexOf(value), to = from + value.length;
    if ((ok && !ok(value)) || taken.some(([a, z]) => from < z && to > a)) continue;
    taken.push([from, to]); out.push({ key, label, value: value.trim(), index: from });
  }
  return out.sort((a, b) => a.index - b.index);
}

export function classify(text) {
  const seen = new Set();
  return values(text).filter((v) => !seen.has(v.label) && seen.add(v.label)).map(({ label, value }) => ({ label, value }));
}

// A report about a leak must not become the next leak, so values are masked
// unless the reader asks for them.
export function mask(text) {
  return text.replace(/[\p{L}\p{N}]+/gu, (w) => /^\d+$/.test(w) ? (w.length > 3 ? "•".repeat(w.length - 2) + w.slice(-2) : "•".repeat(w.length)) : w[0] + "•".repeat(Math.max(1, w.length - 1)));
}

export const fold = (s) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim();
export const squash = (s) => fold(s).replace(/[^\p{L}\p{N}]/gu, "");

// Finds a term despite line breaks, spacing and punctuation differences.
export function contains(haystack, term) {
  const t = squash(term);
  if (t.length < 2) return false;
  if (/^\d+$/.test(t) || t.length >= 6) return squash(haystack).includes(t);
  return ` ${fold(haystack).replace(/[^\p{L}\p{N}]+/gu, " ")} `.includes(` ${fold(term).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `);
}
