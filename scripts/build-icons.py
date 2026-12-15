#!/usr/bin/env python3
"""Build the TellMeMore icon set into public/ (build-time only; needs Pillow).

The mark ("facet"): a rhombus cut by both diagonals into four triangles with a gap
between them. Light comes from the upper left:
  upper-left #b9aeff, upper-right #9b8cff, lower-left #7c6af5, lower-right #534ab7.

Usage: python3 scripts/build-icons.py
"""
import json, os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public')
BG = '#0f0f13'
FACETS = {(-1, -1): '#b9aeff', (1, -1): '#9b8cff', (-1, 1): '#7c6af5', (1, 1): '#534ab7'}


def facets(cx, cy, r, gap):
    """Four triangles of a rhombus (half-diagonal r) with a gap band of width `gap`
    along both diagonals. Returns [(colour, [(x, y), ...]), ...]."""
    h = gap / 2
    out = []
    for (sx, sy), col in FACETS.items():
        pts = [(cx + sx * h, cy + sy * h), (cx + sx * (r - h), cy + sy * h), (cx + sx * h, cy + sy * (r - h))]
        out.append((col, pts))
    return out


def svg(size=512, rx=112, r=150, gap=18):
    c = size / 2
    polys = ''.join(
        f'<path fill="{col}" d="M{pts[0][0]:g} {pts[0][1]:g}L{pts[1][0]:g} {pts[1][1]:g}L{pts[2][0]:g} {pts[2][1]:g}Z"/>'
        for col, pts in facets(c, c, r, gap))
    bg = f'<rect width="{size}" height="{size}" rx="{rx}" fill="{BG}"/>'
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}">{bg}{polys}</svg>\n'


def raster(px, rx, r, gap, simple=False, ss=8):
    """Draw at ss x supersampling in 512-unit space, then downscale."""
    S = px * ss
    k = S / 512
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rx:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=rx * k, fill=BG)
    else:
        d.rectangle([0, 0, S, S], fill=BG)
    c = 256 * k
    if simple:
        # 16px: no gaps, two tones (top half lavender, bottom half violet)
        R = r * k
        d.polygon([(c - R, c), (c, c - R), (c + R, c)], fill='#9b8cff')
        d.polygon([(c - R, c), (c + R, c), (c, c + R)], fill='#7c6af5')
    else:
        for col, pts in facets(c, c, r * k, gap * k):
            d.polygon(pts, fill=col)
    return im.resize((px, px), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, 'favicon.svg'), 'w') as f:
        f.write(svg())
    std = dict(rx=112, r=150, gap=18)
    raster(512, **std).save(os.path.join(OUT, 'icon-512.png'), optimize=True)
    raster(192, **std).save(os.path.join(OUT, 'icon-192.png'), optimize=True)
    raster(32, **std).save(os.path.join(OUT, 'favicon-32.png'), optimize=True)
    raster(16, rx=112, r=170, gap=0, simple=True).save(os.path.join(OUT, 'favicon-16.png'), optimize=True)
    # Maskable: full square, mark inside the 80% safe circle
    raster(512, rx=0, r=140, gap=18).save(os.path.join(OUT, 'icon-maskable-512.png'), optimize=True)
    # Apple touch: opaque, square corners (iOS rounds them)
    raster(180, rx=0, r=150, gap=18).convert('RGB').save(os.path.join(OUT, 'apple-touch-icon.png'), optimize=True)
    manifest = {
        'name': 'TellMeMore', 'short_name': 'TellMeMore', 'start_url': '/', 'display': 'standalone',
        'background_color': BG, 'theme_color': BG,
        'icons': [
            {'src': '/icon-192.png', 'sizes': '192x192', 'type': 'image/png'},
            {'src': '/icon-512.png', 'sizes': '512x512', 'type': 'image/png'},
            {'src': '/icon-maskable-512.png', 'sizes': '512x512', 'type': 'image/png', 'purpose': 'maskable'},
        ],
    }
    with open(os.path.join(OUT, 'site.webmanifest'), 'w') as f:
        json.dump(manifest, f, indent=2)
        f.write('\n')
    for n in sorted(os.listdir(OUT)):
        print(n, os.path.getsize(os.path.join(OUT, n)))


if __name__ == '__main__':
    main()
