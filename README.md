# Undertext

Undertext examines redacted PDF files and reports the content they still give away. It also lets you mark your own redactions, and it writes a clean copy in which the hidden and the marked content no longer exist. The name comes from manuscript studies, where the undertext is the erased writing that can still be read beneath a later one.

The project site is [0xgrimnir.github.io/undertext](https://0xgrimnir.github.io/undertext/).

Scanned pages are covered as well. Undertext reads the words in scans and other pictures on the device itself, so they can be searched and redacted like ordinary text.

Everything happens on your own computer. The browser version is a single HTML file that works without a network connection, and its content security policy makes the browser refuse any attempt to send data out.

## Use it in a browser

Open **[0xgrimnir.github.io/undertext/undertext.html](https://0xgrimnir.github.io/undertext/undertext.html)**, or save that page and open your own copy without a connection. The same file is in this repository as `docs/undertext.html`. It starts with a fictional sample whose redactions each fail in a different way. Drop one or more PDFs anywhere on the page to examine your own.

- Drag the red divider, or use the **Lift the covers** slider, to compare the page as printed with the page as stored.
- Select a finding to see where it is, what hides it and how to deal with it. When a file contains an earlier save, selecting that finding shows the earlier page.
- Enter names or numbers under **Search terms** to find every place in the file where they occur.
- Open **Redact** to mark what should be blacked out. The next section describes it.

## Redact a file

Under **Redact** you can mark areas in three ways, and you can undo each step.

- Drag across the page to draw a box. A drawn box can be repeated on every page, which suits headers and case numbers.
- Tick the values that Undertext recognized in the visible text. It knows Social Security, taxpayer, employer, payment card, IBAN, routing, account, medical record, passport, license, telephone and IP numbers, email addresses, birth dates, other dates and money amounts.
- Enter a name or phrase to mark every place where it is visible, including places where it continues on the next line.

Then write a clean copy. The marked areas are painted solid black, and the words beneath them are left out of the new file. The copy is examined in the same way as the original, and it is searched for the values and phrases you marked, before you save it. The original is never changed.

## Install it as a browser extension

The extension puts the same application behind a toolbar button. It asks for no permissions, so it cannot read the pages you visit.

- **Chrome, Edge and other Chromium browsers:** unpack [undertext-chrome.zip](docs/undertext-chrome.zip), open `chrome://extensions`, switch on **Developer mode**, choose **Load unpacked** and select the folder.
- **Firefox 140 or later:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select [undertext-firefox.zip](docs/undertext-firefox.zip). Firefox removes a temporary add-on when it closes.

## Use it from the command line

Undertext needs Node.js 22.13 or later.

```sh
npm install
node cli/undertext.js filing.pdf
node cli/undertext.js filing.pdf --term "Mary Major" --json
node cli/undertext.js filing.pdf --fix filing-clean.pdf --cover-visible --searchable
node cli/undertext.js filing.pdf --fix filing-clean.pdf --redact ssn,phone,email --redact-term "Mary Major"
node cli/undertext.js ./outgoing --fail-on review
```

`--redact` takes a list of value kinds, or `all`, and `--help` names them. Recovered values are masked in the output unless you add `--reveal`. The exit status is 0 when nothing was found at the chosen level, 1 when something was found, and 2 when a file could not be examined or some checks did not run, so the command can guard a release step.

## What it checks

| Check | What it covers |
|---|---|
| Text under a cover | Text hidden by any opaque shape, pattern, picture, annotation, thick line or matching color, and text drawn invisibly |
| Picture or drawing under a cover | Scans, signatures and line work beneath an opaque shape. Words in the covered part are read and shown |
| Redaction mark not applied | Marks that a redaction tool placed and never carried out |
| Text on a hidden layer | Optional content that is switched off |
| Text outside the visible page | Text beyond the crop |
| Covered value printed elsewhere | A covered value that is still legible in another place, including inside a scan |
| Listed term still present | Your own list, searched in text, scans, comments, metadata, attachments, bookmarks, form fields and earlier saves |
| Earlier version inside the file | Each earlier save, opened and compared with the current one |
| Leftover content | Deleted pages, unused page content and unused pictures that are still stored |
| Form field value | Values that a hidden or unpainted field keeps |
| Comment or markup text | Review comments and their authors |
| Accessibility text and bookmarks | Alternate text, replacement text and titles that repeat removed words |
| Attached file | Files carried inside the PDF |
| Document information and XMP metadata | Standard and custom fields, and edit history |
| Photograph metadata | Camera, owner, time and position |
| Cropped picture stored whole | Pictures that contain more than the page shows |
| Stored page thumbnail | Miniatures that may predate the redaction |
| Box that measures the removed word | Close-fitting boxes whose width narrows down a short name |

## Scans and pictures

When a page contains a picture, or lettering that was stored as outlines, Undertext reads the words in it. The recognition engine and its English data are part of the tool, so nothing is downloaded and nothing is sent. Scans that lie on their side or upside down are turned first.

The words are then treated like the rest of the page. They are searched for your terms and for covered values, they are offered under **Redact**, and the searchable option adds them to the clean copy. If a black box was drawn over a scan, the covered part of the picture is read too, which shows what the box gives away. The clean copy is itself read again before you save it, to confirm that the marked words are gone from the picture.

Reading takes about one to five seconds for a page. It can be switched off above the results, or with `--no-pictures` on the command line, and the report then lists the pages that were not read.

Recovered values are also recognized by type. Payment cards, IBANs and US bank routing numbers are confirmed by their check digits.

Findings have three levels. **Recoverable** means that content is hidden from the reader but still in the file. **Needs review** means that something may disclose more than intended. **For information** gives context.

## How covered text is found

Each page is painted twice, once as a reader sees it and once with its text withheld. A character whose removal changes no pixel is not visible, so it is hidden, whatever hides it. The method does not depend on the color of the cover. [docs/METHOD.md](docs/METHOD.md) describes this and the other checks.

## Limits

- Text recognition makes mistakes. It can miss or misread words in faint, crooked or low-resolution scans, and it is built for printed English. It does not read handwriting dependably. Look at every page before release.
- Recognition of values follows known forms. It misses values in other forms and values that are split across two lines, so read the pages as well.
- A black box that was burned into a scan is not measured, so a tight box in a scan is not reported.
- In an encrypted file, leftover objects, tags, thumbnails and photograph metadata cannot be examined. The report says so, and the exit status reflects it.
- A clean copy keeps the size and position of each box. For a short name, a close-fitting box can still narrow the possibilities. Widen the box in the original if that matters.
- A clean copy consists of pictures. The searchable option adds the visible words back as plain text, but tags, links and form fields are not kept.
- An examination that finds nothing is not proof that a file is safe.

## Develop

```sh
npm test            # examines the 47 files in test/corpus and repairs the failing ones
npm run build       # writes docs/undertext.html and the two extension files
node tools/build.mjs out         # also leaves the unpacked extensions in the folder "out"
node tools/make_figures.mjs     # redraws the pictures on the project site
python3 tools/make_corpus.py    # rebuilds the test files (needs pikepdf, Pillow, fontTools and qpdf)
```

Every person, company and number in the test files and in the sample is fictional.

## License

Copyright 2026 Tyler L. Jones, Jones Unlimited ([ORCID 0009-0007-5393-7584](https://orcid.org/0009-0007-5393-7584)). Undertext is available under the [Apache License 2.0](LICENSE). You may change and redistribute it provided that you keep the [NOTICE](NOTICE) file. Third-party components are listed in [THIRD-PARTY.md](THIRD-PARTY.md).
