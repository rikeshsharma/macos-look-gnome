#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Build the "macOS Look" sound theme: original, synthesized Mac-style sounds.

    tools/make-sounds.py [OUT_DIR]     default: sounds/macos-look in the repo

Nothing here is sampled from Apple; every sound is made from sine waves, noise
and simple resonators, so the theme can be shared under this repo's licence.
Event names follow the freedesktop sound naming spec; events the theme leaves
out fall back to the Yaru and freedesktop themes. Events a Mac plays nothing
for (plugging in a USB stick, logging in, ...) get a short silence.
"""
import math, os, random, struct, sys, wave

SR = 48000
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')


def buf(seconds):
    return [0.0] * int(SR * seconds)


def add(dst, src, at=0.0, gain=1.0):
    o = int(at * SR)
    for i, v in enumerate(src):
        if o + i < len(dst):
            dst[o + i] += v * gain


def partials(freq, parts, length, attack=0.002, bend=0.0):
    """A struck, bell-like tone. parts: [(ratio, gain, decay seconds)].
    bend: pitch glide in semitones over the first 60 ms."""
    out = buf(length)
    for ratio, gain, decay in parts:
        phase = 0.0
        for i in range(len(out)):
            t = i / SR
            f = freq * ratio * 2 ** (bend * max(0.0, 1 - t / 0.06) / 12)
            phase += 2 * math.pi * f / SR
            env = min(1.0, t / attack) * math.exp(-t / decay)
            out[i] += gain * env * math.sin(phase)
    return out


def resonate(x, freq, decay):
    """Two-pole resonator: rings at freq for about `decay` seconds."""
    r = math.exp(-1 / (decay * SR))
    c = 2 * r * math.cos(2 * math.pi * freq / SR)
    y1 = y2 = 0.0
    out = []
    for v in x:
        y = v * (1 - r) + c * y1 - r * r * y2
        out.append(y)
        y2, y1 = y1, y
    return out


def noise(length, rng):
    return [rng.uniform(-1, 1) for _ in range(int(SR * length))]


def lowpass(x, cutoff):
    a = 1 - math.exp(-2 * math.pi * cutoff / SR)
    y, out = 0.0, []
    for v in x:
        y += a * (v - y)
        out.append(y)
    return out


def finish(x, peak):
    """Normalize to `peak` and fade the last 15 ms so it never clicks."""
    m = max(abs(v) for v in x) or 1.0
    x = [v * peak / m for v in x]
    fade = int(0.015 * SR)
    for i in range(min(fade, len(x))):
        x[-1 - i] *= i / fade
    return x


# --- the sounds ---------------------------------------------------------------

def tink():  # alert: a small, bright metal tap
    return finish(partials(2093, [(1, 1, .16), (2.76, .35, .07), (5.40, .12, .03)], .45), .45)


def boop():  # warning: a soft, round, falling note
    x = partials(660, [(1, 1, .09), (2, .15, .05)], .35, attack=.006, bend=2.5)
    return finish(x, .5)


def basso():  # error: lower and duller than the warning
    x = partials(330, [(1, 1, .12), (2, .3, .07), (3, .1, .04)], .45, attack=.008, bend=1.5)
    return finish(x, .55)


def pop():  # volume change: a short soft pop
    out = buf(.08)
    phase = 0.0
    for i in range(len(out)):
        t = i / SR
        f = 300 + 900 * math.exp(-t / .006)
        phase += 2 * math.pi * f / SR
        out[i] = math.sin(phase) * min(1, t / .0008) * math.exp(-t / .014)
    return finish(out, .5)


def glass(notes=((1319, 0.0),)):  # notifications: struck glass
    out = buf(1.3)
    for f, at in notes:
        g = .7 if at else 1.0
        add(out, partials(f, [(1, 1, .45), (2.32, .4, .2), (4.25, .18, .1), (6.63, .07, .05)], 1.3 - at), at, g)
    return finish(out, .45)


def chime():  # charger plugged in: a soft, clear ding
    x = partials(1568, [(1, 1, .5), (2, .25, .25), (3.01, .08, .12)], 1.0, attack=.004)
    return finish(x, .4)


def click(rng, body, decay, thump):
    burst = [v * math.exp(-i / (.0015 * SR)) for i, v in enumerate(noise(.05, rng))]
    out = [a * .6 + b * .4 for a, b in zip(resonate(burst, body, decay), resonate(burst, body * 2.3, decay * .6))]
    low = partials(thump, [(1, 1, .012)], .05, attack=.0005)
    return [a + .35 * b for a, b in zip(out, low)]


def shutter():  # screenshot: a camera shutter, open then close
    rng = random.Random(3)
    out = buf(.25)
    add(out, click(rng, 2600, .018, 190), 0.0, 1.0)
    add(out, click(rng, 2100, .022, 150), .085, .75)
    return finish(out, .55)


def crumple(length, crackles, seed):  # trash: paper crumpling
    rng = random.Random(seed)
    out = buf(length)
    # a quiet rustle underneath, swelling then fading
    rustle = lowpass(noise(length, rng), 2500)
    for i, v in enumerate(rustle):
        t = i / len(rustle)
        out[i] += .1 * v * math.sin(math.pi * t) ** 1.5
    # sharp paper crackles, densest in the middle
    for _ in range(crackles):
        t = rng.betavariate(2, 2.4) * (length - .03)
        n = int(rng.uniform(.002, .007) * SR)
        burst = [v * math.exp(-i / (n / 3)) for i, v in enumerate(noise(n / SR, rng))]
        burst = resonate(burst + [0.0] * int(.02 * SR), rng.uniform(1800, 6500), rng.uniform(.002, .006))
        add(out, burst, t, rng.uniform(.4, 1.0))
    return finish(out, .5)


def silence():
    return buf(.02)


SOUNDS = {
    'bell': tink,
    'bell-terminal': tink,
    'bell-window-system': tink,
    'complete': tink,
    'dialog-question': boop,
    'dialog-warning': boop,
    'dialog-error': basso,
    'audio-volume-change': pop,
    'message': glass,
    'message-new-email': glass,
    'message-new-instant': lambda: glass(((1319, 0.0), (1976, .11))),
    'power-plug': chime,
    'screen-capture': shutter,
    'trash-empty': lambda: crumple(.6, 70, 1),
    'macos-trash-move': lambda: crumple(.28, 22, 2),  # used by the macos-sounds extension
    'power-unplug': silence,
    'device-added': silence,
    'device-removed': silence,
    'desktop-login': silence,
    'desktop-logoff': silence,
    'system-ready': silence,
}

INDEX = """[Sound Theme]
Name=macOS Look
Comment=Mac-style sounds for macOS Look for GNOME (original, synthesized)
Inherits=Yaru,freedesktop
Directories=stereo

[stereo]
OutputProfile=stereo
"""


def write(path, x):
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(b''.join(struct.pack('<h', int(max(-1, min(1, v)) * 32767)) for v in x))


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'sounds', 'macos-look')
    os.makedirs(os.path.join(out, 'stereo'), exist_ok=True)
    with open(os.path.join(out, 'index.theme'), 'w') as f:
        f.write(INDEX)
    for name, make in SOUNDS.items():
        write(os.path.join(out, 'stereo', name + '.wav'), make())
        print(' ', name)


if __name__ == '__main__':
    main()
