// SPDX-License-Identifier: Apache-2.0
// What each check looks for, in words a reader can act on.

export const CHECKS = {
  "covered-text": { title: "Text under a cover", scope: "Page text whose removal changes nothing on the page, whatever is hiding it." },
  "covered-graphics": { title: "Picture or drawing under a cover", scope: "Scans, signatures and line work beneath an opaque shape." },
  "unapplied-redaction": { title: "Redaction mark not applied", scope: "Marks placed by a redaction tool that were never carried out." },
  "hidden-layer-text": { title: "Text on a hidden layer", scope: "Text on a layer that is switched off." },
  "off-page-text": { title: "Text outside the visible page", scope: "Text beyond the crop of the page." },
  "visible-elsewhere": { title: "Covered value printed elsewhere", scope: "Covered values that also appear in plain sight in the same file." },
  "term-present": { title: "Listed term still present", scope: "Every place in the file where one of your own terms occurs." },
  "earlier-revision": { title: "Earlier version inside the file", scope: "Previous saves, opened and compared with the current one." },
  "orphaned-content": { title: "Leftover content", scope: "Pages, text and pictures that the document no longer uses but still stores." },
  "form-value": { title: "Form field value", scope: "Stored values that the page does not show." },
  "annotation-content": { title: "Comment or markup text", scope: "Review comments, authors and hidden notes." },
  "accessibility-text": { title: "Accessibility text", scope: "Alternate and replacement text that repeats removed words." },
  "bookmark-text": { title: "Bookmark", scope: "Bookmark titles that use words the pages do not show." },
  "embedded-file": { title: "Attached file", scope: "Files carried inside the PDF." },
  "document-metadata": { title: "Document information", scope: "Title, author, custom fields and dates." },
  "xmp-metadata": { title: "XMP metadata", scope: "The XML metadata packet, including edit history." },
  "image-metadata": { title: "Photograph metadata", scope: "Camera, owner, time and position stored in pictures." },
  "cropped-image": { title: "Cropped picture stored whole", scope: "Pictures that contain more than the page shows." },
  "page-thumbnail": { title: "Stored page thumbnail", scope: "Miniature page pictures that may predate the redaction." },
  "width-leak": { title: "Box that measures the removed word", scope: "Close-fitting boxes whose width narrows down what was removed." },
  "application-data": { title: "Private application data", scope: "Working data left behind by the authoring program." },
  "active-content": { title: "Scripts", scope: "JavaScript in the document." },
};

const LEVELS = ["exposed", "review", "note"];
export const LEVEL_LABEL = { exposed: "Recoverable", review: "Needs review", note: "For information" };
export const order = (a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || Object.keys(CHECKS).indexOf(a.check) - Object.keys(CHECKS).indexOf(b.check) || (a.page ?? 0) - (b.page ?? 0);

const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function explain(f) {
  switch (f.check) {
    case "covered-text": return {
      cover: `This text sits underneath ${f.surface}. Anyone can select and copy it.`,
      ocr: `The scan shows ${f.surface} here, but the searchable text layer still holds the words.`,
      invisible: "This text is stored with an invisible drawing mode. It can still be searched and copied.",
      color: `This text has the same color as ${f.surface} behind it. It can still be searched and copied.`,
      tiny: "This text is drawn too small to read, but it can still be copied.",
      clipped: "This text is masked by a clipping path. It can still be copied.",
    }[f.why];
    case "covered-graphics": return f.fromPicture ? `${f.surface[0].toUpperCase()}${f.surface.slice(1)} covers part of a picture that is still stored in full. These words were read from the covered part, so compare them with the page as stored.` : `${f.surface[0].toUpperCase()}${f.surface.slice(1)} covers ${f.overImage ? "part of a picture" : "a drawing"} that is still stored in full. Removing the shape shows what is underneath.`;
    case "unapplied-redaction": return f.text ? "A redaction mark was placed over this text but never applied, so the text is untouched." : "A redaction mark was placed here but never applied. No text was found under it; check for a picture.";
    case "hidden-layer-text": return "This text is on a layer that is switched off. Any reader can switch it on.";
    case "off-page-text": return "This text lies outside the visible area of the page. Changing the crop brings it back.";
    case "visible-elsewhere": return `The value covered on page ${f.from} is printed in plain sight here.`;
    case "term-present": return `Found in: ${f.where}${f.page ? `, page ${f.page}` : ""}.`;
    case "earlier-revision": return f.level === "exposed" ? `Save ${f.revision} of ${f.total} can be opened by cutting the file short. It contains ${f.lines ? `${f.lines} ${f.lines === 1 ? "line" : "lines"} of text` : "page content"} that the current version removed.` : `The file holds ${f.total} saves. Nothing visible was removed between them.`;
    case "orphaned-content": return { page: "A removed page is still stored in the file.", image: `An unused picture (${f.size} pixels) is still stored in the file.`, duplicate: "An unused copy of text that is already visible.", text: f.text ? "Unused page content is still stored in the file and holds text the pages do not show." : `Unused page content with ${f.operators} text instructions is still stored. Its font encoding is unknown, so it needs a manual look.` }[f.kind];
    case "form-value": return f.concealed ? `The field “${f.field}” is hidden but keeps this value.` : `The field “${f.field}” stores this ${f.isDefault ? "default " : ""}value, which the page does not show.`;
    case "annotation-content": return `${f.concealed ? "A hidden" : "A"} ${f.kind} annotation${f.author ? ` by ${f.author}` : ""} carries this text.`;
    case "accessibility-text": return `${f.kind} for assistive technology uses words that the page does not show.`;
    case "bookmark-text": return "This bookmark title uses words that the pages do not show.";
    case "embedded-file": return `The attached file (${kb(f.bytes)}) travels with the document.`;
    case "document-metadata": return f.level === "review" ? "The document information names people, titles or custom details." : "Only routine production details are stored.";
    case "xmp-metadata": return `The XMP packet of the ${f.scope} holds ${f.fields.length} values${f.history?.length ? ` and ${f.history.length} edit history ${f.history.length === 1 ? "entry" : "entries"}` : ""}.`;
    case "image-metadata": return "A photograph in the document kept the details its camera wrote.";
    case "cropped-image": return `About ${Math.round(f.hiddenShare * 100)}% of this picture is cropped out of view but still stored.`;
    case "page-thumbnail": return "A miniature of this page is stored separately. It may show the page before redaction.";
    case "width-leak": return `The text is gone, but the box fits the gap closely (${f.widthPt.toFixed(1)} pt wide in ${f.sizePt.toFixed(0)} pt type). For a short name, that width can narrow the possibilities to a few candidates.`;
    default: return f.text ?? "";
  }
}

export const REMEDY = {
  "covered-text": "Rebuild the page as a picture, or apply a true redaction that deletes the text.",
  "covered-graphics": "Rebuild the page as a picture so that the covered pixels no longer exist.",
  "unapplied-redaction": "Apply the redactions in the program that placed them, or rebuild the page here.",
  "hidden-layer-text": "Delete the layer, or rebuild the page.",
  "off-page-text": "Rebuild the page, which keeps only the visible area.",
  "visible-elsewhere": "Redact every occurrence, not only the one that was covered.",
  "term-present": "Remove the term from each listed place.",
  "earlier-revision": "Write a new file rather than appending to the old one.",
  "orphaned-content": "Write a new file, which leaves unused objects behind.",
  "form-value": "Clear the field value or remove the field.",
  "annotation-content": "Delete the comments before release.",
  "accessibility-text": "Edit or remove the tag text.",
  "bookmark-text": "Rename or delete the bookmark.",
  "embedded-file": "Remove the attachment.",
  "document-metadata": "Clear the document information.",
  "xmp-metadata": "Remove the XMP packet.",
  "image-metadata": "Replace the picture with a copy that has no metadata.",
  "cropped-image": "Rebuild the page, which keeps only the visible part.",
  "page-thumbnail": "Remove stored thumbnails.",
  "width-leak": "Widen the box, or use one fixed width for every redaction.",
};
