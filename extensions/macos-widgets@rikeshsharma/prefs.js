// SPDX-License-Identifier: GPL-2.0-or-later
// "Edit Widgets": a switch for each widget. It only writes removed.json; the
// extension watches that file and updates the desktop.
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const WIDGETS = [
    ['calendar', 'Calendar', 'Today and this month'],
    ['weather', 'Weather', 'Forecast for where you are'],
    ['screentime', 'Screen Time', 'Keeps recording while off'],
    ['batteries', 'Batteries', 'This computer and connected devices'],
    ['resources', 'Resources', 'CPU, memory and network'],
];

const DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'macos-widgets']);
const FILE = GLib.build_filenamev([DIR, 'removed.json']);

function loadRemoved() {
    try {
        const ids = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(FILE)[1]));
        return Array.isArray(ids) ? ids : [];
    } catch (e) {
        return [];
    }
}

export default class MacosWidgetsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const group = new Adw.PreferencesGroup({title: 'Desktop widgets'});
        const removed = loadRemoved();
        for (const [id, title, subtitle] of WIDGETS) {
            const row = new Adw.SwitchRow({title, subtitle, active: !removed.includes(id)});
            row.connect('notify::active', () => {
                const ids = loadRemoved().filter(v => v !== id);
                if (!row.active)
                    ids.push(id);
                GLib.mkdir_with_parents(DIR, 0o700);
                GLib.file_set_contents(FILE, JSON.stringify(ids));
            });
            group.add(row);
        }
        const page = new Adw.PreferencesPage();
        page.add(group);
        window.add(page);
        window.set_default_size(460, 520);
    }
}
