"""Draw customer text that may contain Hindi on a PDF."""
from __future__ import annotations

import re
import unicodedata
from pathlib import Path

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

UNICODE_FONT = "JCDevanagari-Bold"
_FONT_PATH = Path(__file__).resolve().parents[2] / "assets" / "fonts" / "NotoSansDevanagari-Bold.ttf"
_DEVA = "\u0900-\u097F\uA8E0-\uA8FF\u1CD0-\u1CFF\u200C\u200D\u25CC"
_RUNS = re.compile(f"[{_DEVA}]+|[^{_DEVA}]+")
_REPLACE = {
    "·": "/", "•": "/", "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...",
}


def _font() -> TTFont:
    if UNICODE_FONT not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(UNICODE_FONT, str(_FONT_PATH)))
    return pdfmetrics.getFont(UNICODE_FONT)


def clean_text(value: object, max_len: int = 400) -> str:
    """Keep letters the PDF can draw, Hindi included."""
    raw = unicodedata.normalize("NFC", str(value or ""))
    for old, new in _REPLACE.items():
        raw = raw.replace(old, new)
    glyphs = None
    out = []
    for ch in raw:
        code = ord(ch)
        if ch.isspace():
            out.append(" ")
        elif 32 <= code < 127:
            out.append(ch)
        elif code in (0x200C, 0x200D):
            out.append(ch)
        elif code >= 128:
            if glyphs is None:
                glyphs = _font().face.charToGlyph
            out.append(ch if code in glyphs else " ")
    return " ".join("".join(out).split())[:max_len].strip()


def needs_unicode(text: str) -> bool:
    return any(ord(ch) >= 128 for ch in text or "")


def font_for(text: str, fallback: str = "Helvetica-Bold") -> str:
    if not needs_unicode(text):
        return fallback
    _font()
    return UNICODE_FONT


def _shape(text: str, font: str, size: float):
    if font != UNICODE_FONT or not text:
        return text, pdfmetrics.stringWidth(text or "", font, size)
    try:
        from reportlab.pdfbase.ttfonts import ShapedStr, shapeStr

        runs = [shapeStr(run, font, size, force=True) for run in _RUNS.findall(text)]
        shaped = runs[0]
        for run in runs[1:]:
            shaped = shaped + run
        if isinstance(shaped, ShapedStr):
            return shaped, sum(g.x_advance for g in shaped.__shapeData__) * size / 1000
    except Exception:
        pass
    return text, pdfmetrics.stringWidth(text, font, size)


def text_width(text: str, font: str, size: float) -> float:
    return _shape(text, font, size)[1]


def draw_text(c, x: float, y: float, text: str, font: str, size: float) -> None:
    shaped, _width = _shape(text, font, size)
    c.setFont(font, size)
    c.drawString(x, y, shaped)


def wrap_text(text: str, font: str, size: float, width: float) -> list[str]:
    lines: list[str] = []
    cur = ""
    for word in (text or "").split():
        trial = f"{cur} {word}".strip()
        if text_width(trial, font, size) <= width or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = word
    if cur:
        lines.append(cur)
    return lines
