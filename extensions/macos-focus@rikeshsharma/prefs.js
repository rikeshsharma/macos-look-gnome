// SPDX-License-Identifier: GPL-2.0-or-later
// "Focus": a tab for each mode, like in System Settings on a Mac.
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {MODES, clockTime} from './modes.js';

const LOOKS = [['keep', 'Don’t Change'], ['light', 'Light'], ['dark', 'Dark']];
const STEP = 30;
const TIMES = Array.from({length: 24 * 60 / STEP}, (_, i) => i * STEP);

export default class MacosFocusPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._settings = this.getSettings();
        window._settings = this._settings;
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(this.dir.get_child('icons').get_path());
        for (const mode of MODES)
            window.add(this._page(mode));
        window.title = 'Focus';
        window.set_default_size(620, 720);
        const active = this._settings.get_string('active');
        if (active)
            window.set_visible_page_name(active);
    }

    _page({id, name, icon}) {
        const page = new Adw.PreferencesPage({name: id, title: name, icon_name: icon});

        const desktop = new Adw.PreferencesGroup({
            title: `While ${name} Is On`,
            description: 'Everything goes back to how it was when it ends.',
        });
        desktop.add(this._combo('Appearance', `${id}-appearance`, LOOKS.map(l => l[1]),
            s => LOOKS.findIndex(l => l[0] === s.get_string(`${id}-appearance`)),
            (s, i) => s.set_string(`${id}-appearance`, LOOKS[i][0])));
        desktop.add(this._switch('Night Light', 'Warmer colours', `${id}-night-light`));
        desktop.add(this._switch('Hide Widgets', 'On the desktop', `${id}-hide-widgets`));
        page.add(desktop);

        const hours = new Adw.PreferencesGroup({title: 'Schedule'});
        const schedule = new Adw.ExpanderRow({title: 'Turn On by Itself', show_enable_switch: true});
        this._settings.bind(`${id}-schedule`, schedule, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT);
        schedule.expanded = this._settings.get_boolean(`${id}-schedule`);
        for (const [title, key] of [['From', `${id}-from`], ['To', `${id}-to`]]) {
            schedule.add_row(this._combo(title, key, TIMES.map(clockTime),
                s => Math.round(s.get_int(key) / STEP) % TIMES.length, (s, i) => s.set_int(key, TIMES[i])));
        }
        schedule.add_row(this._switch('Weekdays Only', 'Monday to Friday', `${id}-weekdays`));
        hours.add(schedule);
        page.add(hours);

        page.add(this._apps(id));
        return page;
    }

    _switch(title, subtitle, key) {
        const row = new Adw.SwitchRow({title, subtitle});
        this._settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _combo(title, key, labels, read, write) {
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels)});
        const sync = () => {
            const i = Math.max(0, read(this._settings));
            if (row.selected !== i)
                row.selected = i;
        };
        sync();
        this._settings.connect(`changed::${key}`, sync);
        row.connect('notify::selected', () => {
            if (row.selected !== read(this._settings))
                write(this._settings, row.selected);
        });
        return row;
    }

    // the apps GNOME has seen send notifications
    _apps(id) {
        const key = `${id}-allow`;
        const group = new Adw.PreferencesGroup({
            title: 'Allowed Apps',
            description: 'Their notifications still pop up. Everything else waits in Notification Center.',
        });
        const master = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const apps = [];
        for (const child of master.get_strv('application-children')) {
            const app = new Gio.Settings({
                schema_id: 'org.gnome.desktop.notifications.application',
                path: `/org/gnome/desktop/notifications/application/${child}/`,
            });
            const info = GioUnix.DesktopAppInfo.new(app.get_string('application-id')) ?? null;
            if (info)
                apps.push({child, name: info.get_name(), icon: info.get_icon()});
        }
        apps.sort((a, b) => a.name.localeCompare(b.name));
        for (const {child, name, icon} of apps) {
            const row = new Adw.SwitchRow({title: name, use_markup: false, active: this._settings.get_strv(key).includes(child)});
            if (icon)
                row.add_prefix(new Gtk.Image({gicon: icon, pixel_size: 28}));
            row.connect('notify::active', () => {
                const others = this._settings.get_strv(key).filter(c => c !== child);
                this._settings.set_strv(key, row.active ? [...others, child] : others);
            });
            group.add(row);
        }
        if (!apps.length)
            group.add(new Adw.ActionRow({title: 'No app has sent a notification yet'}));
        return group;
    }
}
