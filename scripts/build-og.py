#!/usr/bin/env python3
"""Build the link-preview images og/*.png (1200x630) for TellMeMore. Build-time only.

Needs Pillow. Uses brand/og-bg.png (the horizontal brand art) at 50% when it exists,
otherwise a plain violet glow. Fonts: Inter if installed (closest to the iOS/Android
system sans), else a common sans; wordmark in a monospace. Writes 14 files with the
same names the server serves: default, invite, and one per signal (labels read from
questions.js with node).

Layout (visual board, asset 2): centred; the headline stays inside x 100-1100 and each
line is kept inside the centre 630px where possible (WhatsApp's square thumbnail
crop); brand row at the bottom; no button drawn in the image.

Usage: python3 scripts/build-og.py
"""
import json, os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'og')
ART = os.path.join(ROOT, 'brand', 'og-bg.png')
W, H, S = 1200, 630, 2          # drawn at 2x, then downscaled
MAX_BYTES = 300 * 1024

BG = (15, 15, 19)
TEXT = (232, 230, 240)
LAV = (155, 140, 255)
FACETS = {(-1, -1): '#b9aeff', (1, -1): '#9b8cff', (-1, 1): '#7c6af5', (1, 1): '#534ab7'}

SANS = {
    300: ['/usr/share/fonts/opentype/inter/Inter-Light.otf', '/Library/Fonts/Inter-Light.otf',
          '/System/Library/Fonts/HelveticaNeue.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-ExtraLight.ttf'],
    400: ['/usr/share/fonts/opentype/inter/Inter-Regular.otf', '/Library/Fonts/Inter-Regular.otf',
          '/System/Library/Fonts/HelveticaNeue.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'],
    500: ['/usr/share/fonts/opentype/inter/Inter-Medium.otf', '/Library/Fonts/Inter-Medium.otf',
          '/System/Library/Fonts/HelveticaNeue.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'],
}
MONO = ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', '/System/Library/Fonts/Menlo.ttc',
        '/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf']


def font(paths, px):
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, int(px * S))
    sys.exit('No usable font found in: ' + ', '.join(paths))


def sans(weight, px):
    return font(SANS[weight], px)


def signals():
    js = "const q=require('./questions.js');console.log(JSON.stringify(Object.fromEntries(Object.entries(q.SIGNALS).map(([k,v])=>[k,v.label]))))"
    return json.loads(subprocess.check_output(['node', '-e', js], cwd=ROOT))


def background():
    im = Image.new('RGB', (W * S, H * S), BG)
    if os.path.exists(ART):
        art = Image.open(ART).convert('RGB')
        k = max(W * S / art.width, H * S / art.height)
        art = art.resize((round(art.width * k), round(art.height * k)), Image.LANCZOS)
        l, t = (art.width - W * S) // 2, (art.height - H * S) // 2
        im = Image.blend(im, art.crop((l, t, l + W * S, t + H * S)), 0.5)
    else:
        # Plain violet glow from the top centre (stand-in for the art).
        g = Image.radial_gradient('L').resize((1400 * S, 1400 * S), Image.BICUBIC)   # 0 centre -> 255 edge
        mask = g.point(lambda v: int(max(0, 255 - v * 1.45) * 0.38))
        glow = Image.new('RGB', g.size, (124, 106, 245))
        layer = Image.new('RGB', (W * S, H * S), BG)
        layer.paste(glow, (W * S // 2 - 700 * S, 120 * S - 700 * S), mask)
        im = layer
    # Legibility gradient: y 230 -> 630, transparent -> 90% background.
    fade = Image.new('L', (1, H * S), 0)
    for y in range(230 * S, H * S):
        fade.putpixel((0, y), int(255 * 0.9 * (y - 230 * S) / ((H - 230) * S)))
    im.paste(Image.new('RGB', im.size, BG), (0, 0), fade.resize(im.size))
    return im


def spaced(d, text, y, f, fill, em):
    """Centred text with letter-spacing (em of the font size), baseline y."""
    sp = f.size * em
    widths = [d.textlength(ch, font=f) for ch in text]
    x = W * S / 2 - (sum(widths) + sp * (len(text) - 1)) / 2
    for ch, w in zip(text, widths):
        d.text((x, y * S), ch, font=f, fill=fill, anchor='ls')
        x += w + sp


def centred(d, text, y, f, fill):
    d.text((W * S / 2, y * S), text, font=f, fill=fill, anchor='ms')


def fit(d, lines, px, weight=300, max_w=1000, min_px=56):
    """Largest size <= px where every line fits max_w (px of the 1200 canvas)."""
    while px > min_px:
        f = sans(weight, px)
        if max(d.textlength(l, font=f) for l in lines) <= max_w * S:
            return f
        px -= 2
    return sans(weight, min_px)


def two_lines(label):
    words = label.upper().split()
    if len(words) < 2:
        return words
    f = sans(300, 96)
    best = None
    for i in range(1, len(words)):
        ls = [' '.join(words[:i]), ' '.join(words[i:])]
        w = max(f.getlength(l) for l in ls)
        if best is None or w < best[0]:
            best = (w, ls)
    return best[1]


def brand_row(im, d):
    f = font(MONO, 26)
    tw = d.textlength('TellMeMore', font=f)
    mark, gap = 28 * S, 12 * S
    x0 = W * S / 2 - (mark + gap + tw) / 2
    cy, r = 590 * S - 9 * S, mark / 2
    h = r * 0.06
    for (sx, sy), col in FACETS.items():
        cx = x0 + r
        d.polygon([(cx + sx * h, cy + sy * h), (cx + sx * (r - h), cy + sy * h), (cx + sx * h, cy + sy * (r - h))], fill=col)
    d.text((x0 + mark + gap, 590 * S), 'TellMeMore', font=f, fill=LAV, anchor='ls')


def card(kicker, lines, px, baselines, sub, sub_y, max_w=1000):
    im = background()
    over = Image.new('RGBA', im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(over)
    spaced(d, kicker, 270, sans(500, 22), LAV + (255,), 0.25)
    f = fit(d, lines, px, max_w=max_w)
    for l, y in zip(lines, baselines):
        centred(d, l, y, f, TEXT + (255,))
    centred(d, sub, sub_y, sans(400, 28), TEXT + (191,))   # 75%
    brand_row(over, d)
    im = Image.alpha_composite(im.convert('RGBA'), over).convert('RGB')
    return im.resize((W, H), Image.LANCZOS)


def save(im, name):
    path = os.path.join(OUT, name + '.png')
    im.save(path, optimize=True)
    if os.path.getsize(path) > MAX_BYTES:   # palette PNG with dithering keeps gradients smooth
        im.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG).save(path, optimize=True)
    size = os.path.getsize(path)
    print(f'{name}.png {size // 1024}KB')
    if size > MAX_BYTES:
        sys.exit(f'{name}.png is over 300KB')


def main():
    os.makedirs(OUT, exist_ok=True)
    print('art:', 'brand/og-bg.png' if os.path.exists(ART) else 'none (plain glow)')
    save(card('ANONYMOUS · 90 SECONDS · 18+', ['HOW DO YOU', 'REALLY SEE ME?'], 76, [360, 450],
              'Your name is never shown.', 515), 'invite')
    save(card('ANONYMOUS · 18+', ['FIND OUT HOW PEOPLE', 'ACTUALLY SEE YOU'], 64, [360, 440],
              'Friends answer. You never see who.', 510), 'default')
    for key, label in signals().items():
        lines = two_lines(label)
        base = [375, 475] if len(lines) == 2 else [425]
        # Each line also kept inside the centre 630px (square thumbnail crop) where it can be.
        save(card('APPARENTLY', lines, 96, base, 'Do you agree? Answer anonymously.', 535, max_w=620), key)


if __name__ == '__main__':
    main()
