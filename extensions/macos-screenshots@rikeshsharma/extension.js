// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style screenshots for GNOME Shell 50.
//
//   Super+Shift+3   the whole screen
//   Super+Shift+4   drag an area; Space switches to picking a window; Esc cancels
//   Super+Shift+5   GNOME's screenshot and recording options
//
// Every screenshot, also those from the Print key, is saved and copied by GNOME as
// before, but shows a floating thumbnail (thumbnail.js) instead of a notification.
//
// Super+Shift+number opens a dock app's new window in Dash to Dock. The three numbers
// are taken while this is on and given back when it is turned off (kept in 'taken').
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Gettext from 'gettext';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';

import {Thumbnail} from './thumbnail.js';

const DOCK = 'org.gnome.shell.extensions.dash-to-dock';
const TAKE = [['app-shift-hotkey-3', 'shot-screen'], ['app-shift-hotkey-4', 'shot-area'], ['app-shift-hotkey-5', 'shot-options']];
const MIN_AREA = 5; // px; smaller is a stray click

// The window under a point, topmost first; not the desktop icons.
export function windowAt(x, y) {
    const ws = global.workspace_manager.get_active_workspace();
    return global.get_window_actors().map(a => a.meta_window).reverse().find(w => {
        const r = w.get_frame_rect();
        return !w.minimized && w.showing_on_its_workspace() && w.located_on_workspace(ws) &&
            w.get_window_type() !== Meta.WindowType.DESKTOP && !(w.get_title() ?? '').startsWith('@!') &&
            x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
    }) ?? null;
}

// Highlights the window under the pointer until one is clicked. Resolves to it or null.
function pickWindow() {
    return new Promise(resolve => {
        const layer = new St.Widget({name: 'macosWindowPicker', reactive: true, can_focus: true});
        layer.add_constraint(new Clutter.BindConstraint({source: global.stage, coordinate: Clutter.BindCoordinate.ALL}));
        const mark = new St.Widget({style_class: 'macos-window-mark', visible: false});
        layer.add_child(mark);
        Main.uiGroup.add_child(layer);
        layer.set_cursor_type(Clutter.CursorType.POINTER);
        const grab = Main.pushModal(layer);
        layer.grab_key_focus();

        let target = null;
        const aim = (x, y) => {
            target = windowAt(x, y);
            mark.visible = !!target;
            if (target) {
                const r = target.get_frame_rect();
                mark.set_position(r.x, r.y);
                mark.set_size(r.width, r.height);
            }
        };
        const finish = win => {
            Main.popModal(grab);
            layer.destroy();
            resolve(win);
        };
        layer.connect('motion-event', (_a, event) => {
            aim(...event.get_coords());
            return Clutter.EVENT_STOP;
        });
        layer.connect('button-release-event', (_a, event) => {
            aim(...event.get_coords());
            finish(event.get_button() === Clutter.BUTTON_PRIMARY ? target : null);
            return Clutter.EVENT_STOP;
        });
        layer.connect('key-press-event', (_a, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape)
                finish(null);
            return Clutter.EVENT_STOP;
        });
        const [x, y] = global.get_pointer();
        aim(x, y);
    });
}

export default class MacosScreenshotsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._take();
        this._busy = false;
        const run = fn => async () => {
            if (this._busy)
                return;
            this._busy = true;
            try {
                await fn();
            } catch (e) {
                logError(e, 'macos-screenshots');
            } finally {
                this._busy = false;
            }
        };
        const add = (name, fn) => Main.wm.addKeybinding(name, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP, fn);
        add('shot-screen', run(() => this._shootScreen()));
        add('shot-area', run(() => this._shootArea()));
        add('shot-options', () => Screenshot.showScreenshotUI());

        // created up front: the first keys sent by a brand-new virtual device get lost
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

        const self = this;
        this._injections = new InjectionManager();
        this._injections.overrideMethod(MessageTray.Source.prototype, 'addNotification', original =>
            function (notification) {
                // GNOME's "Screenshot captured": the only one of this source with a picture
                if (this.icon?.get_names?.()[0] === 'screenshooter-symbolic' && notification.isTransient &&
                    notification.gicon instanceof St.ImageContent && !Main.sessionMode.isLocked) {
                    self._showThumbnail(notification.gicon);
                    this.destroy();
                    return;
                }
                original.call(this, notification);
            });

        this._sessionId = Main.sessionMode.connect('updated', () => {
            if (Main.sessionMode.isLocked)
                this._thumbnail?.destroy();
        });
    }

    disable() {
        for (const [, name] of TAKE)
            Main.wm.removeKeybinding(name);
        Main.sessionMode.disconnect(this._sessionId);
        this._injections.clear();
        this._injections = null;
        this._thumbnail?.destroy();
        this._keyboard = null;
        this._giveBack();
        this._settings = null;
    }

    // ---- captures ----

    async _shootScreen(rect = null) {
        const [content, scale] = await new Shell.Screenshot().screenshot_stage_to_content();
        const area = rect && [rect.x, rect.y, rect.width, rect.height].map(v => Math.round(v * scale));
        await Screenshot.captureScreenshot(content.get_texture(), area, scale, null);
    }

    async _shootArea() {
        this._thumbnail?.destroy();
        const select = new Screenshot.SelectArea();
        let wantWindow = false;
        select.connect('captured-event', (_s, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS || event.get_key_symbol() !== Clutter.KEY_space)
                return Clutter.EVENT_PROPAGATE;
            wantWindow = true;
            select._grabHelper.ungrab();
            return Clutter.EVENT_STOP;
        });
        const rect = await select.selectAsync();   // it destroys itself
        if (wantWindow) {
            const win = await pickWindow();
            const actor = win?.get_compositor_private();
            if (actor)
                await Screenshot.captureScreenshot(actor.paint_to_content(null).get_texture(), null, 1, null);
        } else if (rect && rect.width >= MIN_AREA && rect.height >= MIN_AREA) {
            await this._shootScreen(rect);
        }
    }

    // GNOME has just written the file, and doesn't say which: the newest one there.
    _newestFile() {
        const dir = Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir(),
            Gettext.dgettext('gnome-shell', 'Screenshots')]));
        let newest = null, time = GLib.get_real_time() - 10e6;
        try {
            const files = dir.enumerate_children('standard::name,time::modified,time::modified-usec', 0, null);
            for (let info; (info = files.next_file(null));) {
                const t = info.get_attribute_uint64('time::modified') * 1e6 +
                    info.get_attribute_uint32('time::modified-usec');
                if (info.get_name().endsWith('.png') && t > time) {
                    time = t;
                    newest = dir.get_child(info.get_name());
                }
            }
        } catch (e) {
            console.debug(`macos-screenshots: ${e}`);
        }
        return newest;
    }

    _showThumbnail(content) {
        this._thumbnail?.destroy();
        const thumbnail = new Thumbnail(content, this._newestFile(), {
            markup: `${this.path}/markup.js`,
            keyboard: this._keyboard,
            windowAt,
        });
        this._thumbnail = thumbnail;
        thumbnail.actor.connect('destroy', () => {
            if (this._thumbnail === thumbnail)
                this._thumbnail = null;
        });
    }

    // ---- taking the shortcuts from Dash to Dock, and giving them back ----

    _dock() {
        const own = Gio.SettingsSchemaSource.get_default().lookup(DOCK, true);
        if (own)
            return new Gio.Settings({schema_id: DOCK});
        // installed for one user: its schema is in its own folder
        for (const ext of [Main.extensionManager.lookup('dash-to-dock@micxgx.gmail.com')]) {
            try {
                return ext?.stateObj?.getSettings?.() ?? this._dockFrom(ext);
            } catch (e) {
                console.debug(`macos-screenshots: ${e}`);
            }
        }
        return null;
    }

    _dockFrom(ext) {
        if (!ext)
            return null;
        const source = Gio.SettingsSchemaSource.new_from_directory(`${ext.path}/schemas`,
            Gio.SettingsSchemaSource.get_default(), false);
        const schema = source.lookup(DOCK, true);
        return schema ? new Gio.Settings({settings_schema: schema}) : null;
    }

    _take() {
        const dock = this._dock();
        if (!dock)
            return;
        const taken = JSON.parse(this._settings.get_string('taken') || '{}');
        for (const [key, ours] of TAKE) {
            if (!dock.settings_schema.has_key(key))
                continue;
            const norm = a => a.toLowerCase().match(/<[^>]+>|[^<>]+$/g).sort().join('');
            const mine = this._settings.get_strv(ours).map(norm);
            const current = dock.get_strv(key);
            const clash = current.filter(a => mine.includes(norm(a)));
            if (!clash.length)
                continue;
            const id = `${DOCK} ${key}`;
            taken[id] = [...new Set([...(taken[id] ?? []), ...clash])];
            dock.set_strv(key, current.filter(a => !clash.includes(a)));
        }
        this._settings.set_string('taken', JSON.stringify(taken));
    }

    _giveBack() {
        const taken = JSON.parse(this._settings.get_string('taken') || '{}');
        const dock = this._dock();
        if (!dock)
            return;
        for (const [id, accels] of Object.entries(taken)) {
            const key = id.split(' ')[1];
            const current = dock.get_strv(key);
            dock.set_strv(key, [...accels.filter(a => !current.includes(a)), ...current]);
        }
        this._settings.set_string('taken', '{}');
    }
}
