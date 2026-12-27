// SPDX-License-Identifier: Apache-2.0
// Finds what a reader may want to black out in text that is in plain sight.
import { KINDS, contains, squash, values } from "./patterns.js";
export { KINDS };

const once = (boxes) => boxes.filter((b, i) => boxes.findIndex((q) => q.every((v, k) => Math.abs(v - b[k]) < 0.002)) === i);

/**
 * Recognized values, grouped so that each distinct value appears once.
 * @param {Map<number, Array>} text visible lines by page, as given to audit()'s onPage
 * @returns {Array<{key, label, value, places: Array<{page, box}>}>}
 */
export function findValues(text) {
  const out = new Map();
  for (const [page, lines] of text) for (const line of lines) for (const v of values(line.text)) {
    const id = `${v.key}|${squash(v.value)}`;
    if (!out.has(id)) out.set(id, { id, key: v.key, label: v.label, value: v.value, places: [] });
    const places = out.get(id).places;
    for (const box of line.find(v.value)) if (!places.some((p) => p.page === page && once([p.box, box]).length === 1)) places.push({ page, box });
  }
  const rank = new Map(KINDS.map((k, i) => [k.key, i]));
  return [...out.values()].filter((v) => v.places.length).sort((a, b) => rank.get(a.key) - rank.get(b.key));
}

/** Every visible place where a name or phrase occurs, including across a line break. */
export function findTerm(text, term) {
  const out = [], word = term.trim().split(/\s+/);
  for (const [page, lines] of text) {
    const boxes = [];
    for (const line of lines) if (contains(line.text, term) || line.has?.(term)) boxes.push(...line.find(term));
    if (word.length > 1) {
      const parts = lines.flatMap((l) => l.parts);
      for (let k = 1; k < word.length; k++) {
        const [a, b] = [word.slice(0, k).join(" "), word.slice(k).join(" ")], [sa, sb] = [squash(a), squash(b)];
        if (!sa || !sb) continue;
        for (const p of parts) if (squash(p.text).endsWith(sa) && contains(p.text, a)) for (const q of parts) {
          const h = p.box[3] - p.box[1], gap = q.box[1] - p.box[1];
          if (gap < h * 0.5 || gap > h * 3 || q.box[0] >= p.box[2] || !squash(q.text).startsWith(sb) || !contains(q.text, b)) continue;
          const first = p.find(a).at(-1), rest = q.find(b)[0];
          if (first && rest) boxes.push(first, rest);
        }
      }
    }
    for (const box of once(boxes)) out.push({ page, box });
  }
  return out;
}

/** Collects places into the form repair() takes as extraBoxes. */
export function toBoxes(places, into = new Map()) {
  for (const { page, box } of places) into.set(page, [...(into.get(page) ?? []), box]);
  return into;
}
