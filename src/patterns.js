// SPDX-License-Identifier: Apache-2.0
// Recognizes values that are usually redacted, using check digits where a
// format has one so that ordinary numbers are not mislabelled.

const digits = (s) => s.replace(/\D/g, "");
const luhn = (s) => { let t = 0, alt = false; for (let i = s.length - 1; i >= 0; i--) { let d = +s[i]; if (alt && (d *= 2) > 9) d -= 9; t += d; alt = !alt; } return t % 10 === 0; };
const aba = (s) => { const d = [...s].map(Number); return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + d[2] + d[5] + d[8]) % 10 === 0 && /^(0[1-9]|1[0-2]|2[1-9]|3[0-2]|6[1-9]|7[0-2]|80)/.test(s); };
const iban = (s) => { const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, (c) => c.charCodeAt(0) - 55); let m = 0; for (const c of r) m = (m * 10 + +c) % 97; return m === 1; };

const RULES = [
  ["US Social Security number", /\b(?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4}\b/g],
  ["US individual taxpayer number", /\b9\d{2}[- ](?:5\d|6[0-5]|7\d|8[0-8]|9[0-24-9])[- ]\d{4}\b/g],
  ["Payment card number", /\b(?:\d[ -]?){12,18}\d\b/g, (m) => { const d = digits(m); return d.length >= 13 && d.length <= 19 && /^[2-6]/.test(d) && luhn(d); }],
  ["IBAN", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, (m) => iban(m.replace(/ /g, ""))],
  ["US bank routing number", /\b\d{9}\b/g, aba],
  ["US employer number", /\b\d{2}-\d{7}\b/g],
  ["Email address", /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g],
  ["Telephone number", /(?:\+?1[ .-]?)?(?:\(\d{3}\) ?|\b\d{3}[ .-])\d{3}[ .-]\d{4}\b/g],
  ["Date", /\b(?:\d{1,2}[/-]\d{1,2}[/-](?:19|20)?\d{2}|(?:19|20)\d{2}-\d{2}-\d{2})\b/g],
  ["Money amount", /(?:[$€£]|\bUSD ?|\bEUR ?|\bGBP ?)\d[\d,]*(?:\.\d{2})?/g],
];

export function classify(text) {
  const out = [];
  for (const [label, re, ok] of RULES) for (const m of text.matchAll(re)) if (!ok || ok(m[0])) { out.push({ label, value: m[0] }); break; }
  return out;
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
