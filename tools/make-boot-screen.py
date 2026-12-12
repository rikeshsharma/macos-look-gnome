#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Draw the images for the Mac-style boot screen (extras/plymouth/macos-boot).

    tools/make-boot-screen.py

The logo is the Ubuntu "Circle of Friends" from the installed Yaru icon
theme, recoloured white. The rest are plain shapes that the theme script
scales to the screen: progress bar caps, the password field and a bullet.
"""
import io, os, re

import gi
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import GdkPixbuf
from PIL import Image, ImageDraw

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = os.path.join(ROOT, 'extras', 'plymouth', 'macos-boot')
LOGO_SVG = '/usr/share/icons/Yaru/scalable/places/distributor-logo-symbolic.svg'
SS = 4  # supersampling for smooth edges


def logo(size=512):
    with open(LOGO_SVG) as f:
        svg = re.sub(r'fill="#[0-9a-fA-F]{3,6}"', 'fill="#ffffff"', f.read())
    svg = re.sub(r'<svg ', f'<svg width="{size}" height="{size}" ', svg, count=1)
    loader = GdkPixbuf.PixbufLoader.new_with_type('svg')
    loader.write(svg.encode())
    loader.close()
    ok, png = loader.get_pixbuf().save_to_bufferv('png', [], [])
    img = Image.open(io.BytesIO(png)).convert('RGBA')
    return img.crop(img.getbbox())


def shape(w, h, draw_fn):
    big = Image.new('RGBA', (w * SS, h * SS), (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(big), w * SS, h * SS)
    return big.resize((w, h), Image.LANCZOS)


def cap(color, side):
    # Half of a circle, 32 x 64: the rounded end of the progress bar
    def d(dr, w, h):
        x0 = 0 if side == 'left' else -w
        dr.ellipse([x0, 0, x0 + 2 * w - 1, h - 1], fill=color)
    return shape(32, 64, d)


def pill(w, h, color, outline):
    def d(dr, W, H):
        dr.rounded_rectangle([0, 0, W - 1, H - 1], radius=H // 2,
                             fill=color, outline=outline, width=SS * 2)
    return shape(w, h, d)


def dot(size, color):
    return shape(size, size, lambda dr, w, h: dr.ellipse([0, 0, w - 1, h - 1], fill=color))


WHITE = (255, 255, 255, 255)
TRACK = (255, 255, 255, 56)   # the unfilled part of the bar

os.makedirs(OUT, exist_ok=True)
logo().save(f'{OUT}/logo.png')
cap(WHITE, 'left').save(f'{OUT}/fill-left.png')
cap(WHITE, 'right').save(f'{OUT}/fill-right.png')
Image.new('RGBA', (4, 64), WHITE).save(f'{OUT}/fill-middle.png')
cap(TRACK, 'left').save(f'{OUT}/track-left.png')
cap(TRACK, 'right').save(f'{OUT}/track-right.png')
Image.new('RGBA', (4, 64), TRACK).save(f'{OUT}/track-middle.png')
pill(750, 100, (255, 255, 255, 40), (255, 255, 255, 70)).save(f'{OUT}/entry.png')
dot(64, WHITE).save(f'{OUT}/bullet.png')
print(f'Wrote images to {os.path.normpath(OUT)}')
