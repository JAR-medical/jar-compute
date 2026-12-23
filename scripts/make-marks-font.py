"""Draws the marks of the notes (empty box, ticked box, bullet) as a tiny font, so that they look the same on every system.

    uv run --with fonttools --with brotli scripts/make-marks-font.py app/assets/marks.woff2
"""
import sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

UPM = 1000


def rounded(pen, x0, y0, x1, y1, r, clockwise=True):
    """A rounded rectangle from quadratic curves."""
    if clockwise:
        pen.moveTo((x0 + r, y0)); pen.qCurveTo((x0, y0), (x0, y0 + r)); pen.lineTo((x0, y1 - r)); pen.qCurveTo((x0, y1), (x0 + r, y1))
        pen.lineTo((x1 - r, y1)); pen.qCurveTo((x1, y1), (x1, y1 - r)); pen.lineTo((x1, y0 + r)); pen.qCurveTo((x1, y0), (x1 - r, y0))
    else:
        pen.moveTo((x0 + r, y0)); pen.lineTo((x1 - r, y0)); pen.qCurveTo((x1, y0), (x1, y0 + r)); pen.lineTo((x1, y1 - r))
        pen.qCurveTo((x1, y1), (x1 - r, y1)); pen.lineTo((x0 + r, y1)); pen.qCurveTo((x0, y1), (x0, y1 - r)); pen.lineTo((x0, y0 + r)); pen.qCurveTo((x0, y0), (x0 + r, y0))
    pen.closePath()


def glyph(draw):
    pen = TTGlyphPen(None)
    draw(pen)
    return pen.glyph()


L, B, SIZE, R, W = 60, -90, 860, 210, 74  # left, bottom, size, corner, line


def empty(pen):
    rounded(pen, L, B, L + SIZE, B + SIZE, R)
    rounded(pen, L + W, B + W, L + SIZE - W, B + SIZE - W, R - W, clockwise=False)


def ticked(pen):
    rounded(pen, L, B, L + SIZE, B + SIZE, R)
    # the tick is cut out of the full box
    tick = [(L + 196, B + 420), (L + 268, B + 492), (L + 392, B + 368), (L + 626, B + 634), (L + 702, B + 566), (L + 396, B + 220)]
    pen.moveTo(tick[-1])
    for p in reversed(tick[:-1]):
        pen.lineTo(p)
    pen.closePath()


def bullet(pen):
    cx, cy, r = 300, 330, 118
    k = r * 0.4142
    pen.moveTo((cx, cy + r))
    for (a, b, c, d) in (((cx + k, cy + r), (cx + r, cy + k), (cx + r, cy), None), ((cx + r, cy - k), (cx + k, cy - r), (cx, cy - r), None),
                         ((cx - k, cy - r), (cx - r, cy - k), (cx - r, cy), None), ((cx - r, cy + k), (cx - k, cy + r), (cx, cy + r), None)):
        pen.qCurveTo(a, b, c)
    pen.closePath()


glyphs = {".notdef": glyph(empty), "box": glyph(empty), "ticked": glyph(ticked), "dot": glyph(bullet)}
fb = FontBuilder(UPM, isTTF=True)
fb.setupGlyphOrder(list(glyphs))
fb.setupCharacterMap({0x2610: "box", 0x2611: "ticked", 0x2022: "dot"})
fb.setupGlyf(glyphs)
fb.setupHorizontalMetrics({".notdef": (980, L), "box": (980, L), "ticked": (980, L), "dot": (600, 182)})
fb.setupHorizontalHeader(ascent=950, descent=-250)
fb.setupNameTable({"familyName": "JAR Marks", "styleName": "Regular"})
fb.setupOS2(sTypoAscender=950, sTypoDescender=-250, usWinAscent=950, usWinDescent=250)
fb.setupPost()
fb.font.flavor = "woff2"
fb.save(sys.argv[1])
