// SPDX-License-Identifier: GPL-2.0-or-later
// Frosted glass for the widgets, made from the wallpaper itself.
//
// The widgets live just above the wallpaper, so everything behind them is the
// wallpaper. When the wallpaper (or the monitor) changes, it is scaled once to
// how it appears on screen, at 1/4 size, and kept in memory (~0.5 MB). The glass
// for a widget at any position is then cut from that copy in a few milliseconds,
// which is fast enough to follow a widget while it is dragged:
//
//   crop (with a margin) → 3× box blur (≈ Gaussian, sigma ≈ 17 px) → darken just
//   enough to keep white text readable (mean luminance ≤ TARGET; multiplicative, so
//   the wallpaper's colours stay: no grey frost, no tint) → scale up to the widget
//   → round the corners in the alpha channel.
//
// The result is raw RGBA for an St.ImageContent: no files, nothing cached in St.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';

const F = 4;              // the in-memory copy is 1/F of the monitor
const PAD = 48;           // margin sampled around each widget (px)
const RADIUS = 4;         // box radius in 1/F px, 3 passes
const MAX_BRIGHTNESS = 0.86;
const TARGET = 0.13;      // relative luminance ceiling under white text

const LINEAR = new Float32Array(256);
for (let c = 0; c < 256; c++) {
    const v = c / 255;
    LINEAR[c] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

// In-place separable box blur over a w*h*3 Float32Array.
function boxBlur(px, w, h, r) {
    const tmp = new Float32Array(px.length);
    const norm = 1 / (2 * r + 1);
    const pass = (src, dst, len, count, stride, step) => {
        for (let line = 0; line < count; line++) {
            const base = line * stride;
            for (let ch = 0; ch < 3; ch++) {
                const at = i => src[base + Math.min(len - 1, Math.max(0, i)) * step + ch];
                let acc = 0;
                for (let i = -r; i <= r; i++)
                    acc += at(i);
                for (let i = 0; i < len; i++) {
                    dst[base + i * step + ch] = acc * norm;
                    acc += at(i + r + 1) - at(i - r);
                }
            }
        }
    };
    for (let k = 0; k < 3; k++) {
        pass(px, tmp, w, h, w * 3, 3);   // rows
        pass(tmp, px, h, w, 3, w * 3);   // columns
    }
}

// Distance inward from the edge of a w×h box with corner radius r, and the
// outward normal there, for the pixel centre (px, py).
function roundedEdge(px, py, w, h, r) {
    const x = px - w / 2, y = py - h / 2;
    const qx = Math.abs(x) - (w / 2 - r), qy = Math.abs(y) - (h / 2 - r);
    const sx = Math.sign(x) || 1, sy = Math.sign(y) || 1;
    if (qx > 0 && qy > 0) {
        const len = Math.hypot(qx, qy);
        return [r - len, qx / len * sx, qy / len * sy];
    }
    return qx > qy ? [r - qx, sx, 0] : [r - qy, 0, sy];
}

function sampleChannel(src, w, h, stride, fx, fy, c) {
    fx = Math.max(0, Math.min(w - 1.001, fx - 0.5));
    fy = Math.max(0, Math.min(h - 1.001, fy - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const at = (i, j) => src[j * stride + i * 4 + c];
    return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
           (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
}

// Liquid Glass edge, as on the dock (Blur my Shell's refraction effect): within
// LENS px of the edge the glass bends light, so it shows the glass further in,
// red and blue split a little; a thin rim catches the light, brightest on the
// top-left and bottom-right corners. Only the band along the edge is touched.
const LENS = 20;
const BEND = 0.9;         // how far the edge pulls the picture in, share of LENS
const FRINGE = 0.15;      // red/blue split, share of the bend
const RIM = 0.2;          // base strength of the bright rim
const SHINE = 0.5;        // extra on the corners facing the light
const LIGHT = [Math.SQRT1_2, Math.SQRT1_2];
function liquidRim(data, w, h, stride, r) {
    const src = Uint8Array.from(data);
    const band = Math.min(LENS, w / 2, h / 2);
    for (let j = 0; j < h; j++) {
        const nearRow = j < band || j >= h - band;
        for (let i = 0; i < w; i++) {
            if (!nearRow && i >= band && i < w - band)
                continue;
            const [d, nx, ny] = roundedEdge(i + 0.5, j + 0.5, w, h, r);
            if (d >= band || d < -1)
                continue;
            const t = Math.max(0, d) / band;
            const bend = (1 - Math.sqrt(t * (2 - t))) ** 0.7 * band * BEND;
            const k = j * stride + i * 4;
            const cx = i + 0.5, cy = j + 0.5;
            const rgb = [
                sampleChannel(src, w, h, stride, cx - nx * bend * (1 + FRINGE), cy - ny * bend * (1 + FRINGE), 0),
                sampleChannel(src, w, h, stride, cx - nx * bend, cy - ny * bend, 1),
                sampleChannel(src, w, h, stride, cx - nx * bend * (1 - FRINGE), cy - ny * bend * (1 - FRINGE), 2),
            ];
            // bright rim: a crisp line at the edge plus a soft glow inward
            const facing = Math.abs(nx * LIGHT[0] + ny * LIGHT[1]);
            const line = Math.max(0, 1 - Math.max(0, d) / 1.6);
            const glow = Math.exp(-Math.max(0, d) / 4) * 0.25;
            const light = Math.min(0.85, (line + glow) * (RIM + SHINE * facing ** 3));
            for (let c = 0; c < 3; c++)
                data[k + c] = Math.round(255 - (255 - rgb[c]) * (1 - light));
        }
    }
}

export class WallpaperGlass {
    constructor(onChanged) {
        this._bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const keys = ['picture-uri', 'picture-uri-dark', 'picture-options'];
        const changed = () => {
            this._base = null;
            onChanged();
        };
        this._ids = [
            [this._bg, this._bg.connect('changed', (_s, key) => keys.includes(key) && changed())],
            [this._iface, this._iface.connect('changed::color-scheme', changed)],
        ];
        this._base = null;
        this._removeOldCache();
    }

    _source() {
        const dark = this._iface.get_string('color-scheme') === 'prefer-dark';
        let uri = this._bg.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        if (!uri)
            uri = this._bg.get_string('picture-uri');
        const opts = this._bg.get_string('picture-options');
        if (!uri || opts === 'none')
            return null;
        const path = Gio.File.new_for_uri(uri).get_path();
        if (!path || path.endsWith('.xml'))
            return null;  // slideshows: fall back to plain translucent tiles
        return {path, opts};
    }

    // The wallpaper as shown on a mw×mh monitor, at 1/F size.
    _ensureBase(mw, mh) {
        if (this._base && this._base.mw === mw && this._base.mh === mh)
            return this._base;
        this._base = null;
        const src = this._source();
        if (!src)
            return null;

        let pix;
        try {
            pix = GdkPixbuf.Pixbuf.new_from_file(src.path);
            pix = pix.apply_embedded_orientation() ?? pix;
        } catch (e) {
            console.warn(`macos-widgets: cannot load wallpaper: ${e.message}`);
            return null;
        }
        const [W, H] = [pix.get_width(), pix.get_height()];

        // monitor point m shows source point (m + o) / s
        let sx, sy;
        switch (src.opts) {
        case 'stretched':
            [sx, sy] = [mw / W, mh / H];
            break;
        case 'scaled':
            sx = sy = Math.min(mw / W, mh / H);
            break;
        case 'centered':
            sx = sy = 1;
            break;
        default: // zoom, spanned, wallpaper
            sx = sy = Math.max(mw / W, mh / H);
        }
        const ox = (W * sx - mw) / 2;
        const oy = (H * sy - mh) / 2;

        const bw = Math.ceil(mw / F), bh = Math.ceil(mh / F);
        // GdkPixbuf can't scale an alpha image into one without alpha
        const small = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, pix.get_has_alpha(), 8, bw, bh);
        pix.scale(small, 0, 0, bw, bh, -ox / F, -oy / F, sx / F, sy / F, GdkPixbuf.InterpType.HYPER);

        const nc = small.get_n_channels(), stride = small.get_rowstride();
        const bytes = small.get_pixels();
        const rgb = new Uint8Array(bw * bh * 3);
        for (let j = 0; j < bh; j++) {
            for (let i = 0; i < bw; i++) {
                for (let c = 0; c < 3; c++)
                    rgb[(j * bw + i) * 3 + c] = bytes[j * stride + i * nc + c];
            }
        }
        this._base = {mw, mh, bw, bh, rgb};
        return this._base;
    }

    // Glass for a w×h widget at (x, y) on the monitor (logical px), or null when the
    // wallpaper can't be used. Returns {data: Uint8Array RGBA, width, height, stride}.
    tile(x, y, w, h, mw, mh, radius) {
        const base = this._ensureBase(mw, mh);
        if (!base)
            return null;
        const {bw, bh, rgb} = base;

        // crop (edges clamped) in 1/F pixels
        const x0 = Math.floor((x - PAD) / F), y0 = Math.floor((y - PAD) / F);
        const dw = Math.ceil((w + 2 * PAD) / F) + 1, dh = Math.ceil((h + 2 * PAD) / F) + 1;
        const px = new Float32Array(dw * dh * 3);
        for (let j = 0; j < dh; j++) {
            const sj = Math.min(bh - 1, Math.max(0, y0 + j));
            for (let i = 0; i < dw; i++) {
                const si = Math.min(bw - 1, Math.max(0, x0 + i));
                const s = (sj * bw + si) * 3, d = (j * dw + i) * 3;
                px[d] = rgb[s];
                px[d + 1] = rgb[s + 1];
                px[d + 2] = rgb[s + 2];
            }
        }
        boxBlur(px, dw, dh, RADIUS);

        // mean luminance of the area the widget covers
        const i0 = Math.round((x - x0 * F) / F), j0 = Math.round((y - y0 * F) / F);
        const i1 = Math.min(dw, i0 + Math.round(w / F)), j1 = Math.min(dh, j0 + Math.round(h / F));
        let sum = 0, n = 0;
        for (let j = j0; j < j1; j++) {
            for (let i = i0; i < i1; i++) {
                const k = (j * dw + i) * 3;
                const c = v => LINEAR[Math.max(0, Math.min(255, Math.round(v)))];
                sum += 0.2126 * c(px[k]) + 0.7152 * c(px[k + 1]) + 0.0722 * c(px[k + 2]);
                n++;
            }
        }
        const lum = n ? sum / n : 0;
        // multiplying sRGB by b scales linear luminance by about b^2.2
        const b = Math.min(MAX_BRIGHTNESS, lum > 0 ? (TARGET / lum) ** (1 / 2.2) : 1);

        const res = new Uint8Array(dw * dh * 3);
        for (let k = 0; k < px.length; k++)
            res[k] = Math.max(0, Math.min(255, Math.round(px[k] * b)));
        const blurred = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(res),
            GdkPixbuf.Colorspace.RGB, false, 8, dw, dh, dw * 3);

        // dest pixel j shows blurred pixel (j - offset) / F
        const out = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, w, h);
        blurred.scale(out, 0, 0, w, h, -(x - x0 * F), -(y - y0 * F), F, F,
            GdkPixbuf.InterpType.BILINEAR);

        const stride = out.get_rowstride();
        const data = out.get_pixels();
        liquidRim(data, w, h, stride, Math.min(radius, w / 2, h / 2));
        // rounded corners, anti-aliased, in the alpha channel
        const r = Math.min(radius, w / 2, h / 2);
        const rc = Math.ceil(r);
        for (let j = 0; j < h; j++) {
            const inTop = j < rc, inBottom = j >= h - rc;
            for (let i = 0; i < w; i++) {
                const a = j * stride + i * 4 + 3;
                data[a] = 255;
                if (!inTop && !inBottom)
                    continue;
                const left = i < rc, right = i >= w - rc;
                if (!left && !right)
                    continue;
                const cx = left ? r : w - r, cy = inTop ? r : h - r;
                const dx = i + 0.5 - cx, dy = j + 0.5 - cy;
                if ((left && dx > 0) || (right && dx < 0) || (inTop && dy > 0) || (inBottom && dy < 0))
                    continue;
                const cov = Math.max(0, Math.min(1, r - Math.hypot(dx, dy) + 0.5));
                data[a] = Math.round(255 * cov);
            }
        }
        return {data, width: w, height: h, stride};
    }

    // The first version saved tiles as PNGs in ~/.cache/macos-widgets: remove them.
    _removeOldCache() {
        try {
            const dir = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(), 'macos-widgets']));
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null))) {
                if (info.get_name().endsWith('.png'))
                    dir.get_child(info.get_name()).delete(null);
            }
            en.close(null);
            dir.delete(null);
        } catch (e) {
            // nothing there
        }
    }

    destroy() {
        for (const [obj, id] of this._ids)
            obj.disconnect(id);
        this._ids = [];
        this._base = null;
    }
}
