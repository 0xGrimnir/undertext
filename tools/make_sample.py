#!/usr/bin/env python3
"""Builds web/sample.pdf, a fictional memorandum whose redactions all fail differently."""
import os, sys, random
import pikepdf
from pikepdf import Name, Dictionary, Array, String
sys.argv = [sys.argv[0], "/tmp/undertext-corpus-scratch"]
sys.path.insert(0, os.path.dirname(__file__))
from make_corpus import esc, box, img_xobj
from PIL import Image, ImageDraw, ImageFont

def t(x, y, s, size=10.5, font="F2", color="0.08 g"):
    return f"q {color} BT /{font} {size} Tf 1 0 0 1 {x} {y} Tm ({esc(s)}) Tj ET Q\n"

L = 84
p1 = t(L, 712, "Internal review", 9, "F3") + t(L, 698, "Prepared for the board", 9)
p1 += "q 0.6 w 84 684 m 528 684 l S Q\n"
p1 += t(L, 640, "Memorandum of interview", 21, "F2")
rows = [("Date", "14 October 2026"), ("Witness", "Jane Roe"), ("Employee no.", "SSN 123-45-6789"), ("Direct line", "(202) 555-0142"), ("Present", "J. Stiles, note taker")]
y = 604
for k, v in rows:
    p1 += t(L, y, k, 10, "F3") + t(184, y, v); y -= 19
p1 += box(181, 604 - 19 - 4, 132, 14) + box(181, 604 - 38 - 4, 132, 14)
body = ["The witness joined the finance group in March 2019 and reported to the controller.",
        "She states that Richard Miles instructed her to split invoices above the approval limit.",
        "The payments went to Example Supply Company, account 4000 1234 56, between May and August.",
        "She kept copies of nine approvals and offered them to internal audit on 2 September."]
y = 480
for b in body:
    p1 += t(L, y, b, 11); y -= 20
from reportlab.pdfbase.pdfmetrics import stringWidth as W
def cover(line, words, y, color="0 g"):
    a = L + W(line[:line.index(words)], "Times-Roman", 11); return box(round(a - 1.5, 2), y - 4, round(W(words, "Times-Roman", 11) + 3, 2), 14, color)
p1 += cover(body[1], "Richard Miles", 460) + cover(body[2], "Example Supply Company, account 4000 1234 56", 440, "1 g")
p1 += t(L, 372, "Assessment", 13) 
p1 += t(L, 350, "The account is consistent with the ledger. A second interview is recommended.", 11)
p1 += t(L, 330, "The amount approved for recovery is $62,750.00, subject to a vote of the board.", 11)
p1 += t(L, 262, "Signed for the record", 10, "F3")
random.seed(4)
sig = "q 0.05 0.12 0.4 RG 1.3 w 92 222 m 104 262 112 196 122 236 c 128 256 134 214 146 232 c 156 246 160 210 172 230 c 184 250 190 206 206 234 c 216 246 236 226 262 238 c S Q\n"
p1 += sig + box(86, 208, 184, 42) + "q 0.5 w 84 202 m 300 202 l S Q\n"
p2 = t(L, 712, "Internal review", 9, "F3") + "q 0.6 w 84 700 m 528 700 l S Q\n" + t(L, 660, "Exhibit A: scanned approval form", 15)
p2 += "q 444 0 0 300 84 330 cm /Im1 Do Q\n" + t(L, 296, "Copy supplied by the witness. The form was later withdrawn by Richard Miles.", 11)

im = Image.new("RGB", (1332, 900), (247, 245, 239)); d = ImageDraw.Draw(im); f = ImageFont.load_default(size=34); g = ImageFont.load_default(size=26)
d.rectangle([20, 20, 1311, 879], outline=(90, 90, 90), width=3)
for i, (a, b) in enumerate([("Vendor", "Example Supply Company"), ("Bank account", "4000 1234 56"), ("Amount", "$24,900.00"), ("Approved by", "R. Miles")]):
    yy = 110 + i * 170; d.text((70, yy), a, fill=(110, 110, 110), font=g); d.text((420, yy - 6), b, fill=(30, 30, 40), font=f); d.line([420, yy + 50, 1240, yy + 50], fill=(150, 150, 150), width=2)
p2 += box(84 + 415 / 3, 330 + 300 - (104 + 170 + 44) / 3, 90, 17)

pdf = pikepdf.new()
F = lambda b: pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name("/" + b), Encoding=Name.WinAnsiEncoding))
fonts = Dictionary(F2=F("Times-Roman"), F3=F("Helvetica"))
for c, xo, annots in ((p1, None, True), (p2, img_xobj(pdf, im, "JPEG"), False)):
    res = Dictionary(Font=fonts)
    if xo is not None: res.XObject = Dictionary(Im1=xo)
    pg = Dictionary(Type=Name.Page, MediaBox=Array([0, 0, 612, 792]), Resources=res, Contents=pdf.make_stream(c.encode("latin-1")))
    if annots:
        a = L + W("The amount approved for recovery is ", "Times-Roman", 11)
        x0, x1 = a - 1.5, a + W("$62,750.00", "Times-Roman", 11) + 1.5
        pg.Annots = Array([pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Redact, Rect=Array([x0, 326, x1, 340]), QuadPoints=Array([x0, 340, x1, 340, x0, 326, x1, 326]), F=4)),
                           pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([540, 455, 558, 473]), F=2, T=String("J. Stiles"), Contents=String("Remove Mr. Miles's name before this goes to opposing counsel.")))])
    pdf.pages.append(pikepdf.Page(pdf.make_indirect(pg)))
pdf.docinfo["/Title"] = String("Roe interview, unredacted draft 3")
pdf.docinfo["/Author"] = String("John Stiles")
pdf.docinfo["/Producer"] = String("Example PDF Writer 5.1")
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "sample.pdf")
pdf.save(out, static_id=True, compress_streams=True)
print(os.path.getsize(out))
