#!/usr/bin/env python3
"""Builds the Undertext test corpus.

Every file isolates one way a redaction can fail (or one ordinary construction
that must not be reported). All names, numbers and addresses are fictional.
Requires pikepdf, Pillow, fontTools and the qpdf command line tool.
"""
import io, json, os, subprocess, sys, zlib
import pikepdf
from pikepdf import Name, Dictionary, Array, String, Stream
from PIL import Image, ImageDraw, ImageFont

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "test", "corpus")
os.makedirs(OUT, exist_ok=True)
MANIFEST = {}

SSN = "123-45-6789"          # a well-known specimen number
NAME = "Mary Major"
LINES = [
    (72, 700, "NOTICE OF PAYMENT"),
    (72, 670, "The parties agree to the terms recorded below."),
    (72, 646, "Payee:"), (72, 622, "Identifier:"), (72, 598, "Amount:"),
    (72, 560, "This paragraph is ordinary visible text and must never be reported."),
]


def esc(s):
    return s.replace("\\", r"\\").replace("(", r"\(").replace(")", r"\)")


def T(x, y, s, size=12, font="F1", color="0 g", mode=None):
    tr = f"{mode} Tr " if mode is not None else ""
    return f"q {color} BT /{font} {size} Tf {tr}1 0 0 1 {x} {y} Tm ({esc(s)}) Tj ET Q\n"


def box(x, y, w, h, color="0 g"):
    return f"q {color} {x} {y} {w} {h} re f Q\n"


def base():
    return "".join(T(x, y, s) for x, y, s in LINES)


SECRETS = T(150, 646, NAME) + T(150, 622, SSN) + T(150, 598, "$62,750.00")
BOXES = box(146, 642, 120, 15) + box(146, 618, 120, 15) + box(146, 594, 120, 15)


def new(content, resources=None, mediabox=(0, 0, 612, 792), extra=None):
    pdf = pikepdf.new()
    fonts = Dictionary(
        F1=pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding)),
        F2=pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name("/Times-Roman"), Encoding=Name.WinAnsiEncoding)),
    )
    res = Dictionary(Font=fonts)
    for k, v in (resources(pdf) if resources else {}).items():
        res[k] = v
    page = Dictionary(Type=Name.Page, MediaBox=Array(list(mediabox)), Resources=res,
                      Contents=pdf.make_stream(content.encode("latin-1")))
    for k, v in (extra(pdf) if extra else {}).items():
        page[k] = v
    pdf.pages.append(pikepdf.Page(pdf.make_indirect(page)))
    return pdf


def save(pdf, name, expect, note, objstm=False, **kw):
    path = os.path.join(OUT, name + ".pdf")
    pdf.save(path, static_id=True,
             object_stream_mode=pikepdf.ObjectStreamMode.generate if objstm else pikepdf.ObjectStreamMode.disable, **kw)
    MANIFEST[name] = {"expect": expect, "note": note}
    return path


def img_xobj(pdf, im, fmt="PNG", exif=None):
    if fmt == "JPEG":
        b = io.BytesIO()
        im.convert("RGB").save(b, "JPEG", quality=90, **({"exif": exif} if exif else {}))
        s = pdf.make_stream(b.getvalue())
        s.Filter = Name.DCTDecode
    else:
        s = pdf.make_stream(im.convert("RGB").tobytes())
    s.Type, s.Subtype = Name.XObject, Name.Image
    s.Width, s.Height = im.size
    s.ColorSpace, s.BitsPerComponent = Name.DeviceRGB, 8
    return s


def scan(lines, boxes=(), size=(1224, 1584)):
    im = Image.new("RGB", size, "white")
    d = ImageDraw.Draw(im)
    f = ImageFont.load_default(size=24)
    for x, y, s in lines:
        d.text((x * 2, (792 - y) * 2 - 24), s, fill="black", font=f)
    for x, y, w, h in boxes:
        d.rectangle([x * 2, (792 - y - h) * 2, (x + w) * 2, (792 - y) * 2], fill="black")
    return im


ALL = LINES + [(150, 646, NAME), (150, 622, SSN), (150, 598, "$62,750.00")]
BX = [(146, 642, 120, 15), (146, 618, 120, 15), (146, 594, 120, 15)]

# ---------------------------------------------------------------- leaks
save(new(base() + SECRETS + BOXES), "leak-01-black-boxes", ["covered-text"], "Filled black rectangles drawn after live text")

line = "Payment is due to Mary Major of 14 Example Street by Friday."
save(new(base() + T(72, 520, line) + box(169.4, 516, 179.4, 15)), "leak-02-partial-run", ["covered-text"],
     "The box covers a few words in the middle of one long text run")

save(new(base() + SECRETS + box(146, 642, 120, 15, "1 g") + box(146, 618, 120, 15, "1 g") + box(146, 594, 120, 15, "1 g")),
     "leak-03-whiteout", ["covered-text"], "White rectangles over live text")


def hatch(pdf):
    p = pdf.make_stream(b"0.85 g 0 0 6 6 re f 0 G 1.2 w 0 0 m 6 6 l S")
    p.Type, p.PatternType, p.PaintType, p.TilingType = Name.Pattern, 1, 1, 1
    p.BBox, p.XStep, p.YStep, p.Resources = Array([0, 0, 6, 6]), 6, 6, Dictionary()
    return {"/Pattern": Dictionary(P1=p)}


save(new(base() + SECRETS + "q /Pattern cs /P1 scn 146 642 120 15 re f 146 618 120 15 re f 146 594 120 15 re f Q\n", hatch),
     "leak-04-hatched-cover", ["covered-text"], "Hatched pattern boxes over live text")


def photo(pdf):
    im = Image.effect_noise((240, 126), 90).convert("RGB")
    return {"/XObject": Dictionary(Im1=img_xobj(pdf, im))}


save(new(base() + SECRETS + "q 120 0 0 63 146 594 cm /Im1 Do Q\n", photo), "leak-05-image-cover", ["covered-text"],
     "A picture placed over live text")


def square(pdf):
    ap = pdf.make_stream(b"0 g 0 0 120 63 re f")
    ap.Type, ap.Subtype, ap.BBox, ap.Resources = Name.XObject, Name.Form, Array([0, 0, 120, 63]), Dictionary()
    return {"/Annots": Array([pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Square, Rect=Array([146, 594, 266, 657]),
            IC=Array([0, 0, 0]), F=4, AP=Dictionary(N=ap)))])}


save(new(base() + SECRETS, extra=square), "leak-06-square-annotation", ["covered-text"], "A black Square annotation over live text")


def redact(pdf):
    return {"/Annots": Array([pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Redact, Rect=Array([146, 618, 266, 633]),
            QuadPoints=Array([146, 633, 266, 633, 146, 618, 266, 618]), IC=Array([0, 0, 0]), F=4))])}


save(new(base() + SECRETS, extra=redact), "leak-07-unapplied-redact", ["unapplied-redaction"], "Redaction mark never applied")
save(new(base() + SECRETS, extra=redact), "leak-08-unapplied-redact-objstm", ["unapplied-redaction"],
     "The same mark stored inside a compressed object stream", objstm=True)

save(new("q 612 0 0 792 0 0 cm /Im1 Do Q\n" + BOXES, lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, scan(ALL)))}),
     "leak-09-scan-under-boxes", ["covered-graphics"], "Vector boxes drawn over an unredacted scan")

sig = "q 0 0 0.4 RG 1.5 w 150 520 m 170 560 180 500 200 530 c 215 552 225 505 250 535 c 262 548 280 510 300 528 c S Q\n"
save(new(base() + sig + box(140, 500, 170, 55)), "leak-10-signature-under-box", ["covered-graphics"], "A vector signature under a black box")

ocr = "".join(T(x, y, s, mode=3) for x, y, s in ALL)
save(new("q 612 0 0 792 0 0 cm /Im1 Do Q\n" + ocr, lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, scan(ALL, BX)))}),
     "leak-11-ocr-layer-survives", ["covered-text"], "Boxes are burned into the scan but the OCR text layer was kept")

save(new(base() + T(150, 646, NAME, color="1 g") + T(150, 622, SSN, color="1 g")), "leak-12-white-on-white", ["covered-text"],
     "Text recolored to match the page")


def crop(pdf):
    return {"/CropBox": Array([0, 580, 612, 792])}


save(new(base() + SECRETS + T(72, 300, "Sealed exhibit: witness John Stiles"), extra=crop), "leak-13-cropped-page", ["off-page-text"],
     "The page was cropped and the hidden part kept its text")


def ocg_pdf():
    pdf = new(base() + "/OC /MC0 BDC\n" + SECRETS + "EMC\n")
    g = pdf.make_indirect(Dictionary(Type=Name.OCG, Name=String("Unredacted values")))
    pdf.pages[0].obj.Resources.Properties = Dictionary(MC0=g)
    pdf.Root.OCProperties = Dictionary(OCGs=Array([g]), D=Dictionary(OFF=Array([g]), Order=Array([g]), BaseState=Name.ON))
    return pdf


save(ocg_pdf(), "leak-14-hidden-layer", ["hidden-layer-text"], "Values moved to a layer that is switched off")


def incremental(name, first, second_content, expect, note, info2=None):
    p1 = os.path.join(OUT, "_tmp.pdf")
    first.save(p1, static_id=True, object_stream_mode=pikepdf.ObjectStreamMode.disable, compress_streams=False)
    raw = open(p1, "rb").read()
    os.remove(p1)
    chk = pikepdf.open(io.BytesIO(raw))
    c = chk.pages[0].obj.Contents.objgen
    size = int(chk.trailer.Size)
    root = chk.trailer.Root.objgen
    prev = int(raw.rstrip().rsplit(b"startxref", 1)[1].split()[0])
    body = second_content.encode("latin-1")
    off = len(raw) + 1
    upd = b"\n%d 0 obj\n<< /Length %d >>\nstream\n%s\nendstream\nendobj\n" % (c[0], len(body), body)
    x = len(raw) + len(upd)
    upd += b"xref\n%d 1\n%010d 00000 n \ntrailer\n<< /Size %d /Root %d 0 R /Prev %d >>\nstartxref\n%d\n%%%%EOF\n" % (c[0], off, size, root[0], prev, x)
    open(os.path.join(OUT, name + ".pdf"), "wb").write(raw + upd)
    MANIFEST[name] = {"expect": expect, "note": note}


incremental("leak-15-earlier-revision", new(base() + SECRETS), base() + BOXES, ["earlier-revision"],
            "Text really was removed, but the save appended to the original")


def meta():
    pdf = new(base() + BOXES)
    pdf.docinfo["/Author"] = String("Renée Ångström")            # UTF-16BE
    pdf.docinfo["/Title"] = String("Payment notice, second draft")
    pdf.docinfo["/CaseHandler"] = String("John Stiles")
    xmp = b"""<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#"><dc:creator><rdf:Seq><rdf:li>John Stiles</rdf:li></rdf:Seq></dc:creator><xmpMM:DocumentID>uuid:1c2f</xmpMM:DocumentID><xmpMM:History><rdf:Seq><rdf:li stEvt:action="saved" stEvt:when="2026-12-01T10:00:00Z" stEvt:softwareAgent="Example Editor 9"/></rdf:Seq></xmpMM:History></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>"""
    s = pdf.make_stream(zlib.compress(xmp))
    s.Filter, s.Type, s.Subtype = Name.FlateDecode, Name.Metadata, Name.XML
    pdf.Root.Metadata = s
    return pdf


save(meta(), "leak-16-metadata", ["document-metadata", "xmp-metadata"], "UTF-16 author, custom field and a compressed XMP packet", objstm=True)


def attach():
    pdf = new(base() + BOXES)
    pdf.attachments["unredacted-original.txt"] = f"Payee {NAME}, {SSN}".encode()
    return pdf


save(attach(), "leak-17-attachment", ["embedded-file"], "The original is still attached")


def comment(pdf):
    return {"/Annots": Array([pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([300, 640, 318, 658]), F=2,
            T=String("J. Stiles"), Contents=String(f"Redact {NAME} here before filing")))])}


save(new(base() + BOXES, extra=comment), "leak-18-review-comment", ["annotation-content"], "A hidden review comment names the redacted person")


def form():
    pdf = new(base())
    f = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Widget, FT=Name.Tx, T=String("payee_id"), V=String(SSN), DV=String(SSN),
                                     Rect=Array([146, 618, 266, 633]), F=2, P=pdf.pages[0].obj))
    pdf.pages[0].obj.Annots = Array([f])
    pdf.Root.AcroForm = Dictionary(Fields=Array([f]))
    return pdf


save(form(), "leak-19-hidden-form-field", ["form-value"], "A hidden form field keeps its value")


def tagged():
    pdf = new(base() + f"/Span << /ActualText ({NAME}) /MCID 0 >> BDC\n" + box(146, 642, 120, 15) + "EMC\n")
    doc = pdf.make_indirect(Dictionary(Type=Name.StructTreeRoot))
    e = pdf.make_indirect(Dictionary(Type=Name.StructElem, S=Name.Span, P=doc, Pg=pdf.pages[0].obj, K=0, Alt=String(f"Identifier {SSN}")))
    doc.K = Array([e])
    pdf.Root.StructTreeRoot, pdf.Root.MarkInfo = doc, Dictionary(Marked=True)
    ol = pdf.make_indirect(Dictionary(Type=Name.Outlines, Count=1))
    it = pdf.make_indirect(Dictionary(Title=String(f"Statement of {NAME}, {SSN}"), Parent=ol, Dest=Array([pdf.pages[0].obj, Name.Fit])))
    ol.First = ol.Last = it
    pdf.Root.Outlines = ol
    return pdf


save(tagged(), "leak-20-tags-and-bookmarks", ["accessibility-text", "bookmark-text"], "Alternate text, ActualText and a bookmark repeat removed text")


def orphan():
    pdf = new(base() + BOXES)
    s = pdf.make_stream((base() + SECRETS).encode())
    pdf.Root.Keep = s
    p = os.path.join(OUT, "_tmp.pdf")
    pdf.save(p, static_id=True, object_stream_mode=pikepdf.ObjectStreamMode.disable)
    raw = open(p, "rb").read()
    os.remove(p)
    i = raw.index(b"/Keep")
    j = raw.index(b"R", i) + 1
    raw = raw[:i] + b" " * (j - i) + raw[j:]
    open(os.path.join(OUT, "leak-21-orphaned-stream.pdf"), "wb").write(raw)
    MANIFEST["leak-21-orphaned-stream"] = {"expect": ["orphaned-content"], "note": "An unreferenced copy of the page content remains in the file"}


orphan()

save(new(base() + "q 72 300 200 100 re W n 468 0 0 606 72 0 cm /Im1 Do Q\n", lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, scan(ALL)))}),
     "leak-22-cropped-image", ["cropped-image"], "A picture is cropped on the page but stored whole")


def exif_pdf(pdf):
    ex = Image.Exif()
    ex[0x010F], ex[0x0110], ex[0x013B] = "ExampleCam", "Model 5", "John Stiles"
    gps = ex.get_ifd(0x8825)
    gps[1], gps[2], gps[3], gps[4] = "N", (39.0, 46.0, 6.0), "W", (86.0, 9.0, 29.0)
    return {"/XObject": Dictionary(Im1=img_xobj(pdf, Image.radial_gradient("L").resize((300, 200)), "JPEG", exif=ex))}


save(new(base() + "q 150 0 0 100 72 420 cm /Im1 Do Q\n", exif_pdf), "leak-23-photo-exif", ["image-metadata"], "An embedded photograph carries camera and GPS data")

save(new(base() + SECRETS + BOXES, extra=lambda p: {"/Rotate": 90}), "leak-24-rotated-page", ["covered-text"], "Black boxes on a rotated page")


def nested(pdf):
    f = pdf.make_stream((SECRETS + BOXES).encode())
    f.Type, f.Subtype, f.BBox, f.Matrix = Name.XObject, Name.Form, Array([0, 0, 612, 792]), Array([0.8, 0, 0, 0.8, 30, 60])
    f.Resources = Dictionary(Font=Dictionary(F1=pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica))))
    return {"/XObject": Dictionary(Fm1=f)}


save(new(base() + "/Fm1 Do\n", nested), "leak-25-nested-form", ["covered-text"], "Text and boxes both inside a scaled form object")

save(new(base() + T(72, 520, "Paid to") + box(113, 517, 91, 14) + T(206, 520, "on the first of the month.")), "leak-26-tight-box", ["width-leak"],
     "Text was removed, but the box still measures it")


def thumb(pdf):
    return {"/Thumb": img_xobj(pdf, scan(ALL).resize((153, 198)))}


save(new(base() + BOXES, extra=thumb), "leak-27-page-thumbnail", ["page-thumbnail"], "The stored page thumbnail predates the redaction")

save(new(base() + BOXES + T(72, 520, f"Statement prepared for {NAME} on Monday.") + T(150, 646, NAME).replace("BT", "BT") + box(146, 642, 120, 15)),
     "leak-28-visible-elsewhere", ["covered-text", "visible-elsewhere"], "The covered name is printed in clear further down")

label = "".join(T(172, y + 4, "REDACTED", size=10, color="1 g") for y in (642, 618, 594))
save(new(base() + SECRETS + BOXES + label), "leak-29-label-over-box", ["covered-text"], "Boxes over live text with a white REDACTED label on top")

strokes = "q 0 G 15 w " + "".join(f"146 {y} m 266 {y} l S " for y in (650, 626, 602)) + "Q\n"
save(new(base() + SECRETS + strokes), "leak-30-thick-lines", ["covered-text"], "Thick black lines drawn through live text")

save(new(base() + SECRETS + "q /G1 gs 0 g 146 594 120 63 re f Q\n", lambda p: {"/ExtGState": Dictionary(G1=Dictionary(ca=1, BM=Name.Multiply))}),
     "leak-31-black-highlighter", ["covered-text"], "A black highlighter in multiply mode")

save(new(base() + SECRETS + BOXES), "leak-32-restricted-file", ["covered-text"], "Black boxes in a file with an owner password",
     encryption=pikepdf.Encryption(owner="owner", user="", R=6))


def detached():
    pdf = new(base())
    old = new(base() + SECRETS)
    page = pdf.copy_foreign(old.pages[0].obj)
    pdf.Root.Names = Dictionary(Dests=Dictionary(Names=Array([String("old"), Array([page, Name.Fit])])))
    return pdf


save(detached(), "leak-33-detached-page", ["orphaned-content"], "A deleted page is still stored because a bookmark target refers to it")

# ---------------------------------------------------------------- must stay quiet
hdr = box(60, 480, 480, 22, "0.05 0.1 0.35 rg") + T(72, 487, "Description", color="1 g") + T(400, 487, "Balance", color="1 g")
rows = "".join(box(60, 458 - 22 * i, 480, 22, "0.92 g" if i % 2 else "1 g") + T(72, 465 - 22 * i, f"Line item {i+1}") + T(400, 465 - 22 * i, f"{(i+1)*125}.00") for i in range(6))
save(new(base() + hdr + rows), "clean-01-table-with-dark-header", [], "White text on a dark header, shaded rows")

p = save(new(base() + rows), "clean-02-linearized", [], "Linearized (fast web view) file: two %%EOF markers, one revision")
subprocess.run(["qpdf", "--linearize", "--replace-input", p], check=True)

wide = "".join(box(140, y, 260, 17) + T(236, y + 4, "REDACTED", size=10, color="1 g") for y in (641, 617, 593))
save(new(base() + wide), "clean-03-proper-redaction", [], "Text removed, wide boxes labelled REDACTED")

ocr_ok = "".join(T(x, y, s, mode=3) for x, y, s in ALL)
save(new("q 612 0 0 792 0 0 cm /Im1 Do Q\n" + ocr_ok, lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, scan(ALL)))}),
     "clean-04-ocr-scan", [], "An ordinary scan with an OCR text layer")

save(new(base() + SECRETS + "q /G1 gs 1 1 0 rg 146 642 120 15 re f Q\n", lambda p: {"/ExtGState": Dictionary(G1=Dictionary(ca=0.4, BM=Name.Multiply))}),
     "clean-05-translucent-highlight", [], "Yellow highlight that leaves the text readable")

save(new(base() + "q 0.5 w 72 640 m 540 640 l S 72 616 m 540 616 l S Q\n" + "q 0.8 G 60 580 490 90 re S Q\n"), "clean-06-rules-and-frames", [], "Ruled lines and an empty frame")

grad = lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, Image.linear_gradient("L").resize((400, 200)).point(lambda v: 150 + v // 3)))}
save(new(base() + "q 480 0 0 120 60 400 cm /Im1 Do Q\n" + T(80, 450, "Caption printed over a picture", 16), grad), "clean-07-text-over-picture", [], "Caption over a photograph")

incremental("clean-08-harmless-update", new(base()), base() + T(72, 500, "Added on review."), [], "An update that only added text")

def type3(d):
    """A font whose glyphs are filled blocks, with an upright or an inverted glyph space."""
    def res(pdf):
        lo, hi = (0, 700) if d > 0 else (-700, 0)
        g = pdf.make_stream(f"600 0 40 {lo} 560 {hi} d1 40 {lo} 520 {hi - lo} re f".encode())
        f = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type3, FontBBox=Array([0, lo, 600, hi]), FontMatrix=Array([0.001, 0, 0, d]),
            CharProcs=Dictionary(a=g), Encoding=Dictionary(Type=Name.Encoding, Differences=Array([97, Name.a])), FirstChar=97, LastChar=97, Widths=Array([600]), Resources=Dictionary()))
        return {"/Font": Dictionary(F1=pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica)), F2=f)}
    return res


save(new(base() + T(72, 500, "aaaa aaaaaa", 20, "F2"), type3(-0.001)), "clean-09-inverted-type3-font", [], "Visible text in a font whose glyph space is upside down")
save(new(base() + box(146, 618, 40, 15) + T(150, 622, "No")), "leak-34-black-on-black", ["covered-text"], "A short answer in black type on a black highlight")

# ---------------------------------------------------------------- words in pictures
AGAIN = ALL + [(72, 480, "Payment will be released to Mary Major on receipt.")]
save(new("q 612 0 0 792 0 0 cm /Im1 Do Q\n" + BOXES, lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, scan(AGAIN)))}),
     "leak-35-scan-names-again", ["covered-graphics", "visible-elsewhere"], "A name is covered once in a scan and legible further down in the same scan")

FORM = [(72, 700, "INTAKE FORM"), (72, 660, "Name: John Stiles"), (72, 636, "Social Security number: 123-45-6789"), (72, 612, "Telephone: (202) 555-0142"),
        (72, 588, "Email: john@example.org"), (72, 548, "The applicant was seen on 14 October 2026 and will return in the spring."), (72, 524, "Mr. Stiles asked that letters be sent to his office.")]


def worn(lines, angle=0.0):
    """A greyish, grainy and slightly crooked scan."""
    import random
    random.seed(7)
    im = scan(lines).convert("L").rotate(angle, fillcolor=255, resample=Image.BICUBIC).point(lambda v: 38 + int(v * 0.8))
    px = im.load()
    for _ in range(60000):
        x, y = random.randrange(im.width), random.randrange(im.height)
        px[x, y] = max(0, min(255, px[x, y] + random.randrange(-70, 40)))
    return im


save(new("q 612 0 0 792 0 0 cm /Im1 Do Q\n", lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, worn(FORM, 0.7), "JPEG"))}),
     "clean-10-worn-scan", [], "A grainy, slightly crooked scan without a text layer")
save(new("q 792 0 0 612 0 0 cm /Im1 Do Q\n", lambda p: {"/XObject": Dictionary(Im1=img_xobj(p, scan(FORM).transpose(Image.ROTATE_90)))}, mediabox=(0, 0, 792, 612)),
     "clean-11-sideways-scan", [], "A scan that lies on its side")


def outlines(lines):
    """Lettering stored as filled shapes, as some programs export it."""
    from fontTools.ttLib import TTFont
    from fontTools.pens.recordingPen import DecomposingRecordingPen
    from fontTools.pens.qu2cuPen import Qu2CuPen
    font = TTFont(FONT_FILE)
    glyphs, cmap, em, out = font.getGlyphSet(), font.getBestCmap(), font["head"].unitsPerEm, []
    for x, y, s in lines:
        for ch in s:
            g, k = cmap[ord(ch)], 12 / em
            pen = DecomposingRecordingPen(glyphs)
            glyphs[g].draw(Qu2CuPen(pen, 1.0, all_cubic=True))
            at = lambda q: f"{x + q[0] * k:.2f} {y + q[1] * k:.2f}"
            for op, a in pen.value:
                if op == "moveTo": out.append(at(a[0]) + " m")
                elif op == "lineTo": out.append(at(a[0]) + " l")
                elif op == "curveTo": out.append(" ".join(at(q) for q in a) + " c")
                else: out.append("h")
            out.append("f")
            x += font["hmtx"][g][0] * k
    return "0 g\n" + "\n".join(out) + "\n"


FONT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "node_modules", "pdfjs-dist", "standard_fonts", "LiberationSans-Regular.ttf")
save(new(outlines(FORM)), "clean-12-outlined-lettering", [], "Lettering stored as shapes rather than text")


json.dump(MANIFEST, open(os.path.join(OUT, "manifest.json"), "w"), indent=2)
print(len(MANIFEST), "files")
