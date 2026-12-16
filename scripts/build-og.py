#!/usr/bin/env python3
"""Build the link-preview images og/*.png (1200x630) for TellMeMore. Build-time only.

Board 5 "poster" direction, matching the story cards: a flat colour per signal, heavy
type, the signal's glyph as the picture. Colours are read from SIGNAL_STYLE / BRAND_STYLE
in app.html and labels from questions.js, so cards, app and previews never drift apart.

Layout: centred; every line kept inside the centre 630px where possible (WhatsApp's
square thumbnail crop); brand row at the bottom; no button drawn in the image.
Fonts: Inter (closest to the iOS/Android system sans), else a common sans; wordmark mono.
Writes 14 files with the names the server serves: default, invite, one per signal.

Usage: python3 scripts/build-og.py
"""
import json, math, os, re, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'og')
W, H, S = 1200, 630, 2          # drawn at 2x, then downscaled
MAX_BYTES = 300 * 1024

SANS = {
    600: ['/usr/share/fonts/opentype/inter/Inter-SemiBold.otf', '/Library/Fonts/Inter-SemiBold.otf',
          '/System/Library/Fonts/HelveticaNeue.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
    800: ['/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf', '/Library/Fonts/Inter-ExtraBold.otf',
          '/System/Library/Fonts/HelveticaNeue.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
    900: ['/usr/share/fonts/opentype/inter/Inter-Black.otf', '/Library/Fonts/Inter-Black.otf',
          '/System/Library/Fonts/HelveticaNeue.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'],
}
MONO = ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf', '/System/Library/Fonts/Menlo.ttc',
        '/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf']
ORDER = ['quiet_authority', 'soft_power', 'social_gravity', 'controlled_fire', 'emotional_radar', 'rare_energy',
         'protective_force', 'calm_magnet', 'hard_to_read', 'dangerous_calm', 'selective_depth', 'raw_warmth']


def font(paths, px):
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, int(px * S))
    sys.exit('No usable font found in: ' + ', '.join(paths))


def sans(weight, px):
    return font(SANS[weight], px)


def hexrgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def palette():
    html = open(os.path.join(ROOT, 'app.html'), encoding='utf8').read()
    block = html[html.index('const SIGNAL_STYLE'):html.index('const SIGNAL_ORDER')]
    sig = {k: (hexrgb(bg), hexrgb(ink)) for k, bg, ink in re.findall(r"(\w+):\s*\{ bg: '(#\w{6})', ink: '(#\w{6})'", block)}
    b = re.search(r"BRAND_STYLE = \{ bg: '(#\w{6})', ink: '(#\w{6})', pop: '(#\w{6})'", block)
    return sig, tuple(hexrgb(x) for x in b.groups())


def labels():
    js = "const q=require('./questions.js');console.log(JSON.stringify(Object.fromEntries(Object.entries(q.SIGNALS).map(([k,v])=>[k,v.label]))))"
    return json.loads(subprocess.check_output(['node', '-e', js], cwd=ROOT))


def glyph(d, signal, cx, cy, R, col, lw, fill=None):
    """Same shapes as drawSignalGlyph in app.html (coordinates in 1x units)."""
    cx, cy, R, lw = cx * S, cy * S, R * S, max(1, int(lw * S))
    rh = lambda r: [(cx, cy - r), (cx + r, cy), (cx, cy + r), (cx - r, cy)]
    circ = lambda r: [cx - r, cy - r, cx + r, cy + r]

    def star(inner):
        return [(cx + (R * inner if i % 2 else R) * math.cos(-math.pi / 2 + i * math.pi / 4),
                 cy + (R * inner if i % 2 else R) * math.sin(-math.pi / 2 + i * math.pi / 4)) for i in range(8)]

    def tri(dr):
        h, w = R * 1.5, R * 0.866
        top = cy - dr * R * 0.9
        return [(cx, top), (cx + w, top + dr * h), (cx - w, top + dr * h)]

    poly = lambda pts, f=None: d.polygon(pts, fill=f, outline=col, width=lw)
    if signal == 'quiet_authority': poly(rh(R), fill)
    elif signal == 'soft_power': poly(rh(R)); poly(rh(R * 0.45), fill)
    elif signal == 'social_gravity':
        d.ellipse(circ(R), outline=col, width=lw); d.ellipse(circ(R * 0.3), fill=fill, outline=col, width=lw)
    elif signal == 'controlled_fire': poly(rh(R))
    elif signal == 'emotional_radar': d.ellipse(circ(R), outline=col, width=lw)
    elif signal == 'rare_energy': poly(star(0.22), fill)
    elif signal == 'protective_force': poly(tri(1))
    elif signal == 'calm_magnet': poly(tri(-1))
    elif signal == 'hard_to_read':
        r = max(2, R * 0.075)
        for i in range(12):
            a = i * math.pi / 6
            x, y = cx + R * math.cos(a), cy + R * math.sin(a)
            d.ellipse([x - r, y - r, x + r, y + r], fill=col)
    elif signal == 'dangerous_calm':
        if fill: d.pieslice(circ(R), 90, 270, fill=fill)
        d.ellipse(circ(R), outline=col, width=lw); d.line([(cx, cy - R), (cx, cy + R)], fill=col, width=lw)
    elif signal == 'selective_depth':
        d.ellipse(circ(R), outline=col, width=lw); d.ellipse(circ(R * 0.55), outline=col, width=lw)
    elif signal == 'raw_warmth': poly(star(0.22))
    else: poly(rh(R))


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def centred(d, text, y, f, fill):
    d.text((W * S / 2, y * S), text, font=f, fill=fill, anchor='ms')


def spaced(d, text, y, f, fill, em):
    sp = f.size * em
    widths = [d.textlength(ch, font=f) for ch in text]
    x = W * S / 2 - (sum(widths) + sp * (len(text) - 1)) / 2
    for ch, w in zip(text, widths):
        d.text((x, y * S), ch, font=f, fill=fill, anchor='ls')
        x += w + sp


def fit(d, lines, px, weight=900, max_w=620, min_px=48):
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
    f = sans(900, 96)
    return min(([' '.join(words[:i]), ' '.join(words[i:])] for i in range(1, len(words))),
               key=lambda ls: max(f.getlength(l) for l in ls))


def brand_row(d, ink):
    f = font(MONO, 26)
    tw = d.textlength('TellMeMore', font=f)
    mark, gap = 26 * S, 12 * S
    x0 = W * S / 2 - (mark + gap + tw) / 2
    cy, r = 592 * S - 9 * S, mark / 2
    h = r * 0.08
    for (sx, sy), a in {(-1, -1): 1, (1, -1): .8, (-1, 1): .62, (1, 1): .45}.items():
        cx = x0 + r
        d.polygon([(cx + sx * h, cy + sy * h), (cx + sx * (r - h), cy + sy * h), (cx + sx * h, cy + sy * (r - h))],
                  fill=ink + (round(255 * a),))
    d.text((x0 + mark + gap, 592 * S), 'TellMeMore', font=f, fill=ink + (255,), anchor='ls')


def canvas(bg):
    im = Image.new('RGBA', (W * S, H * S), bg + (255,))
    return im, ImageDraw.Draw(im, 'RGBA')


def finish(im):
    return im.convert('RGB').resize((W, H), Image.LANCZOS)


def signal_card(key, label, bg, ink):
    im, d = canvas(bg)
    glyph(d, key, 1010, 170, 300, mix(bg, ink, 0.13), 22)            # big faint glyph, cropped
    glyph(d, key, 600, 112, 44, ink, 6, fill=mix(bg, ink, 0.85))
    spaced(d, 'APPARENTLY', 210, sans(800, 22), ink + (220,), 0.2)
    lines = two_lines(label)
    f = fit(d, lines, 110)
    step = f.size / S * 0.98
    base = [318, 318 + step] if len(lines) == 2 else [360]
    for l, y in zip(lines, base):
        centred(d, l, y, f, ink + (255,))
    centred(d, 'Do you agree? Answer anonymously.', base[-1] + 74, sans(600, 28), ink + (230,))
    brand_row(d, ink)
    return finish(im)


def brand_card(lines, pop_line, sub, kicker, brand):
    bg, ink, pop = brand
    im, d = canvas(bg)
    spaced(d, kicker, 96, sans(800, 22), ink + (230,), 0.2)
    f = fit(d, lines, 92, max_w=620)
    step = f.size / S * 0.98
    for i, l in enumerate(lines):
        centred(d, l, 186 + i * step, f, (pop if i == pop_line else ink) + (255,))
    y = 186 + (len(lines) - 1) * step + 72
    for i, k in enumerate(ORDER):
        glyph(d, k, 600 - 5.5 * 52 + i * 52, y, 17, mix(bg, ink, 0.85), 3)
    centred(d, sub, y + 72, sans(600, 28), ink + (235,))
    brand_row(d, ink)
    return finish(im)


def save(im, name):
    path = os.path.join(OUT, name + '.png')
    im.save(path, optimize=True)
    if os.path.getsize(path) > MAX_BYTES:
        im.quantize(colors=256, method=Image.Quantize.MEDIANCUT).save(path, optimize=True)
    size = os.path.getsize(path)
    print(f'{name}.png {size // 1024}KB')
    if size > MAX_BYTES:
        sys.exit(f'{name}.png is over 300KB')


def main():
    os.makedirs(OUT, exist_ok=True)
    sig, brand = palette()
    save(brand_card(['HOW DO YOU', 'REALLY', 'SEE ME?'], 2, 'Anonymous · 90 seconds · 18+', 'BE HONEST', brand), 'invite')
    save(brand_card(['HOW DO PEOPLE', 'REALLY', 'SEE YOU?'], 2, 'Friends answer. You never see who. 18+', 'ANONYMOUS', brand), 'default')
    for key, label in labels().items():
        bg, ink = sig[key]
        save(signal_card(key, label, bg, ink), key)


if __name__ == '__main__':
    main()
