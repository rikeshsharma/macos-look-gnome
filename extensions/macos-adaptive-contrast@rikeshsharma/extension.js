// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style adaptive contrast for GNOME Shell 50.
//
// macOS picks black or white text for the menu bar, menus and other glass surfaces
// from what is really behind them. This does the same: it measures the final
// background of each surface and adds .macos-on-light (see stylesheet.css) when black
// text reads better than white, using the WCAG crossover (relative luminance 0.18).
//
//  top bar : sampled where it is, every few seconds and on overview, wallpaper and
//            monitor changes (it has no material, so what's under it is the wallpaper
//            or the overview). Text pixels are a small minority, so the median of the
//            strip is the background. Hysteresis keeps it from flickering.
//  desktop : desktop-icon labels (DING) sit straight on the wallpaper. DING only has a
//            global switch, dark-text-in-labels, so the wallpaper under the label
//            strips of its icon grid is measured (only while no window covers them)
//            and the switch is flipped, with hysteresis, when that area is light.
//  popups  : menus, Control Center, calendar, OSD and notification banners are
//            measured in the first frame of their fade-in, while they are still
//            invisible, so the class is right before anything shows. The backdrop's
//            luminance times the surface's glass factor predicts the background the
//            text will actually sit on. A check once it is shown measures the real
//            background, corrects the class only past a hysteresis band, and
//            relearns the factor so the next open predicts right.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as OsdWindow from 'resource:///org/gnome/shell/ui/osdWindow.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');

const LIGHT = 'macos-on-light';
const CROSSOVER = 0.18;          // black text wins above this luminance (WCAG)
const BAR_TO_LIGHT = 0.21;       // hysteresis for the continuously sampled bar
const BAR_TO_DARK = 0.15;
const BAR_INTERVAL_S = 3;
const CHECK_DELAY_MS = 450;
const DESKTOP_EVERY = 4;         // desktop labels: every 4th bar tick (12 s)
const DING = 'org.gnome.shell.extensions.ding';
// DING's grid cell and icon sizes per icon-size (ding@rastersoft.com/app/enums.js)
const DING_CELL = {tiny: [70, 80, 36], small: [90, 90, 48], standard: [120, 106, 64], large: [130, 138, 96]};    // after the fade-in (popups 150 ms, banners 200 ms)

// Glass factor of a surface: final background luminance / backdrop luminance
// (both linear). Blur my Shell's liquid glass (brightness 0.72 plus refraction
// shadows), the CSS smoke and the tiles darken far more than brightness x smoke
// suggests: under the Control Center a sky of luminance 0.40 ends up at ~0.09.
// The old model (sRGB x 0.72 x 0.92) predicted ~0.18 there, right on the
// crossover, so Quick Settings opened with black text and flipped to white 450 ms
// later. This is the measured default; each check refines it per surface.
const DEFAULT_GLASS = 0.22;
const MIN_BACKDROP = 0.02;       // too dark to learn a factor from

function linear(c) {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

// Median relative luminance of a stage area.
async function measure(x, y, w, h) {
    return median(await samples(x, y, w, h));
}

function median(values) {
    if (!values?.length)
        return null;
    values.sort((x, y) => x - y);
    return values[values.length >> 1];
}

async function samples(x, y, w, h) {
    const stage = global.stage;
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(Math.ceil(w), stage.width - x);
    h = Math.min(Math.ceil(h), stage.height - y);
    if (w < 4 || h < 4)
        return [];

    const stream = Gio.MemoryOutputStream.new_resizable();
    await new Shell.Screenshot().screenshot_area(x, y, w, h, stream);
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
    return values;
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
        this._injections = new InjectionManager();
        this._signals = [];
        this._busyBar = false;
        this._glass = new Map();     // surface key -> learned glass factor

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
                const wasOpen = this.isOpen;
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
                    self._samplePopup(this._hbox, this._hbox, 'osd');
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

    // `target` gets the class. First a prediction, made in the first frames of the
    // fade-in while the surface is still (nearly) invisible: the backdrop luminance
    // times the surface's glass factor. Then, once it is fully shown, a check of the
    // real final background (text is a small minority, so the median is the
    // background), which corrects the class only past the hysteresis band and
    // teaches the factor for next time.
    _samplePopup(target, area, kind = 'popup') {
        this._predict(target, kind, () => {
            const [x, y] = area.get_transformed_position();
            const [w, h] = area.get_transformed_size();
            return [x, y, w, h];
        });
    }

    // Banners slide down from above the screen; measure where they will come to rest
    // (the banner bin's final y is 0 inside the message tray).
    _sampleBanner(tray, bin, banner) {
        this._predict(banner, 'banner', () => {
            const [tx, ty] = tray.get_transformed_position();
            return [tx + bin.x, ty, bin.width, banner.height];
        }, () => {
            const [x, y] = banner.get_transformed_position();
            const [w, h] = banner.get_transformed_size();
            return [x, y, w, h];
        });
    }

    // One factor per kind of surface: the Control Center, the calendar and app menus
    // carry different CSS, so they are told apart by their style classes.
    _glassKey(target, kind) {
        const classes = (target.style_class ?? '').split(/\s+/)
            .filter(c => c && c !== LIGHT).sort().join('.');
        return `${kind}:${classes}`;
    }

    _predict(target, kind, rectFn, finalRectFn = rectFn, tries = 0) {
        beforeNextFrame(async () => {
            const key = this._glassKey(target, kind);
            let backdrop = null;
            try {
                if (!this._alive || !target.get_stage())
                    return;
                const r = rectFn();
                if (r.some(v => !Number.isFinite(v)) || r[2] < 4 || r[3] < 4) {
                    if (tries < 6)   // not allocated yet: try on the next frame
                        this._predict(target, kind, rectFn, finalRectFn, tries + 1);
                    return;
                }
                backdrop = await measure(...r);
                if (this._alive && backdrop !== null)
                    setLight(target, backdrop * (this._glass.get(key) ?? DEFAULT_GLASS) > CROSSOVER);
            } catch (e) {
                console.debug(`macos-adaptive-contrast: prediction failed: ${e}`);
            }
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, CHECK_DELAY_MS, () => {
                this._check(target, finalRectFn, key, backdrop);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async _check(target, rectFn, key, backdrop) {
        try {
            if (!this._alive || !target.get_stage() || !target.mapped)
                return;
            const r = rectFn();
            if (r.some(v => !Number.isFinite(v)))
                return;
            const lum = await measure(...r);
            if (!this._alive || lum === null)
                return;
            if (backdrop !== null && backdrop > MIN_BACKDROP) {
                const learned = Math.min(1, Math.max(0.05, lum / backdrop));
                const old = this._glass.get(key) ?? DEFAULT_GLASS;
                this._glass.set(key, (old + learned) / 2);
            }
            // Same hysteresis as the bar: a background near the crossover keeps the
            // predicted class instead of flipping it in front of the user.
            const light = target.has_style_class_name(LIGHT);
            if (!light && lum > BAR_TO_LIGHT)
                setLight(target, true);
            else if (light && lum < BAR_TO_DARK)
                setLight(target, false);
        } catch (e) {
            console.debug(`macos-adaptive-contrast: check failed: ${e}`);
        }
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
        this._glass = null;
        Main.panel?.remove_style_class_name(LIGHT);
    }
}
