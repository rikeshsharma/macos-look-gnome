// SPDX-License-Identifier: GPL-2.0-or-later
// macOS (Cmd-style) shortcuts and app switcher for GNOME Shell 50.
//
// Super sits where Cmd is on a Mac keyboard, so:
//   Super+Q          quit the app            Super+W        close the window
//   Super+H          hide the app            Super+Alt+H    hide the other apps
//   Super+Ctrl+F     full screen             Super+Ctrl+Q   lock the screen
//   Super+Tab        app switcher (GNOME's, restyled like macOS): big icons, the
//                    selected app's name under it, no window previews popping up
//                    on their own (↓ still shows them); while it is open
//                    Q quits, H hides and W closes a window of the selected app.
//   Super+`          next window of the same app (GNOME's switch-group)
//
// Super+Q is Dash to Dock's "show dock numbers" shortcut and Super+H is GNOME's
// Minimize. While this extension is on it takes those two and gives them back
// when it is turned off (the list is kept in the 'taken' setting, so locking the
// screen doesn't flip it).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {AppSwitcherPopup} from 'resource:///org/gnome/shell/ui/altTab.js';

// shortcuts other parts of the desktop use by default, taken while enabled
const TAKE = [
    {schema: 'org.gnome.desktop.wm.keybindings', key: 'minimize', ours: 'hide-app'},
    {schema: 'org.gnome.shell.extensions.dash-to-dock', key: 'shortcut', ours: 'quit-app'},
];

const ICON_SIZES = [112, 96, 80, 64, 48, 32]; // app switcher, largest that fits
const ITEM_EXTRA = 28; // item padding + list spacing around each icon

function windowsOf(app, workspace = null) {
    return app.get_windows().filter(w =>
        !w.skip_taskbar && (!workspace || w.located_on_workspace(workspace)));
}

// the app of the focused window, ignoring the desktop-icons window
function focusedApp() {
    const win = global.display.focus_window;
    if (!win || win.get_window_type() === Meta.WindowType.DESKTOP)
        return null;
    return Shell.WindowTracker.get_default().get_window_app(win);
}

function hideApp(app) {
    for (const w of windowsOf(app)) {
        if (w.can_minimize())
            w.minimize();
    }
}

export default class MacosShortcutsExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._take();

        const add = (name, fn) => Main.wm.addKeybinding(name, this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL, fn);
        add('quit-app', () => focusedApp()?.request_quit());
        add('close-window', () => {
            const win = global.display.focus_window;
            if (win?.can_close() && win.get_window_type() !== Meta.WindowType.DESKTOP)
                win.delete(global.get_current_time());
        });
        add('hide-app', () => {
            const app = focusedApp();
            if (app)
                hideApp(app);
        });
        add('hide-others', () => {
            const app = focusedApp();
            const ws = global.workspace_manager.get_active_workspace();
            for (const other of Shell.AppSystem.get_default().get_running()) {
                if (other !== app && windowsOf(other, ws).length)
                    hideApp(other);
            }
        });
        add('fullscreen-window', () => {
            const win = global.display.focus_window;
            if (!win || win.get_window_type() === Meta.WindowType.DESKTOP)
                return;
            if (win.is_fullscreen())
                win.unmake_fullscreen();
            else
                win.make_fullscreen();
        });
        add('lock-screen', () => Main.screenShield?.lock(true));
        this._names = ['quit-app', 'close-window', 'hide-app', 'hide-others', 'fullscreen-window', 'lock-screen'];

        this._patchSwitcher();
    }

    disable() {
        for (const name of this._names ?? [])
            Main.wm.removeKeybinding(name);
        this._names = null;
        this._unpatchSwitcher();
        this._giveBack();
        this._settings = null;
    }

    // ---- taking shortcuts from GNOME and Dash to Dock, and giving them back ----

    _schema(id) {
        const source = Gio.SettingsSchemaSource.get_default();
        return source.lookup(id, true) ? new Gio.Settings({schema_id: id}) : null;
    }

    _take() {
        const taken = JSON.parse(this._settings.get_string('taken') || '{}');
        for (const {schema, key, ours} of TAKE) {
            const settings = this._schema(schema);
            if (!settings?.settings_schema.has_key(key))
                continue;
            const mine = this._settings.get_strv(ours).map(a => a.toLowerCase());
            const current = settings.get_strv(key);
            const clash = current.filter(a => mine.includes(a.toLowerCase()));
            if (!clash.length)
                continue;
            const id = `${schema} ${key}`;
            taken[id] = [...new Set([...(taken[id] ?? []), ...clash])];
            settings.set_strv(key, current.filter(a => !clash.includes(a)));
        }
        this._settings.set_string('taken', JSON.stringify(taken));
    }

    _giveBack() {
        const taken = JSON.parse(this._settings.get_string('taken') || '{}');
        for (const [id, accels] of Object.entries(taken)) {
            const [schema, key] = id.split(' ');
            const settings = this._schema(schema);
            if (!settings?.settings_schema.has_key(key))
                continue;
            const current = settings.get_strv(key);
            settings.set_strv(key, [...accels.filter(a => !current.includes(a)), ...current]);
        }
        this._settings.set_string('taken', '{}');
    }

    // ---- the app switcher ----

    _patchSwitcher() {
        const proto = AppSwitcherPopup.prototype;
        this._orig = {
            init: proto._init,
            key: proto._keyPressHandler,
            thumbs: proto._timeoutPopupThumbnails,
        };
        const orig = this._orig;

        proto._init = function (...args) {
            orig.init.apply(this, args);
            this.add_style_class_name('macos-app-switcher');
            const list = this._switcherList;
            if (!list)
                return;
            // bigger icons than GNOME's 64 px when they fit across the screen
            const origSize = list._setIconSize;
            list._setIconSize = function () {
                origSize.call(this);
                const monitor = Main.layoutManager.primaryMonitor;
                const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
                const n = this.icons.length;
                const avail = monitor.width * 0.9;
                const size = ICON_SIZES.find(s => n * (s * scale + ITEM_EXTRA) <= avail) ?? this._iconSize;
                if (size <= this._iconSize)
                    return;
                this._iconSize = size;
                for (const icon of this.icons) {
                    icon.set_size(size);
                    // names stay within their icon, shown for the selected app only (CSS)
                    icon.label.width = size * scale;
                    icon.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                }
            };
        };

        // previews only on ↓ or a click, never popping up on their own
        proto._timeoutPopupThumbnails = function () {
            this._thumbnailTimeoutId = 0;
            return GLib.SOURCE_REMOVE;
        };

        // H hides the selected app; the switcher stays open like macOS
        proto._keyPressHandler = function (keysym, action) {
            if ((keysym === Clutter.KEY_h || keysym === Clutter.KEY_H) && !this._thumbnailsFocused) {
                const icon = this._switcherList?.icons[this._selectedIndex];
                if (icon) {
                    hideApp(icon.app);
                    icon.opacity = 128; // dimmed, like a hidden app on macOS
                    // move on, so letting go of Super doesn't bring it straight back
                    if (this._items.length > 1)
                        this._select(this._next());
                }
                return Clutter.EVENT_STOP;
            }
            return orig.key.call(this, keysym, action);
        };
    }

    _unpatchSwitcher() {
        if (!this._orig)
            return;
        const proto = AppSwitcherPopup.prototype;
        proto._init = this._orig.init;
        proto._keyPressHandler = this._orig.key;
        proto._timeoutPopupThumbnails = this._orig.thumbs;
        this._orig = null;
    }
}
