// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style Dock Previews for GNOME Shell 50 and Dash to Dock.
//
// Rest the pointer on an app in the dock and its windows appear above it, live. Click
// one to go to it, middle-click or press its x to close it. Moving along the dock
// switches from app to app; the panel stays while the pointer is on it or on its way
// there. Nothing runs unless the pointer is on the dock.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {popIn, popOut, spring, stop} from './motion.js';

const DOCK_NAME = 'dashtodockContainer';
const TICK_MS = 40;
const FIRST_MS = 450;  // rest on an icon this long to open
const SWITCH_MS = 110; // …and this long to go to the next app while open
const LEAVE_MS = 260;  // time to come back before it closes
const HEIGHT = 132;    // of a window's picture
const MAX_WIDTH = 224;
const MIN_WIDTH = 96;
const TILE_EXTRA = 20; // a tile's padding and the gap to the next
const GAP = 12;
const BUTTONS = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK |
    Clutter.ModifierType.BUTTON3_MASK;

const ms = () => GLib.get_monotonic_time() / 1000;

class Previews {
    constructor(dock) {
        this.dock = dock;
        this._windows = [];
        this._box = dock._box;
        this._hoverId = this._box.connect('notify::hover', () => this._box.hover && this._watch());
        this._destroyId = dock.connect('destroy', () => {
            this._destroyId = 0;
            this._hoverId = 0;
            this.destroy();
        });
    }

    // While the pointer is on the dock or the panel: where is it, and since when?
    _watch() {
        if (this._tickId)
            return;
        this._seen = null;
        this._pressId = global.stage.connect('captured-event', (_s, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS && !this._over(...event.get_coords())) {
                this._quiet = this._iconAt();   // a click opens the app: don't cover it with its preview
                this._close();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
            if (this._tick())
                return GLib.SOURCE_CONTINUE;
            this._tickId = 0;
            this._unwatch();
            return GLib.SOURCE_REMOVE;
        });
    }

    _unwatch() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        if (this._pressId)
            global.stage.disconnect(this._pressId);
        this._pressId = 0;
        this._quiet = null;
    }

    _icons() {
        return this.dock.dash?.getAppIcons() ?? [];
    }

    _iconAt() {
        return this._icons().find(i => i.hover) ?? null;
    }

    _windowsOf(icon) {
        return (icon.getInterestingWindows?.() ?? []).filter(w => w.get_compositor_private());
    }

    _blocked(buttons) {
        return Boolean(buttons & BUTTONS) || Main.modalCount > 0 || Main.overview.visible ||
            this._icons().some(i => i._menu?.isOpen);
    }

    _tick() {
        const now = ms();
        const [x, y, mods] = global.get_pointer();
        const over = this._over(x, y);
        if (this._blocked(over ? 0 : mods)) {
            this._seen = null;
            this._close();
            return this._box.hover;
        }

        const icon = over ? null : this._iconAt();
        if (icon !== this._quiet)
            this._quiet = null;
        if (icon !== this._seen) {
            this._seen = icon;
            this._since = now;
        }
        // after closing a window the panel may shrink away from a resting pointer
        if (this._rest && Math.hypot(x - this._rest[0], y - this._rest[1]) > 3) {
            this._rest = null;
            this._inside = now + LEAVE_MS;
        }
        if (over || icon && icon === this._icon || this._rest)
            this._inside = Math.max(this._inside ?? 0, now);

        if (icon && icon !== this._icon && icon !== this._quiet && this._settled() &&
            now - this._since >= (this._icon ? SWITCH_MS : FIRST_MS)) {
            const windows = this._windowsOf(icon);
            if (windows.length)
                this._show(icon, windows);
            else
                this._close();
        } else if (this._icon && now - this._inside > LEAVE_MS && !(icon && icon !== this._icon)) {
            this._close();
        }
        const label = this._icon?.get_parent()?.label;
        if (label?.visible) { // the panel stands where the app's name would
            label.remove_all_transitions();
            label.hide();
        }
        return Boolean(this._icon) || this._box.hover;
    }

    // On the panel, or in the gap between it and the dock?
    _over(x, y) {
        if (!this._icon || !this._panel)
            return false;
        const [px, py, w, h] = this._rect;
        const [dx, dy, dw, dh] = this._shelf();
        const side = this.dock._position ?? St.Side.BOTTOM;
        let [x1, y1, x2, y2] = [px, py, px + w, py + h];
        if (side === St.Side.LEFT)
            x1 = Math.min(x1, dx + dw);
        else if (side === St.Side.RIGHT)
            x2 = Math.max(x2, dx);
        else if (side === St.Side.TOP)
            y1 = Math.min(y1, dy + dh);
        else
            y2 = Math.max(y2, dy);
        if (x < x1 || x > x2 || y < y1 || y > y2)
            return false;
        // raised icons reach into the gap: there, the icon counts
        return x >= px && x <= px + w && y >= py && y <= py + h || !this._iconAt();
    }

    // slid all the way in, so it can be measured
    _settled() {
        return (this.dock._slider?.slideX ?? 1) > 0.999;
    }

    _shelf() {
        const bg = this.dock.dash._background;
        const [x, y] = bg.get_parent().get_transformed_position();
        return [x + bg.x, y + bg.y, bg.width, bg.height];
    }

    _show(icon, windows) {
        const fresh = !this._icon;
        const oldCenter = fresh ? 0 : this._rect[0] + this._rect[2] / 2;
        const oldMiddle = fresh ? 0 : this._rect[1] + this._rect[3] / 2;
        this._icon = icon;
        this._rest = null;
        this._inside = ms();
        if (!this._panel)
            this._make();
        if (fresh && !this._panel.visible) {
            this._panel.opacity = 0;
            this._panel.show();   // a hidden widget would report its old size
        }
        this._fill(windows);
        this._place();
        if (fresh) {
            this._hold();
            this._panel.reactive = true;
            stop(this._panel);
            this._panel.translation_x = this._panel.translation_y = 0;
            popIn(this._panel, 0.92);
        } else {
            // slide over from the last app
            const [x, y, w, h] = this._rect;
            this._panel.translation_x += oldCenter - (x + w / 2);
            this._panel.translation_y += oldMiddle - (y + h / 2);
            spring(this._panel, {translation_x: 0, translation_y: 0, scale: 1, opacity: 255},
                {response: 0.26, damping: 0.9});
        }
    }

    _make() {
        this._panel = new St.Widget({
            name: 'macosDockPreviews',
            style_class: 'bms-popup-blur-target',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            visible: false,
        });
        this._row = new St.BoxLayout({style_class: 'macos-preview-row'});
        this._panel.add_child(this._row);
        Main.layoutManager.addTopChrome(this._panel);
    }

    _fill(windows) {
        this._forget();
        this._row.destroy_all_children();

        const area = Main.layoutManager.monitors[this.dock.monitorIndex] ?? Main.layoutManager.primaryMonitor;
        const vertical = this.dock._position === St.Side.LEFT || this.dock._position === St.Side.RIGHT;
        const room = area.width * (vertical ? 0.7 : 0.92) - 2 * GAP;
        const fits = Math.max(1, Math.floor(room / (MIN_WIDTH + TILE_EXTRA)));
        const shown = windows.length > fits ? windows.slice(0, fits - 1) : windows;
        const widest = Math.min(MAX_WIDTH, Math.floor(room / shown.length) - TILE_EXTRA);
        const scales = shown.map(w => {
            const {width, height} = w.get_frame_rect();
            return Math.min(HEIGHT / height, widest / width, 1);
        });
        const tallest = Math.round(Math.max(...shown.map((w, i) => w.get_frame_rect().height * scales[i])));
        shown.forEach((w, i) => this._row.add_child(this._tile(w, widest, scales[i], tallest)));
        if (shown.length < windows.length) {
            this._row.add_child(new St.Label({
                text: `+${windows.length - shown.length}`,
                style_class: 'macos-preview-more',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this._windows = windows.map(w => ({
            window: w,
            id: w.connect('unmanaged', () => this._gone(w)),
        }));
    }

    _tile(window, widest, scale, height) {
        const frame = window.get_frame_rect();
        const buffer = window.get_buffer_rect();
        const [w, h] = [Math.round(frame.width * scale), Math.round(frame.height * scale)];
        const width = Math.max(w, Math.min(MIN_WIDTH, widest));

        const tile = new St.BoxLayout({
            style_class: `macos-preview-tile${window.minimized ? ' minimized' : ''}`,
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            track_hover: true,
        });
        const title = new St.Label({
            text: window.get_title() ?? '',
            style_class: 'macos-preview-title',
            x_align: Clutter.ActorAlign.CENTER,
            style: `max-width: ${width}px;`,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        window.connectObject('notify::title', () => (title.text = window.get_title() ?? ''), title);
        tile.add_child(title);

        // the clone holds the window's shadow too: show only the window itself
        const stage = new St.Widget({width, height, layout_manager: new Clutter.FixedLayout()});
        const picture = new Clutter.Actor({
            x: Math.round((width - w) / 2), y: Math.round((height - h) / 2),
            width: w, height: h, clip_to_allocation: true,
        });
        picture.add_child(new Clutter.Clone({
            source: window.get_compositor_private(),
            x: (buffer.x - frame.x) * scale, y: (buffer.y - frame.y) * scale,
            width: buffer.width * scale, height: buffer.height * scale,
        }));
        if (window.minimized)
            picture.opacity = 150;
        stage.add_child(picture);

        const close = new St.Button({
            style_class: 'macos-preview-close',
            child: new St.Icon({icon_name: 'window-close-symbolic'}),
            accessible_name: 'Close Window',
            x: picture.x + 5, y: picture.y + 5,
            opacity: 0,
            visible: window.can_close(),
        });
        close.connect('clicked', () => window.delete(global.get_current_time()));
        stage.add_child(close);
        tile.add_child(stage);

        tile.connect('notify::hover', () =>
            spring(close, {opacity: tile.hover ? 255 : 0}, {response: 0.18, damping: 1}));
        // the x's own presses come through here too
        const onClose = event => close.contains(global.stage.get_event_actor(event));
        tile.connect('button-press-event', (_t, event) => {
            if (onClose(event))
                return Clutter.EVENT_PROPAGATE;
            tile.add_style_pseudo_class('active');
            return Clutter.EVENT_STOP;
        });
        tile.connect('button-release-event', (_t, event) => {
            if (onClose(event))
                return Clutter.EVENT_PROPAGATE;
            tile.remove_style_pseudo_class('active');
            if (event.get_button() === Clutter.BUTTON_MIDDLE) {
                window.delete(global.get_current_time());
            } else if (event.get_button() === Clutter.BUTTON_PRIMARY && tile.hover) {
                this._close();
                Main.activateWindow(window);
            }
            return Clutter.EVENT_STOP;
        });
        return tile;
    }

    // A window closed: show what is left, or go away with the last one
    _gone(window) {
        const left = this._windows.map(w => w.window).filter(w => w !== window && w.get_compositor_private());
        this._forget(window);
        if (!this._icon)
            return;
        if (!left.length) {
            this._close();
            return;
        }
        this._fill(left);
        this._place();
        this._rest = global.get_pointer().slice(0, 2);
    }

    _forget() {
        for (const {window, id} of this._windows)
            window.disconnect(id);
        this._windows = [];
    }

    _place() {
        const side = this.dock._position ?? St.Side.BOTTOM;
        const vertical = side === St.Side.LEFT || side === St.Side.RIGHT;
        const area = Main.layoutManager.monitors[this.dock.monitorIndex] ?? Main.layoutManager.primaryMonitor;
        this._panel.queue_relayout();
        const [, , w, h] = this._panel.get_preferred_size();
        const [sx, sy, sw, sh] = this._shelf();
        const item = this._icon.get_parent();
        const [ix, iy] = item.get_transformed_position();
        // the icons' resting places, without the magnification; above the raised icon
        const cx = ix - item.translation_x + item.width / 2;
        const cy = iy - item.translation_y + item.height / 2;
        const raise = Math.round((this.dock.dash.iconSize || 48) * 0.45) + 6;
        let x = cx - w / 2;
        let y = cy - h / 2;
        if (side === St.Side.LEFT)
            x = sx + sw + raise + GAP / 2;
        else if (side === St.Side.RIGHT)
            x = sx - w - raise - GAP / 2;
        else if (side === St.Side.TOP)
            y = sy + sh + raise + GAP / 2;
        else
            y = sy - h - raise - GAP / 2;
        x = Math.round(Math.max(area.x + GAP, Math.min(x, area.x + area.width - w - GAP)));
        y = Math.round(Math.max(area.y + GAP, Math.min(y, area.y + area.height - h - GAP)));
        this._rect = [x, y, w, h];
        this._panel.set_position(x, y);
        // grow out of the icon
        this._panel.set_pivot_point(
            vertical ? (side === St.Side.LEFT ? 0 : 1) : (cx - x) / w,
            vertical ? (cy - y) / h : (side === St.Side.TOP ? 0 : 1));
    }

    // Dash to Dock keeps the dock in place while a menu is open: this is one
    _hold() {
        if (!this._held && this.dock._onMenuOpened) {
            this._held = true;
            this.dock._onMenuOpened();
        }
    }

    _release() {
        if (!this._held)
            return;
        this._held = false;
        // a real menu that opened meanwhile now does the holding
        if (!this._icons().some(i => i._menu?.isOpen))
            this.dock._onMenuClosed();
    }

    _close() {
        if (!this._icon)
            return;
        this._icon = null;
        this._rest = null;
        this._forget();
        this._release();
        const panel = this._panel;
        panel.reactive = false;
        popOut(panel, 0.95, {onDone: () => {
            if (this._icon)
                return;
            panel.hide();
            panel.translation_x = panel.translation_y = 0;
            this._row.destroy_all_children(); // no clones kept alive
        }});
    }

    destroy() {
        this._unwatch();
        this._forget();
        if (this._destroyId) {
            this._release();
            this.dock.disconnect(this._destroyId);
        }
        if (this._hoverId)
            this._box.disconnect(this._hoverId);
        this._destroyId = this._hoverId = 0;
        this._icon = null;
        if (this._panel) {
            stop(this._panel);
            Main.layoutManager.removeChrome(this._panel);
            this._panel.destroy();
            this._panel = null;
        }
        this.onGone?.();
    }
}

export default class MacosDockPreviewsExtension extends Extension {
    enable() {
        this._previews = new Map();
        const ui = Main.layoutManager.uiGroup;
        this._addedId = ui.connect('child-added', (_u, actor) => this._track(actor));
        ui.get_children().forEach(actor => this._track(actor));
    }

    _track(actor) {
        if (actor.get_name() !== DOCK_NAME || !actor._box || this._previews.has(actor))
            return;
        const previews = new Previews(actor);
        previews.onGone = () => this._previews?.delete(actor);
        this._previews.set(actor, previews);
    }

    disable() {
        Main.layoutManager.uiGroup.disconnect(this._addedId);
        [...this._previews.values()].forEach(p => p.destroy());
        this._previews = null;
    }
}
