# Method

## Visibility by ablation

A page is painted at two canvas pixels per point. The instruction list that the painter used is replayed to find the position, size, order and drawing state of every character, shape and picture. The page is then painted again with characters withheld. For each character, the pixels inside its own box are compared between the two pictures. If they are the same, the character is hidden.

Characters that overlap are placed in separate layers, and each layer is withheld on its own, so that a white "REDACTED" label drawn over a box does not vouch for the text beneath it. When a character is withheld, its advance width is kept, so the rest of the line does not move. A letter printed twice in the same place would hide itself from this test, so such pairs are also tested together.

The reason is worked out afterwards: a hidden layer, a position outside the page, the last opaque object painted over the character, an invisible drawing mode, a clipping path, or a matching colour.

On a page that is mostly one picture, invisible text is normal, because it is the searchable layer of a scan. That text is reported only where the scan itself shows a solid area.

## Content other than text

Opaque shapes that lie over something else are withheld together, along with all text, and the areas they covered are examined. Detail that is constant along a row or a column is removed first, so table rules and grid lines are not mistaken for content. What remains is a scan, a signature or a drawing.

## File structure

Undertext reads the file from the first byte to the last with its own object reader, including superseded and unreferenced objects and the contents of object streams.

A save counts as separate only if the file, cut at that point, holds its own set of changes. A linearized file has two end markers but one save, and it is treated as such. Each earlier save is opened by itself. Its text is compared with all text in the current version, and its pages are compared as pictures to find areas that used to hold content and are now blank or covered.

## Boxes that measure words

When text is properly removed, the gap it leaves can still identify it. Bland, Iyer and Levchenko studied this in *Story Beyond the Eye: Glyph Positions Break PDF Text Redaction* (PoPETs 2023). Undertext reports a box when it sits in a line of text, fits the gap closely and is short enough to hold a few words. It does not try to guess the missing words.

## Clean copies

Each page is painted at the chosen resolution, redaction marks are filled with solid black, and a new file is assembled from those pictures alone. With the searchable option, words that passed the visibility test and do not touch a covered area are added as an invisible text layer. The result is then examined like any other file.
