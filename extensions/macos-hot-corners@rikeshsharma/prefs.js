// SPDX-License-Identifier: GPL-2.0-or-later
// "Hot Corners": a screen with a menu at each corner, like in System Settings on a Mac.
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const ACTIONS = [
    ['none', '–'],
    ['mission-control', 'Mission Control'],
    ['launchpad', 'Launchpad'],
    ['notification-center', 'Notification Center'],
    ['control-center', 'Control Center'],
    ['desktop', 'Desktop'],
    ['spotlight', 'Spotlight'],
    ['lock-screen', 'Lock Screen'],
];
const CORNERS = [['top-left', 0, 0], ['top-right', 2, 0], ['bottom-left', 0, 2], ['bottom-right', 2, 2]];

export default class MacosHotCornersPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const grid = new Gtk.Grid({column_spacing: 16, row_spacing: 12, halign: Gtk.Align.CENTER, margin_top: 12});
        const screen = new Gtk.Frame({width_request: 200, height_request: 124});
        screen.set_child(new Gtk.Image({icon_name: 'video-display-symbolic', pixel_size: 48, css_classes: ['dim-label']}));
        grid.attach(screen, 1, 1, 1, 1);
        for (const [corner, col, row] of CORNERS) {
            const drop = Gtk.DropDown.new_from_strings(ACTIONS.map(([, label]) => label));
            drop.width_request = 170;
            drop.update_property([Gtk.AccessibleProperty.LABEL], [corner.replace('-', ' ')]);
            const sync = () => {
                drop.selected = Math.max(0, ACTIONS.findIndex(([id]) => id === settings.get_string(corner)));
            };
            sync();
            settings.connect(`changed::${corner}`, sync);
            drop.connect('notify::selected', () => settings.set_string(corner, ACTIONS[drop.selected][0]));
            grid.attach(drop, col, row, 1, 1);
        }
        const group = new Adw.PreferencesGroup({
            title: 'Hot Corners',
            description: 'Move the pointer into a corner of the screen to run its action.',
        });
        group.add(grid);
        const page = new Adw.PreferencesPage();
        page.add(group);
        window.add(page);
        window.title = 'Hot Corners';
        window.set_default_size(660, 380);
    }
}
