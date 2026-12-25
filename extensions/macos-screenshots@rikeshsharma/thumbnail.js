// SPDX-License-Identifier: GPL-2.0-or-later
// The floating thumbnail after a screenshot, bottom right:
//   click        mark it up            drag onto a window   paste it there
//   hover        show the buttons      flick right          put it away
// It goes away by itself after a few seconds, unless the pointer is on it.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Motion from './motion.js';

const MAX_W = 208, MAX_H = 150, MIN = 96;
const MARGIN = 20;
const STAY_MS = 6000;
const DRAG_START = 8;      // px before a press becomes a drag
const FLICK = 70;          // px to the right that puts it away
const PASTE_DELAY_MS = 200;
const IN = {response: 0.42, damping: 0.8};
const OUT = {response: 0.26, damping: 1};
const TERMINALS = /term|console|ptyxis|kitty|alacritty|wezterm|konsole|ghostty|tilix/i;

export class Thumbnail {
    constructor(content, file, {markup, keyboard, windowAt}) {
        this._file = file;
        this._markup = markup;
        this._keyboard = keyboard;
        this._windowAt = windowAt;
        this._timer = 0;
        this._drag = null;

        const [, w, h] = content.get_preferred_size();
        const s = Math.min(MAX_W / w, MAX_H / h, 1);
        const iw = Math.max(MIN, Math.round(w * s)), ih = Math.max(MIN, Math.round(h * s));
        const fit = Math.min(iw / w, ih / h);

        this.actor = new St.Widget({
            name: 'macosShotThumbnail',
            style_class: 'macos-shot',
            reactive: true, track_hover: true, can_focus: true,
            accessible_name: 'Screenshot',
            layout_manager: new Clutter.BinLayout(),
        });
        const frame = new St.Widget({width: iw, height: ih, layout_manager: new Clutter.BinLayout()});
        frame.add_child(new Clutter.Actor({
            content, width: Math.round(w * fit), height: Math.round(h * fit),
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, x_expand: true, y_expand: true,
        }));
        this.actor.add_child(frame);

        this._bar = new St.BoxLayout({
            style_class: 'macos-shot-bar', opacity: 0,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END, x_expand: true, y_expand: true,
        });
        const button = (icon, name, fn) => {
            const b = new St.Button({
                style_class: 'macos-shot-button', accessible_name: name, can_focus: true,
                child: new St.Icon({icon_name: icon}),
            });
            b.connect('clicked', fn);
            this._bar.add_child(b);
        };
        if (file) {
            button('document-edit-symbolic', 'Mark up', () => this._edit());
            button('folder-symbolic', 'Show in Files', () => this._showInFiles());
            button('user-trash-symbolic', 'Delete', () => this._delete());
        }
        button('window-close-symbolic', 'Close', () => this.dismiss());
        this.actor.add_child(this._bar);

        Main.layoutManager.addTopChrome(this.actor);
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const [, width] = this.actor.get_preferred_width(-1);
        const [, height] = this.actor.get_preferred_height(-1);
        this.actor.set_position(area.x + area.width - width - MARGIN, area.y + area.height - height - MARGIN);
        this.actor.set_pivot_point(0.5, 0.5);
        this._away = width + MARGIN * 2;

        this.actor.connect('notify::hover', () => this._onHover());
        this.actor.connect('button-press-event', (_a, e) => this._press(e));
        this.actor.connect('motion-event', (_a, e) => this._motion(e));
        this.actor.connect('button-release-event', (_a, e) => this._release(e));
        this.actor.connect('destroy', () => {
            this._gone = true;
            this._stopTimer();
            this._drag?.grab.dismiss();
            this._drag = null;
        });

        this.actor.opacity = 0;
        if (!Motion.reducedMotion() && Motion.animationsEnabled())
            this.actor.translation_x = this._away;
        Motion.spring(this.actor, {translation_x: 0, opacity: 255}, IN);
        this._startTimer();
    }

    destroy() {
        if (!this._gone)
            this.actor.destroy();
    }

    dismiss() {
        if (this._gone || this._leaving)
            return;
        this._leaving = true;
        this._stopTimer();
        this.actor.reactive = false;
        Motion.spring(this.actor, {translation_x: Motion.reducedMotion() ? 0 : this._away, opacity: 0},
            {...OUT, onDone: () => this.destroy()});
    }

    _startTimer() {
        this._stopTimer();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STAY_MS, () => {
            this._timer = 0;
            this.dismiss();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _onHover() {
        if (this._drag || this._leaving)
            return;
        const {hover} = this.actor;
        this._bar.ease({opacity: hover ? 255 : 0, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        if (hover)
            this._stopTimer();
        else
            this._startTimer();
    }

    // ---- click and drag ----

    _press(event) {
        // presses on the buttons come through here too
        if (event.get_button() !== Clutter.BUTTON_PRIMARY || this._leaving ||
            this._bar.contains(global.stage.get_event_actor(event)))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        this._stopTimer();
        this._drag = {x, y, dx: 0, dy: 0, moved: false, grab: global.stage.grab(this.actor)};
        return Clutter.EVENT_STOP;
    }

    _motion(event) {
        const d = this._drag;
        if (!d)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        d.dx = x - d.x;
        d.dy = y - d.y;
        if (!d.moved && Math.hypot(d.dx, d.dy) > DRAG_START) {
            d.moved = true;
            Motion.stop(this.actor);
            this.actor.opacity = 255;
            this._bar.opacity = 0;
        }
        if (d.moved)
            this.actor.set_translation(d.dx, d.dy, 0);
        return Clutter.EVENT_STOP;
    }

    _release(event) {
        const d = this._drag;
        if (!d)
            return Clutter.EVENT_PROPAGATE;
        this._drag = null;
        d.grab.dismiss();
        const [x, y] = event.get_coords();
        if (!d.moved) {
            this._edit();
            return Clutter.EVENT_STOP;
        }
        if (d.dx > FLICK && Math.abs(d.dy) < d.dx / 2) {
            this.dismiss();
            return Clutter.EVENT_STOP;
        }
        const win = this._windowAt(x, y);
        if (win && this._file && Math.hypot(d.dx, d.dy) > FLICK) {
            this._dropOn(win);
        } else {
            Motion.spring(this.actor, {translation_x: 0, translation_y: 0}, IN);
            this._startTimer();
        }
        return Clutter.EVENT_STOP;
    }

    // The shell can't start a real drag into an app, so the drop is a paste there:
    // the picture, or its path in a terminal.
    _dropOn(win) {
        const clipboard = St.Clipboard.get_default();
        const terminal = [win.get_wm_class(), win.get_gtk_application_id?.()].some(id => id && TERMINALS.test(id));
        if (terminal) {
            clipboard.set_text(St.ClipboardType.CLIPBOARD, GLib.shell_quote(this._file.get_path()));
        } else {
            try {
                const [, bytes] = this._file.load_contents(null);
                clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(bytes));
            } catch (e) {
                logError(e, 'macos-screenshots');
                this.dismiss();
                return;
            }
        }
        win.activate(global.get_current_time());
        const keyboard = this._keyboard;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_DELAY_MS, () => {
            if (global.display.focus_window === win) {
                const keys = [Clutter.KEY_Control_L, ...terminal ? [Clutter.KEY_Shift_L] : [], Clutter.KEY_v];
                const now = () => GLib.get_monotonic_time();
                keys.forEach(k => keyboard.notify_keyval(now(), k, Clutter.KeyState.PRESSED));
                keys.reverse().forEach(k => keyboard.notify_keyval(now(), k, Clutter.KeyState.RELEASED));
            }
            return GLib.SOURCE_REMOVE;
        });
        this._leaving = true;
        this.actor.reactive = false;
        Motion.spring(this.actor, {scale: 0.3, opacity: 0}, {...OUT, onDone: () => this.destroy()});
    }

    // ---- buttons ----

    _edit() {
        if (this._file) {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            const context = global.create_app_launch_context(0, -1);
            const token = context.get_startup_notify_id(null, [this._file]);
            if (token)
                launcher.setenv('XDG_ACTIVATION_TOKEN', token, true);
            launcher.spawnv(['gjs', '-m', this._markup, this._file.get_path()]);
        }
        this.dismiss();
    }

    _showInFiles() {
        Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [[this._file.get_uri()], '']),
            null, Gio.DBusCallFlags.NONE, -1, null, null);
        this.dismiss();
    }

    _delete() {
        this._file.trash_async(GLib.PRIORITY_DEFAULT, null, (file, result) => {
            try {
                file.trash_finish(result);
            } catch (e) {
                Main.notifyError('Screenshot not deleted', e.message);
            }
        });
        this.dismiss();
    }
}
