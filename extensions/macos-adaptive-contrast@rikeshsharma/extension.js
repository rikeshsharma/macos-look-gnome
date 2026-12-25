// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style adaptive contrast for GNOME Shell 50.
//
// macOS picks black or white text for the menu bar, menus and other glass surfaces
// from what is really behind them. This does the same: it measures the final
// background of each surface and adds .macos-on-light (see stylesheet.css) when black
// text reads better than white, by WCAG contrast.
//
//  top bar : sampled where it is, every few seconds and on overview, wallpaper and
//            monitor changes (it has no material, so what's under it is the wallpaper
//            or the overview). Text pixels are a small minority, so the median of the
//            strip is the background. Hysteresis keeps it from flickering.
//  desktop : desktop-icon labels (DING) sit straight on the wallpaper. DING only has a
//            global switch, dark-text-in-labels, so the wallpaper under the label
//            strips of its icon grid is measured (only while no window covers them)
//            and the switch is flipped, with hysteresis, when that area is light.
//  popups  : menus, Control Center, calendar, OSD and notification banners get their
//            colour once, before their content shows, and keep it until they close.
//            Only what is behind them counts: the backdrop's luminance times the glass
//            factor. The surface itself is never measured, because its own text would
//            tip the result (white text makes it look lighter, so black wins; black
//            text makes it look darker, so white wins). Popups that are still closing
//            are looked through as well, using what they had behind them.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as OsdWindow from 'resource:///org/gnome/shell/ui/osdWindow.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');
Gio._promisify(Shell.Screenshot, 'composite_to_stream');

const LIGHT = 'macos-on-light';
const BAR_TO_LIGHT = 0.21;       // hysteresis for the continuously sampled bar
const BAR_TO_DARK = 0.15;
const BAR_INTERVAL_S = 3;
const DESKTOP_EVERY = 4;         // desktop labels: every 4th bar tick (12 s)
const DING = 'org.gnome.shell.extensions.ding';
// DING's grid cell and icon sizes per icon-size (ding@rastersoft.com/app/enums.js)
const DING_CELL = {tiny: [70, 80, 36], small: [90, 90, 48], standard: [120, 106, 64], large: [130, 138, 96]};

// How much of the backdrop's luminance (linear) is left under the glass. All popups use
// the same Blur my Shell pipeline and nearly the same smoke. Measured without text: 0.38
// over white, 0.44-0.48 over a bright sky. Fixed on purpose: learning it while running
// went wrong when another panel was still fading out behind the measured one.
const GLASS = 0.42;
const PREFER_WHITE = 1.4;        // black must read this much better; near-ties are white
const HOLD_MS = 300;             // show the content by then, decided or not
const REVEAL_MS = 80;
const SHADOW = 45;               // how far a popup's shadow reaches past its edge
// Popups carry text all over, and what is behind them is rarely even (half sky, half
// window). The median can say "light" while the text sits on a dark part, so black is
// only used where it reads better in its worst place than white does in its worst place.
// Our black is 85 % opaque, so it never gets darker than this against the glass:
const DARK_TEXT = 0.0066;

function linear(c) {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

// Median relative luminance of a stage area.
async function measure(x, y, w, h) {
    return median(await samples(x, y, w, h));
}

// How much better black text reads than white on these samples: > 1 = use black.
// The outer 15 % on each side is left out (the text itself, icons, edges).
function blackOverWhite(values, factor = 1) {
    values.sort((x, y) => x - y);
    const lo = values[Math.floor(values.length * 0.15)] * factor;
    const hi = values[Math.floor(values.length * 0.85)] * factor;
    return ((lo + 0.05) / (DARK_TEXT + 0.05)) / (1.05 / (hi + 0.05));
}

function median(values) {
    if (!values?.length)
        return null;
    values.sort((x, y) => x - y);
    return values[values.length >> 1];
}

async function samples(x, y, w, h) {
    return (await sampleGrid(x, y, w, h, false))?.values ?? [];
}

// The same as a grid: values[row * cols + col] is the stage point (x + col * step, …).
// quick: draw a small copy (about 5 ms instead of 80 for a big panel).
async function sampleGrid(x, y, w, h, quick = true) {
    const stage = global.stage;
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(Math.ceil(w), stage.width - x);
    h = Math.min(Math.ceil(h), stage.height - y);
    if (w < 4 || h < 4)
        return null;

    const stream = Gio.MemoryOutputStream.new_resizable();
    const scale = quick ? Math.min(1, Math.sqrt(4000 / (w * h))) : 1;
    if (scale < 1) {
        const texture = stage.paint_to_content(new Mtk.Rectangle({x, y, width: w, height: h}),
            scale, stage.get_color_state(), Clutter.PaintFlag.NO_CURSORS).get_texture();
        await Shell.Screenshot.composite_to_stream(texture, 0, 0,
            texture.get_width(), texture.get_height(), 1, null, 0, 0, 1, stream);
    } else {
        await new Shell.Screenshot().screenshot_area(x, y, w, h, stream);
    }
    stream.close(null);
    const pixbuf = GdkPixbuf.Pixbuf.new_from_stream(
        Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);

    const px = pixbuf.get_pixels();
    const stride = pixbuf.get_rowstride();
    const n = pixbuf.get_n_channels();
    const pw = pixbuf.get_width(), ph = pixbuf.get_height();
    const step = Math.max(1, Math.floor(Math.sqrt((pw * ph) / 4000)));
    const values = [];
    for (let j = 0; j < ph; j += step) {
        for (let i = 0; i < pw; i += step) {
            const o = j * stride + i * n;
            values.push(0.2126 * linear(px[o]) +
                        0.7152 * linear(px[o + 1]) +
                        0.0722 * linear(px[o + 2]));
        }
    }
    return {x, y, w, h, step: step * w / pw, cols: Math.ceil(pw / step), values};
}

function setLight(actor, light) {
    if (light)
        actor.add_style_class_name(LIGHT);
    else
        actor.remove_style_class_name(LIGHT);
}

// Run fn once, before the next frame is painted (allocations are then current).
function beforeNextFrame(fn) {
    global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
        fn();
        return GLib.SOURCE_REMOVE;
    });
}

export default class MacAdaptiveContrast extends Extension {
    enable() {
        this._alive = true;
        this._gone = new WeakMap();   // popup -> destroyed? (they can go while we measure)
        this._injections = new InjectionManager();
        this._signals = [];
        this._busyBar = false;
        this._behind = new Map();    // popup on screen -> {rect, grid}: what is behind it
        this._held = new Map();      // popup hidden until its colour is known -> timeout

        // ---- top bar ----
        const resample = () => this._sampleBar();
        this._connect(Main.overview, 'shown', resample);
        this._connect(Main.overview, 'hidden', resample);
        this._connect(Main.layoutManager, 'monitors-changed', resample);
        this._connect(Main.sessionMode, 'updated', resample);
        this._bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._connect(this._bg, 'changed', () => GLib.timeout_add(0, 600, () => {
            resample();
            return GLib.SOURCE_REMOVE;
        }));
        this._tick = 0;
        this._barTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, BAR_INTERVAL_S, () => {
            resample();
            if (this._tick++ % DESKTOP_EVERY === 0)
                this._sampleDesktop();
            return GLib.SOURCE_CONTINUE;
        });
        resample();

        // ---- desktop icon labels ----
        const schema = Gio.SettingsSchemaSource.get_default().lookup(DING, true);
        this._ding = schema ? new Gio.Settings({schema_id: DING}) : null;
        if (this._ding)
            this._connect(this._bg, 'changed', () => GLib.timeout_add(0, 1200, () => {
                this._sampleDesktop();
                return GLib.SOURCE_REMOVE;
            }));

        // ---- menus, Control Center, calendar (every PopupMenu) ----
        const self = this;
        this._injections.overrideMethod(PopupMenu.PopupMenu.prototype, 'open', original =>
            function (...args) {
                // reopened while closing: it is still visible, so it keeps its colour
                const wasOpen = this.isOpen || (this.box?.mapped ?? false);
                original.apply(this, args);
                if (!wasOpen && this.isOpen && this.box)
                    self._samplePopup(this.box, this.box);
            });

        // ---- volume / brightness OSD ----
        this._injections.overrideMethod(OsdWindow.OsdWindow.prototype, 'show', original =>
            function (...args) {
                const wasVisible = this.visible;
                original.apply(this, args);
                if (!wasVisible && this.visible && this._hbox)
                    self._samplePopup(this._hbox, this._hbox);
            });

        // ---- notification banners ----
        const tray = Main.messageTray;
        if (tray?._bannerBin) {
            this._connect(tray._bannerBin, 'child-added', (bin, banner) =>
                this._sampleBanner(tray, bin, banner));
        }
    }

    _connect(obj, signal, fn) {
        this._signals.push([obj, obj.connect(signal, fn)]);
    }

    async _sampleBar() {
        const panel = Main.panel;
        if (this._busyBar || !panel?.mapped || !Main.layoutManager.panelBox.visible)
            return;
        this._busyBar = true;
        try {
            const [x, y] = panel.get_transformed_position();
            const [w, h] = panel.get_transformed_size();
            const lum = await measure(x, y, w, h);
            if (!this._alive || lum === null)
                return;
            const light = panel.has_style_class_name(LIGHT);
            if (!light && lum > BAR_TO_LIGHT)
                setLight(panel, true);
            else if (light && lum < BAR_TO_DARK)
                setLight(panel, false);
        } catch (e) {
            console.debug(`macos-adaptive-contrast: bar sample failed: ${e}`);
        } finally {
            this._busyBar = false;
        }
    }

    // Where DING puts its icons: a column-major grid from the start corner of the
    // primary monitor's work area, one cell per item. Returns the label strip (the
    // cell below the icon) of each.
    _desktopLabelRects() {
        const ding = this._ding;
        const [cw, ch, icon] = DING_CELL[ding.get_string('icon-size')] ?? DING_CELL.standard;
        let count = (ding.get_boolean('show-home') ? 1 : 0) + (ding.get_boolean('show-trash') ? 1 : 0);
        try {
            const dir = Gio.File.new_for_path(
                GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ?? GLib.get_home_dir());
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null)) && count < 60) {
                if (!info.get_name().startsWith('.'))
                    count++;
            }
            en.close(null);
        } catch {}
        if (!count)
            return [];

        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const corner = ding.get_string('start-corner');
        const right = corner.endsWith('right'), bottom = corner.startsWith('bottom');
        const rows = Math.max(1, Math.floor(area.height / ch));
        const rects = [];
        for (let k = 0; k < count; k++) {
            const col = Math.floor(k / rows), row = k % rows;
            const x = right ? area.x + area.width - (col + 1) * cw : area.x + col * cw;
            const y = bottom ? area.y + area.height - (row + 1) * ch : area.y + row * ch;
            rects.push([x + 8, y + icon + 10, cw - 16, ch - icon - 12]);
        }
        return rects;
    }

    async _sampleDesktop() {
        if (!this._ding || this._busyDesktop || Main.overview.visible ||
            Main.sessionMode.isLocked || !Main.layoutManager.primaryMonitor)
            return;
        this._busyDesktop = true;
        try {
            const rects = this._desktopLabelRects();
            if (!rects.length)
                return;
            // Only the wallpaper counts: skip while a window covers any label
            const ws = global.workspace_manager.get_active_workspace();
            const covered = global.get_window_actors().some(a => {
                const w = a.meta_window;
                // DING's own full-screen windows are titled "@!x,y;..." and skip the taskbar
                if (!a.visible || w.minimized || w.skip_taskbar ||
                    w.get_window_type() === Meta.WindowType.DESKTOP ||
                    (w.get_title() ?? '').startsWith('@!') || !w.located_on_workspace(ws))
                    return false;
                const f = w.get_frame_rect();
                return rects.some(([x, y, rw, rh]) =>
                    f.x < x + rw && x < f.x + f.width && f.y < y + rh && y < f.y + f.height);
            });
            if (covered)
                return;
            let values = [];
            for (const r of rects)
                values = values.concat(await samples(...r));
            const lum = median(values);
            if (!this._alive || lum === null)
                return;
            const dark = this._ding.get_boolean('dark-text-in-labels');
            if (!dark && lum > BAR_TO_LIGHT)
                this._ding.set_boolean('dark-text-in-labels', true);
            else if (dark && lum < BAR_TO_DARK)
                this._ding.set_boolean('dark-text-in-labels', false);
        } catch (e) {
            console.debug(`macos-adaptive-contrast: desktop sample failed: ${e}`);
        } finally {
            this._busyDesktop = false;
        }
    }

    _samplePopup(target, area) {
        this._decide(target, () => {
            let [x, y] = area.get_transformed_position();
            const [w, h] = area.get_transformed_size();
            // where it will rest, not where its slide-in starts
            for (let a = area; a; a = a.get_parent()) {
                x -= a.translation_x;
                y -= a.translation_y;
            }
            return [x, y, w, h];
        });
    }

    // Banners slide down from above the screen; measure where they will come to rest
    // (the banner bin's final y is 0 inside the message tray).
    _sampleBanner(tray, bin, banner) {
        this._decide(banner, () => {
            const [tx, ty] = tray.get_transformed_position();
            return [tx + bin.x, ty, bin.width, banner.height];
        });
    }

    // Choose the colour of `target` while it is hidden, then show it. Once per opening.
    _decide(target, rectFn) {
        if (!this._gone.has(target)) {
            this._gone.set(target, false);
            target.connect('destroy', () => {
                this._gone.set(target, true);
                this._behind.delete(target);
                this._reveal(target);
            });
        }
        this._hold(target);
        this._measureBehind(target, rectFn);
    }

    _measureBehind(target, rectFn, tries = 0) {
        beforeNextFrame(async () => {
            try {
                if (!this._alive || this._gone.get(target) || !target.get_stage())
                    return;
                const [x, y, w, h] = rectFn();
                if (![x, y, w, h].every(Number.isFinite) || w < 4 || h < 4) {
                    if (tries < 6)   // not allocated yet: try on the next frame
                        this._measureBehind(target, rectFn, tries + 1);
                    else
                        this._reveal(target);
                    return;
                }
                for (const other of [...this._behind.keys()]) {
                    if (!other.mapped)
                        this._behind.delete(other);
                }
                this._behind.delete(target);
                const others = [...this._behind.values()];
                const entry = {rect: [x, y, w, h], grid: null};
                this._behind.set(target, entry);

                const grid = await sampleGrid(x, y, w, h)
                    .catch(() => sampleGrid(x, y, w, h, false));
                if (!this._alive || this._gone.get(target))
                    return;
                if (grid) {
                    this._lookThrough(grid, others);
                    entry.grid = grid;
                    const values = grid.values.filter(v => v !== null);
                    // Too late (HOLD_MS is over): it shows already, so leave it alone.
                    if (values.length && this._held.has(target))
                        setLight(target, blackOverWhite(values, GLASS) > PREFER_WHITE);
                }
                this._reveal(target);
            } catch (e) {
                console.debug(`macos-adaptive-contrast: measuring failed: ${e}`);
                if (this._alive && !this._gone.get(target))
                    this._reveal(target);
            }
        });
    }

    // Replace what other popups cover by what they have behind them (null: unknown).
    _lookThrough(grid, others) {
        others.reverse();   // newest first: its backdrop was already looked through
        const {x, y, step, cols, values} = grid;
        for (let i = 0; i < values.length; i++) {
            const px = x + (i % cols) * step, py = y + Math.floor(i / cols) * step;
            const over = others.filter(({rect: [ox, oy, ow, oh]}) =>
                px > ox - SHADOW && px < ox + ow + SHADOW && py > oy - SHADOW && py < oy + oh + SHADOW);
            if (!over.length)
                continue;
            values[i] = null;
            for (const {grid: g} of over) {
                if (!g || px < g.x || py < g.y || px >= g.x + g.w || py >= g.y + g.h)
                    continue;
                const known = g.values[Math.floor((py - g.y) / g.step) * g.cols +
                    Math.floor((px - g.x) / g.step)];
                if (known !== null && known !== undefined) {
                    values[i] = known;
                    break;
                }
            }
        }
    }

    _hold(target) {
        const old = this._held.get(target);
        if (old)
            GLib.source_remove(old);
        target.remove_transition('opacity');
        target.opacity = 0;
        this._held.set(target, GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
            this._held.set(target, 0);
            this._reveal(target);
            return GLib.SOURCE_REMOVE;
        }));
    }

    _reveal(target) {
        const id = this._held.get(target);
        if (id === undefined)
            return;
        this._held.delete(target);
        if (id)
            GLib.source_remove(id);
        if (!this._gone.get(target))
            target.ease({opacity: 255, duration: REVEAL_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    disable() {
        this._alive = false;
        this._injections?.clear();
        this._injections = null;
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        if (this._barTimer)
            GLib.source_remove(this._barTimer);
        this._barTimer = 0;
        this._bg = null;
        this._ding = null;   // dark-text-in-labels keeps its last value
        for (const target of [...this._held.keys()])
            this._reveal(target);
        this._behind.clear();
        Main.panel?.remove_style_class_name(LIGHT);
    }
}
