"""Generate the app icons (run: python3 scripts/make_icons.py). Requires Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "app" / "icons"
OUT.mkdir(parents=True, exist_ok=True)
S = 1024  # draw large, downscale for smooth edges


def gradient(size, top=(92, 131, 255), bottom=(59, 92, 230)):
    img = Image.new("RGB", (size, size))
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / (size - 1)
        d.line([(0, y), (size, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)))
    return img


def draw_mark(img, scale=1.0):
    d = ImageDraw.Draw(img)
    c = S / 2
    box = 500 * scale
    w = 46 * scale
    x0, y0 = c - box / 2, c - box / 2
    d.rounded_rectangle([x0, y0, x0 + box, y0 + box], radius=120 * scale, outline="white", width=round(w))
    # check mark
    pts = [(c - 150 * scale, c + 10 * scale), (c - 35 * scale, c + 125 * scale), (c + 210 * scale, c - 150 * scale)]
    lw = round(70 * scale)
    d.line(pts, fill="white", width=lw, joint="curve")
    for p in (pts[0], pts[-1]):
        d.ellipse([p[0] - lw / 2, p[1] - lw / 2, p[0] + lw / 2, p[1] + lw / 2], fill="white")
    return img


def rounded(img, radius):
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.size[0], img.size[1]], radius=radius, fill=255)
    out = Image.new("RGBA", img.size, (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


full = draw_mark(gradient(S))                 # full-bleed: iOS applies its own rounded mask
maskable = draw_mark(gradient(S), scale=0.8)  # keep the mark inside the maskable safe zone

full.resize((180, 180), Image.LANCZOS).save(OUT / "apple-touch-icon.png")
rounded(full, 225).resize((192, 192), Image.LANCZOS).save(OUT / "icon-192.png")
rounded(full, 225).resize((512, 512), Image.LANCZOS).save(OUT / "icon-512.png")
maskable.resize((512, 512), Image.LANCZOS).save(OUT / "icon-maskable-512.png")
print("icons written to", OUT)
