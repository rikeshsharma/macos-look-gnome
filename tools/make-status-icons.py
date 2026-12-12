#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Draw the menu bar status icons: Wi-Fi, battery, volume and power mode.

    tools/make-status-icons.py [OUT_DIR]   default: icons/macOS-Look in the repo

Stock symbolic icons are drawn on a 16 px grid with 1 px lines, which look thin
and soft next to a Mac's menu bar. These are original drawings on an 18 px grid
with heavier, Mac-weight shapes, shown at exactly 18 px so nothing is resampled.

They are symbolic icons: GNOME recolours every fill to the text colour (white on
dark, black on light), so every shape is a filled path, never a stroke. Dim parts
use opacity, as GNOME's own icons do; low battery uses the "error" class (red).

The theme inherits the user's icon theme for everything else (see index.theme).
"""
import math, os, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'icons', 'macOS-Look')
DIR = os.path.join(OUT, 'symbolic', 'status')
S = 18
DIM = 0.3


def svg(*shapes):
    body = '\n'.join(f'  {s}' for s in shapes)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{S}" height="{S}" '
            f'viewBox="0 0 {S} {S}">\n{body}\n</svg>\n')


def path(d, opacity=1.0, cls=None, evenodd=False):
    extra = f' opacity="{opacity}"' if opacity < 1 else ''
    extra += ' fill-rule="evenodd"' if evenodd else ''
    extra += f' class="{cls}"' if cls else ''
    return f'<path d="{d}"{extra}/>'


def f(v):
    return f'{v:.3f}'.rstrip('0').rstrip('.')


def pt(cx, cy, r, deg):
    # deg measured from "up", clockwise
    a = math.radians(deg)
    return cx + r * math.sin(a), cy - r * math.cos(a)


def arc(cx, cy, r, a0, a1):
    """Cubic Béziers along a circle from angle a0 to a1 (degrees from up,
    clockwise), starting at the current point. GNOME Shell's symbolic icon
    loader is happiest with plain M/L/C/Z paths, so no SVG arc commands."""
    n = max(1, math.ceil(abs(a1 - a0) / 90))
    step = (a1 - a0) / n
    k = 4 / 3 * math.tan(math.radians(step) / 4)
    out = ''
    for i in range(n):
        s0, s1 = a0 + i * step, a0 + (i + 1) * step
        p0, p1 = pt(cx, cy, r, s0), pt(cx, cy, r, s1)
        # tangent (clockwise) at angle t: (cos t, sin t)
        t0, t1 = math.radians(s0), math.radians(s1)
        c0 = (p0[0] + k * r * math.cos(t0), p0[1] + k * r * math.sin(t0))
        c1 = (p1[0] - k * r * math.cos(t1), p1[1] - k * r * math.sin(t1))
        out += f'C{f(c0[0])} {f(c0[1])} {f(c1[0])} {f(c1[1])} {f(p1[0])} {f(p1[1])}'
    return out


def band(cx, cy, r_in, r_out, a0, a1):
    """An arc-shaped band with round ends, from angle a0 to a1 (degrees from up)."""
    w = (r_out - r_in) / 2
    rm = (r_in + r_out) / 2
    o0 = pt(cx, cy, r_out, a0)
    e0, e1 = pt(cx, cy, rm, a0), pt(cx, cy, rm, a1)
    return (f'M{f(o0[0])} {f(o0[1])}' + arc(cx, cy, r_out, a0, a1) +
            # round end: half a circle around the band's centre line
            arc(e1[0], e1[1], w, a1, a1 + 180) +
            arc(cx, cy, r_in, a1, a0) +
            arc(e0[0], e0[1], w, a0 + 180, a0 + 360) + 'Z')


def sector(cx, cy, r, a0, a1):
    p0 = pt(cx, cy, r, a0)
    return f'M{f(cx)} {f(cy)}L{f(p0[0])} {f(p0[1])}' + arc(cx, cy, r, a0, a1) + 'Z'


def rrect(x0, y0, x1, y1, r, hole=False):
    """Rounded rectangle; hole=True draws it the other way round, so with the
    default nonzero fill it cuts a hole in the shape before it."""
    pts = [(x1 - r, y0 + r, 0), (x1 - r, y1 - r, 90), (x0 + r, y1 - r, 180), (x0 + r, y0 + r, 270)]
    if not hole:
        d = f'M{f(x0 + r)} {f(y0)}'
        for cx, cy, a in pts:
            q = pt(cx, cy, r, a)
            d += f'L{f(q[0])} {f(q[1])}' + arc(cx, cy, r, a, a + 90)
        return d + 'Z'
    d = f'M{f(x0 + r)} {f(y0)}'
    for cx, cy, a in reversed(pts):
        q = pt(cx, cy, r, a + 90)
        d += f'L{f(q[0])} {f(q[1])}' + arc(cx, cy, r, a + 90, a)
    return d + 'Z'


# ---------------------------------------------------------------- Wi-Fi
# A fan of a dot and three arcs, 45° each side of up, scaled to about 17 px
# across with its base on y = 15.
SPAN = 45
K = 8.4 / (15 * math.sin(math.radians(SPAN)))
WX, WY = 9, 15


def wifi(lit, all_dim=False):
    """lit: how many parts are bright, 0..4 (dot, then the three arcs)."""
    parts = [sector(WX, WY, 3.0 * K, -SPAN, SPAN),
             band(WX, WY, 5.0 * K, 7.0 * K, -SPAN, SPAN),
             band(WX, WY, 9.0 * K, 11.0 * K, -SPAN, SPAN),
             band(WX, WY, 13.0 * K, 15.0 * K, -SPAN, SPAN)]
    return svg(*[path(d, 1.0 if (i < lit and not all_dim) else DIM)
                 for i, d in enumerate(parts)])


# ---------------------------------------------------------------- battery
BX0, BY0, BX1, BY1 = 0.5, 4.0, 15.5, 14.0   # body, outer edge
LINE = 1.5


# Bolt for "charging", inside the body's opening (y 5.5..12.5)
BOLT = 'M9.6 6.0L6.2 9.4H8.4L7.8 12.0L11.2 8.4H9.0Z'


def battery(level, charging=False):
    """Parts with different opacity never overlap: GNOME decodes the colours
    of symbolic icons from the rendered pixels, and overlaps come out green."""
    shapes = [path(rrect(BX0, BY0, BX1, BY1, 3.2) +
                   rrect(BX0 + LINE, BY0 + LINE, BX1 - LINE, BY1 - LINE, 1.9, hole=True), 0.55),
              path(rrect(16.25, 7.25, 17.75, 10.75, 0.75), 0.55)]   # terminal nub
    fx0, fy0, fx1, fy1 = BX0 + 2.5, BY0 + 2.5, BX1 - 2.5, BY1 - 2.5
    fill = ''
    if level > 0:
        w = max(1.6, (fx1 - fx0) * level / 100)
        fill = rrect(fx0, fy0, fx0 + w, fy1, 1.0)
    if charging:
        # even-odd: the bolt is cut out of the charge level and solid elsewhere
        shapes.append(path(fill + BOLT, evenodd=True))
    elif fill:
        shapes.append(path(fill, cls='error' if level <= 10 else None))
    return svg(*shapes)


# ---------------------------------------------------------------- volume
def speaker():
    return path('M1.8 6.6H4.6L8.4 3.3C8.9 2.9 9.6 3.2 9.6 3.9V14.1C9.6 14.8 8.9 15.1 8.4 14.7'
                'L4.6 11.4H1.8C1.3 11.4 1 11.1 1 10.6V7.4C1 6.9 1.3 6.6 1.8 6.6Z')


def volume(waves, muted=False):
    shapes = [speaker()]
    radii = [(3.2, 4.8), (5.8, 7.4), (8.4, 10.0)]
    for i, (a, b) in enumerate(radii):
        shapes.append(path(band(8.0, 9, a, b, 50, 130), 1.0 if (i < waves and not muted) else DIM))
    if muted:
        shapes = [speaker(), path(band(8.0, 9, 3.2, 4.8, 50, 130), DIM)]
        # a small cross where the waves would be
        c = 'M11.6 6.4L13.6 8.4L15.6 6.4L16.7 7.5L14.7 9.5L16.7 11.5L15.6 12.6L13.6 10.6L11.6 12.6L10.5 11.5L12.5 9.5L10.5 7.5Z'
        shapes.append(path(c))
    return svg(*shapes)


# ---------------------------------------------------------------- power mode
def gauge(angle):
    cx, cy = 9, 11.5
    shapes = [path(band(cx, cy, 6.0, 7.75, -110, 110))]
    tip = pt(cx, cy, 5.0, angle)
    a = math.radians(angle)
    hw = 1.7                                          # needle half-width at the hub
    nx, ny = math.cos(a) * hw, math.sin(a) * hw
    shapes.append(path(f'M{f(cx + nx)} {f(cy + ny)}L{f(tip[0])} {f(tip[1])}L{f(cx - nx)} {f(cy - ny)}' +
                       arc(cx, cy, hw, angle + 270, angle + 90) + 'Z'))
    return svg(*shapes)


ICONS = {
    'network-wireless-signal-none-symbolic': wifi(0),
    'network-wireless-signal-weak-symbolic': wifi(1),
    'network-wireless-signal-ok-symbolic': wifi(2),
    'network-wireless-signal-good-symbolic': wifi(3),
    'network-wireless-signal-excellent-symbolic': wifi(4),
    'network-wireless-connected-symbolic': wifi(4),
    'network-wireless-acquiring-symbolic': wifi(0, all_dim=True),
    'network-wireless-offline-symbolic': wifi(0, all_dim=True),
    'network-wireless-disabled-symbolic': wifi(0, all_dim=True),
    'network-wireless-no-route-symbolic': wifi(0, all_dim=True),
    'audio-volume-muted-symbolic': volume(0, muted=True),
    'audio-volume-low-symbolic': volume(1),
    'audio-volume-medium-symbolic': volume(2),
    'audio-volume-high-symbolic': volume(3),
    'audio-volume-overamplified-symbolic': volume(3),
    'power-profile-power-saver-symbolic': gauge(-60),
    'power-profile-balanced-symbolic': gauge(0),
    'power-profile-performance-symbolic': gauge(60),
    'battery-missing-symbolic': battery(0),
}
for lvl in range(0, 101, 10):
    ICONS[f'battery-level-{lvl}-symbolic'] = battery(lvl)
    ICONS[f'battery-level-{lvl}-charging-symbolic'] = battery(lvl, charging=True)
ICONS['battery-level-100-charged-symbolic'] = battery(100)
ICONS['battery-full-charged-symbolic'] = battery(100)

INDEX = """[Icon Theme]
Name=macOS Look
Comment=Mac-weight menu bar status icons; everything else comes from the inherited theme
Inherits={inherits},Adwaita,hicolor
Directories=symbolic/status

[symbolic/status]
Context=Status
Size=18
MinSize=8
MaxSize=512
Type=Scalable
"""

if __name__ == '__main__':
    inherits = os.environ.get('INHERITS', 'Yaru')
    os.makedirs(DIR, exist_ok=True)
    for name, data in ICONS.items():
        with open(os.path.join(DIR, name + '.svg'), 'w') as fh:
            fh.write(data)
    with open(os.path.join(OUT, 'index.theme'), 'w') as fh:
        fh.write(INDEX.format(inherits=inherits))
    print(f'Wrote {len(ICONS)} icons to {os.path.normpath(OUT)} (inherits {inherits})')
