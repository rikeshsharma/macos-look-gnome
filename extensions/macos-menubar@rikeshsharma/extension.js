// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style menu bar for GNOME Shell 50.
//  left : distro logo (opens Activities) + bold name of the focused app (app menu)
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

        // 1. Logo in place of the workspace dots (button still opens Activities)
        this._activities = panel.statusArea.activities;
        this._activities.add_style_class_name('macos-logo-button');
        this._dots = this._activities.get_first_child();
        this._dots?.hide();
        this._logo = new St.Icon({
            gicon: logoIcon(),
            style_class: 'macos-logo',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._themeId = St.TextureCache.get_default().connect('icon-theme-changed', () => {
            if (this._logo)
                this._logo.gicon = logoIcon();
        });
        // PanelMenu.ButtonBox only lays out its first child, so the logo goes first
        this._activities.insert_child_at_index(this._logo, 0);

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
        this._logo?.destroy();
        this._logo = null;
        this._dots?.show();
        this._dots = null;
        this._activities?.remove_style_class_name('macos-logo-button');
        this._activities = null;
    }
}
