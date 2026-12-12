// SPDX-License-Identifier: GPL-2.0-or-later
// Shared helpers: the widget frame, progress rings, formatting and small state files.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

export const SMALL = 170;          // macOS small widget (logical px)
export const GAP = 16;
export const MEDIUM_W = 2 * SMALL + GAP;

export const GREEN = [0x32, 0xd7, 0x4b];
export const RED = [0xff, 0x45, 0x3a];
export const BLUE = [0x0a, 0x84, 0xff];
export const PURPLE = [0xbf, 0x5a, 0xf2];
export const TEAL = [0x64, 0xd2, 0xff];

// One widget: a glass image (the blurred wallpaper behind it, see glass.js), and
// above it the frame (hairline border, padding) holding the widget's own actors in
// `content`. Clicks, drags and resizing are handled by extension.js.
//
// Sizes are macOS's: small, medium, large. A subclass keeps its data separate from
// its view: build() creates the view for this.size inside this.content, refresh()
// fills it from the data. setSize() swaps the view without touching the data.
export const RADIUS = 22;
export const SIZES = {
    small: [SMALL, SMALL],
    medium: [MEDIUM_W, SMALL],
    large: [MEDIUM_W, MEDIUM_W],
};
export const SIZE_NAMES = ['small', 'medium', 'large'];

export class Widget {
    constructor(id, size) {
        this.id = id;
        this.defaultSize = size;
        this.size = size;
        this.actor = new St.Widget({
            name: `macos-widget-${id}`,
            style_class: 'macos-widget',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
        });
        this._glass = new St.Widget({x_expand: true, y_expand: true});
        this.actor.add_child(this._glass);
        this.content = null;
    }

    get width() {
        return SIZES[this.size][0];
    }

    get height() {
        return SIZES[this.size][1];
    }

    // Subclasses: build() and refresh(); call rebuild() once their data exists.
    build() {}

    refresh() {}

    rebuild() {
        for (const name of SIZE_NAMES)
            this.actor.remove_style_class_name(`macos-widget-${name}`);
        this.actor.add_style_class_name(`macos-widget-${this.size}`);
        this.actor.set_size(this.width, this.height);
        this.content?.destroy();
        this.content = new St.BoxLayout({
            style_class: 'macos-widget-content',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        this.actor.add_child(this.content);
        this.build();
        this.refresh();
    }

    setSize(size) {
        if (!(size in SIZES) || size === this.size)
            return false;
        this.size = size;
        this.rebuild();
        return true;
    }

    // a box for build(); vertical by default
    box(styleClass = null, props = {}, vertical = true) {
        return new St.BoxLayout({
            style_class: styleClass,
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            ...props,
        });
    }

    // tile: {data, width, height, stride} from WallpaperGlass.tile(), or null
    setGlass(tile) {
        if (!tile) {
            this._glass.set_content(null);
            this._image = null;
            this.actor.remove_style_class_name('macos-widget-glass');
            return;
        }
        if (!this._image || this._imageSize !== `${tile.width}x${tile.height}`) {
            this._image = St.ImageContent.new_with_preferred_size(tile.width, tile.height);
            this._imageSize = `${tile.width}x${tile.height}`;
            this._glass.set_content(this._image);
        }
        const cogl = global.stage.context.get_backend().get_cogl_context();
        this._image.set_bytes(cogl, new GLib.Bytes(tile.data), Cogl.PixelFormat.RGBA_8888,
            tile.width, tile.height, tile.stride);
        this.actor.add_style_class_name('macos-widget-glass');
    }

    destroy() {
        this.actor.destroy();
    }
}

// A horizontal bar for lists: track and fill.
export class Bar {
    constructor(height = 4) {
        this.actor = new St.DrawingArea({style_class: 'macos-bar', height, x_expand: true});
        this._from = 0;
        this._to = 0;
        this._color = GREEN;
        this.actor.connect('repaint', () => {
            const cr = this.actor.get_context();
            const [w, h] = this.actor.get_surface_size();
            const r = h / 2;
            const pill = (x0, x1) => {
                x1 = Math.max(x1, x0 + h);
                cr.newSubPath();
                cr.arc(x0 + r, r, r, Math.PI / 2, 3 * Math.PI / 2);
                cr.arc(x1 - r, r, r, -Math.PI / 2, Math.PI / 2);
                cr.closePath();
            };
            cr.setSourceRGBA(1, 1, 1, 0.16);
            pill(0, w);
            cr.fill();
            if (this._to > this._from || this._to > 0) {
                const [R, G, B] = this._color;
                cr.setSourceRGBA(R / 255, G / 255, B / 255, 1);
                const x0 = Math.min(w - h, this._from * w);
                pill(x0, Math.min(w, this._to * w));
                cr.fill();
            }
            cr.$dispose();
        });
    }

    set(value, color = this._color) {
        this.setRange(0, value, color);
    }

    // fill from `from` to `to` (both 0..1)
    setRange(from, to, color = this._color) {
        this._from = Math.max(0, Math.min(1, from));
        this._to = Math.max(this._from, Math.min(1, to));
        this._color = color;
        this.actor.queue_repaint();
    }
}

// A line chart of recent samples (0..1), newest on the right.
export class Sparkline {
    constructor(height, colors) {
        this.actor = new St.DrawingArea({height, x_expand: true});
        this._series = colors.map(color => ({color, values: []}));
        this.actor.connect('repaint', () => this._paint());
    }

    // values: arrays (one per colour) of numbers in 0..1
    set(...series) {
        series.forEach((values, i) => (this._series[i].values = values));
        this.actor.queue_repaint();
    }

    _paint() {
        const cr = this.actor.get_context();
        const [w, h] = this.actor.get_surface_size();
        cr.setLineWidth(1);
        cr.setSourceRGBA(1, 1, 1, 0.10);
        for (const f of [0, 0.5, 1]) {
            const y = Math.round(f * (h - 1)) + 0.5;
            cr.moveTo(0, y);
            cr.lineTo(w, y);
            cr.stroke();
        }
        for (const {color: [R, G, B], values} of this._series) {
            const n = values.length;
            if (n < 2)
                continue;
            const step = w / (HISTORY - 1);
            const x0 = w - (n - 1) * step;
            const pt = i => [x0 + i * step, h - 1 - Math.max(0, Math.min(1, values[i])) * (h - 2)];
            cr.moveTo(...pt(0));
            for (let i = 1; i < n; i++)
                cr.lineTo(...pt(i));
            cr.lineTo(x0 + (n - 1) * step, h);
            cr.lineTo(x0, h);
            cr.closePath();
            cr.setSourceRGBA(R / 255, G / 255, B / 255, 0.22);
            cr.fill();
            cr.moveTo(...pt(0));
            for (let i = 1; i < n; i++)
                cr.lineTo(...pt(i));
            cr.setLineWidth(1.5);
            cr.setSourceRGBA(R / 255, G / 255, B / 255, 1);
            cr.stroke();
        }
        cr.$dispose();
    }
}
export const HISTORY = 60;   // samples kept for sparklines (2 min at 2 s)

export function launchApp(desktopId) {
    const app = Shell.AppSystem.get_default().lookup_app(desktopId);
    if (app)
        app.activate();
    return !!app;
}

export function label(text, styleClass, props = {}) {
    return new St.Label({text, style_class: styleClass, ...props});
}

// Circular progress ring with something (label or icon) in the middle.
export class Ring {
    constructor(size = 62, width = 6) {
        this._size = size;
        this._width = width;
        this._value = 0;
        this._color = GREEN;
        this._empty = true;
        this._bolt = false;

        this.actor = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            width: size,
            height: size,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._area = new St.DrawingArea({width: size, height: size});
        this._area.connect('repaint', () => this._paint());
        this.actor.add_child(this._area);

        this.center = new St.Bin({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this.actor.add_child(this.center);
    }

    // value in 0..1, or null for an empty slot
    set(value, color = this._color, bolt = false) {
        const empty = value === null || value === undefined;
        const v = empty ? 0 : Math.max(0, Math.min(1, value));
        if (empty === this._empty && Math.abs(v - this._value) < 0.002 &&
            color === this._color && bolt === this._bolt)
            return;
        this._empty = empty;
        this._value = v;
        this._color = color;
        this._bolt = bolt;
        this._area.queue_repaint();
    }

    _paint() {
        const cr = this._area.get_context();
        const [w, h] = this._area.get_surface_size();
        const lw = this._width;
        const r = (Math.min(w, h) - lw) / 2;
        const [cx, cy] = [w / 2, h / 2];

        cr.setLineWidth(lw);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSourceRGBA(1, 1, 1, 0.16);
        cr.arc(cx, cy, r, 0, 2 * Math.PI);
        cr.stroke();

        if (!this._empty && this._value > 0) {
            const [R, G, B] = this._color;
            cr.setSourceRGBA(R / 255, G / 255, B / 255, 1);
            const start = -Math.PI / 2;
            cr.arc(cx, cy, r, start, start + 2 * Math.PI * this._value);
            cr.stroke();
        }

        if (this._bolt) {
            // small charging bolt on a dark disc, top-right of the ring
            const bx = cx + r * 0.72, by = cy - r * 0.72, br = lw * 1.45;
            cr.setSourceRGBA(0.10, 0.11, 0.13, 1);
            cr.arc(bx, by, br, 0, 2 * Math.PI);
            cr.fill();
            const s = br * 0.62;
            cr.setSourceRGBA(1, 1, 1, 1);
            cr.moveTo(bx + 0.15 * s, by - 1.0 * s);
            cr.lineTo(bx - 0.55 * s, by + 0.15 * s);
            cr.lineTo(bx - 0.02 * s, by + 0.15 * s);
            cr.lineTo(bx - 0.18 * s, by + 1.0 * s);
            cr.lineTo(bx + 0.55 * s, by - 0.18 * s);
            cr.lineTo(bx + 0.02 * s, by - 0.18 * s);
            cr.closePath();
            cr.fill();
        }
        cr.$dispose();
    }
}

export function formatDuration(seconds) {
    const m = Math.floor(seconds / 60);
    const h = Math.floor(m / 60);
    if (h > 0)
        return `${h}h ${m % 60}m`;
    return `${m}m`;
}

export function formatRate(bytesPerSec) {
    const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    let v = bytesPerSec, i = 0;
    while (v >= 1000 && i < units.length - 1) {
        v /= 1000;
        i++;
    }
    const digits = i === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 1;
    return `${v.toFixed(digits)} ${units[i]}`;
}

// Small JSON files under ~/.local/share/macos-widgets/
export function stateDir() {
    const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'macos-widgets']);
    GLib.mkdir_with_parents(dir, 0o700);
    return dir;
}

export function loadJSON(name, fallback) {
    try {
        const [ok, bytes] = GLib.file_get_contents(GLib.build_filenamev([stateDir(), name]));
        if (ok)
            return JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) {
        // missing or unreadable: start fresh
    }
    return fallback;
}

export function saveJSON(name, data) {
    try {
        GLib.file_set_contents(GLib.build_filenamev([stateDir(), name]), JSON.stringify(data));
    } catch (e) {
        console.warn(`macos-widgets: could not save ${name}: ${e.message}`);
    }
}

export function readProc(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? new TextDecoder().decode(bytes) : '';
    } catch (e) {
        return '';
    }
}
