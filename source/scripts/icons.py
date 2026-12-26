"""App icons for the phone build: the CF mark from the program's own sidebar."""
from PIL import Image, ImageDraw, ImageFont
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "public", "icons")
os.makedirs(OUT, exist_ok=True)

BG = (14, 17, 22)        # #0e1116  the program's background
PANEL = (20, 26, 34)     # #141a22
GOLD = (200, 164, 92)    # #c8a45c  the program's accent
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"


def make(size, pad_ratio, rounded=True, transparent=False):
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0) if transparent else BG + (255,))
    d = ImageDraw.Draw(img)
    if rounded and not transparent:
        r = int(s * 0.18)
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=PANEL + (255,))
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, outline=GOLD + (255,), width=max(2, int(s * 0.012)))
    elif rounded:
        r = int(s * 0.18)
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, fill=PANEL + (255,))
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=r, outline=GOLD + (255,), width=max(2, int(s * 0.012)))

    box = s * (1 - 2 * pad_ratio)
    fsize = int(box * 0.52)
    font = ImageFont.truetype(FONT, fsize)
    text = "PF"
    # letter-spaced: draw each glyph
    gap = fsize * 0.10
    widths = [d.textlength(ch, font=font) for ch in text]
    total = sum(widths) + gap * (len(text) - 1)
    x = (s - total) / 2
    asc, desc = font.getmetrics()
    y = (s - (asc + desc)) / 2 + (asc + desc) * 0.02
    for ch, w in zip(text, widths):
        d.text((x, y), ch, font=font, fill=GOLD + (255,))
        x += w + gap
    return img.resize((size, size), Image.LANCZOS)


make(192, 0.20).save(os.path.join(OUT, "icon-192.png"))
make(512, 0.20).save(os.path.join(OUT, "icon-512.png"))
# maskable: the mark sits inside the safe zone, the background bleeds to the edge
maskable = make(512, 0.30, rounded=False)
maskable.save(os.path.join(OUT, "icon-maskable-512.png"))
# iOS wants an opaque square
make(180, 0.22, rounded=False).convert("RGB").save(os.path.join(OUT, "apple-touch-icon.png"))
print("icons written to", os.path.abspath(OUT))
