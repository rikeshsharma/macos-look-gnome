// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style menu bar for GNOME Shell 50.
//  left : distro logo (system menu, like the Apple menu) + bold name of the focused app (app menu)
//  right: status icons, then the date and time at the far right
// Everything is undone in disable().
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

const LOGO = 'distributor-logo-symbolic';

// The distro logo from the icon theme; themes such as WhiteSur don't have one and
// don't inherit the distro's theme, so then take the file from any installed theme
// (the distro's own first). St recolours it like any symbolic icon.
function logoIcon() {
    if (new St.IconTheme().has_icon(LOGO))
        return new Gio.ThemedIcon({name: LOGO});
    const preferred = ['Yaru', 'Adwaita', 'hicolor'];
    for (const dir of [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()]) {
        const icons = Gio.File.new_for_path(GLib.build_filenamev([dir, 'icons']));
        let themes = [];
        try {
            const e = icons.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            for (let info; (info = e.next_file(null));)
                themes.push(info.get_name());
        } catch {
            continue;
        }
        const rank = t => (i => (i < 0 ? preferred.length : i))(preferred.findIndex(p => t.startsWith(p)));
        themes = themes.sort((a, b) => rank(a) - rank(b));
        for (const theme of themes) {
            for (const sub of ['scalable/places', 'scalable/apps', 'symbolic/places', 'scalable/status']) {
                const file = icons.resolve_relative_path(`${theme}/${sub}/${LOGO}.svg`);
                if (file.query_exists(null))
                    return new Gio.FileIcon({file});
            }
        }
    }
    return new Gio.ThemedIcon({name: 'start-here-symbolic'});
}

// Open the first of these .desktop ids that is installed, else run the fallback command.
function launch(ids, fallback) {
    const appSys = Shell.AppSystem.get_default();
    for (const id of ids) {
        const app = appSys.lookup_app(id);
        if (app) {
            app.activate();
            return;
        }
    }
    if (fallback) {
        try {
            GLib.spawn_command_line_async(fallback);
        } catch (e) {
            logError(e, 'macos-menubar');
        }
    }
}

// The logo's menu, laid out like the macOS Apple menu.
const LogoMenuButton = GObject.registerClass(
class LogoMenuButton extends PanelMenu.Button {
    _init(widgets) {
        super._init(0.0, 'macOS System Menu');
        this._widgets = widgets;   // returns the widgets extension while it is on
        this.add_style_class_name('macos-logo-button');
        this._logo = new St.Icon({
            gicon: logoIcon(),
            style_class: 'macos-logo',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._logo);

        const sys = SystemActions.getDefault();
        const run = fn => () => {
            try {
                fn();
            } catch (e) {
                logError(e, 'macos-menubar');
            }
        };
        const sep = () => this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this.menu.addAction('About This Computer',
            run(() => launch(['gnome-about-panel.desktop'], 'gnome-control-center system about')));
        sep();
        this.menu.addAction('System Settings…',
            run(() => launch(['org.gnome.Settings.desktop'], 'gnome-control-center')));
        this._store = this.menu.addAction('App Store…',
            run(() => launch(['snap-store_snap-store.desktop', 'org.gnome.Software.desktop'], null)));
        // the way back to the widgets when none are left on the desktop
        this._editWidgets = this.menu.addAction('Edit Widgets…',
            run(() => this._widgets()?.openPreferences()));
        sep();
        this._forceQuit = this.menu.addAction('Force Quit', run(() => {
            // like macOS Force Quit: kill the app without asking it to save
            for (const w of this._app?.get_windows() ?? [])
                w.kill();
        }));
        this._forceSep = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(this._forceSep);
        this._sleep = this.menu.addAction('Sleep', run(() => sys.activateSuspend()));
        // Restart and Shut Down ask first, in GNOME's own end-session dialog
        this._restart = this.menu.addAction('Restart…', run(() => sys.activateRestart()));
        this._powerOff = this.menu.addAction('Shut Down…', run(() => sys.activatePowerOff()));
        sep();
        this._lock = this.menu.addAction('Lock Screen', run(() => sys.activateLockScreen()));
        this._logout = this.menu.addAction('Log Out', run(() => sys.activateLogout()));

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._sync(sys);
        });
        this._sync(sys);
    }

    setIcon(icon) {
        this._logo.gicon = icon;
    }

    _sync(sys) {
        const appSys = Shell.AppSystem.get_default();
        this._store.visible = ['snap-store_snap-store.desktop', 'org.gnome.Software.desktop']
            .some(id => appSys.lookup_app(id));
        this._editWidgets.visible = !!this._widgets();
        this._app = Main.overview.visible ? null : Shell.WindowTracker.get_default().focus_app;
        this._forceQuit.visible = this._forceSep.visible = !!this._app;
        if (this._app)
            this._forceQuit.label.text = `Force Quit ${this._app.get_name()}`;
        this._sleep.visible = sys.canSuspend;
        this._restart.visible = sys.canRestart;
        this._powerOff.visible = sys.canPowerOff;
        this._lock.visible = sys.canLockScreen;
        this._logout.visible = sys.canLogout;
        const name = GLib.get_real_name();
        this._logout.label.text = `Log Out ${name && name !== 'Unknown' ? name : GLib.get_user_name()}…`;
    }
});

const AppMenuButton = GObject.registerClass(
class AppMenuButton extends PanelMenu.Button {
    _init() {
        super._init(0.0, 'macOS App Menu');
        this.add_style_class_name('macos-app-menu');
        this._label = new St.Label({
            style_class: 'macos-app-name',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._label);

        this._newWindow = this.menu.addAction('New Window', () => {
            this._app?.open_new_window(-1);
        });
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._quit = this.menu.addAction('Quit', () => {
            this._app?.request_quit();
        });

        this._tracker = Shell.WindowTracker.get_default();
        this._focusId = this._tracker.connect('notify::focus-app', () => this._sync());
        this._showingId = Main.overview.connect('showing', () => this._sync());
        this._hidingId = Main.overview.connect('hidden', () => this._sync());
        // also when the panel destroys it from C, where destroy() below isn't called
        this.connect('destroy', () => this._disconnect());
        this._sync();
    }

    _disconnect() {
        if (!this._focusId)
            return;
        this._tracker.disconnect(this._focusId);
        Main.overview.disconnect(this._showingId);
        Main.overview.disconnect(this._hidingId);
        this._focusId = this._showingId = this._hidingId = 0;
    }

    _sync() {
        const app = Main.overview.visible ? null : this._tracker.focus_app;
        this._app = app;
        if (!app) {
            this.hide();
            return;
        }
        const name = app.get_name();
        this._label.text = name;
        this._quit.label.text = `Quit ${name}`;
        this._newWindow.visible = app.can_open_new_window();
        this.show();
    }

    destroy() {
        this._disconnect();
        super.destroy();
    }
});

export default class MacMenuBar extends Extension {
    enable() {
        const panel = Main.panel;

        // 1. Logo with a system menu (like the Apple menu) in place of the Activities
        //    button; Activities stays on the Super key and the hot corner
        this._activities = panel.statusArea.activities;
        this._activities.container.hide();
        this._logoMenu = new LogoMenuButton(() => {
            const uuid = this.uuid.replace('macos-menubar', 'macos-widgets');
            const ext = Main.extensionManager.lookup(uuid);
            return ext?.state === ExtensionState.ACTIVE ? ext.stateObj : null;
        });
        panel.addToStatusArea('macos-logo-menu', this._logoMenu, 0, 'left');
        this._themeId = St.TextureCache.get_default().connect('icon-theme-changed', () => {
            if (this._logoMenu)
                this._logoMenu.setIcon(logoIcon());
        });

        // 2. Bold app name right after the logo
        this._appMenu = new AppMenuButton();
        panel.addToStatusArea('macos-app-menu', this._appMenu, 1, 'left');

        // 3. Clock to the far right, showing the weekday like macOS
        const dateMenu = panel.statusArea.dateMenu;
        this._clockBox = dateMenu.container;
        this._clockParent = this._clockBox.get_parent();
        this._clockIndex = this._clockParent.get_children().indexOf(this._clockBox);
        this._clockParent.remove_child(this._clockBox);
        panel._rightBox.add_child(this._clockBox);
        dateMenu.menu._arrowAlignment = 1.0;
        // Weekday in the clock ("Sat Dec 12 11:30") is the normal GNOME setting
        // Settings > Date & Time > Week Day; this extension never writes it.

        panel.add_style_class_name('macos-menubar');
    }

    disable() {
        const panel = Main.panel;
        panel.remove_style_class_name('macos-menubar');

        const dateMenu = panel.statusArea.dateMenu;
        if (this._clockBox) {
            this._clockBox.get_parent()?.remove_child(this._clockBox);
            this._clockParent.insert_child_at_index(this._clockBox, Math.max(0, this._clockIndex));
            dateMenu.menu._arrowAlignment = 0.5;
        }
        this._clockBox = this._clockParent = null;

        this._appMenu?.destroy();
        this._appMenu = null;

        if (this._themeId) {
            St.TextureCache.get_default().disconnect(this._themeId);
            this._themeId = 0;
        }
        this._logoMenu?.destroy();
        this._logoMenu = null;
        this._activities?.container.show();
        this._activities = null;
    }
}
