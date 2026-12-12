// SPDX-License-Identifier: GPL-2.0-or-later
// Mac-style trash sounds for GNOME Shell 50.
//
// Files on GNOME 50 plays no sound for the Trash. This watches the Trash and
// plays the sound theme's "trash-empty" when it is emptied, and
// "macos-trash-move" (a short paper rustle, from the macOS Look sound theme)
// when something is moved into it, from any app. Follows Settings → Sound →
// event sounds; with another sound theme, only the emptying has a sound.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const COUNT = 'trash::item-count';
const SETTLE_MS = 250; // a burst of changes (deleting many files) sounds once

export default class MacosSoundsExtension extends Extension {
    enable() {
        this._sound = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._trash = Gio.File.new_for_uri('trash:///');
        this._cancel = new Gio.Cancellable();
        this._added = this._removed = false;
        try {
            this._monitor = this._trash.monitor_directory(Gio.FileMonitorFlags.NONE, this._cancel);
            this._monitor.connect('changed', (_m, _file, _other, type) => this._changed(type));
        } catch (e) {
            console.warn(`macos-sounds: cannot watch the Trash: ${e.message}`);
        }
    }

    disable() {
        this._cancel.cancel();
        this._monitor?.cancel();
        this._monitor = null;
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
        this._sound = this._trash = this._cancel = null;
    }

    _changed(type) {
        const E = Gio.FileMonitorEvent;
        if (type === E.CREATED || type === E.MOVED_IN)
            this._added = true;
        else if (type === E.DELETED || type === E.MOVED_OUT)
            this._removed = true;
        else
            return;
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._timeout = 0;
            this._read();
            return GLib.SOURCE_REMOVE;
        });
    }

    // once the changes have settled: something went in, or everything went out
    async _read() {
        const cancel = this._cancel;
        const added = this._added, removed = this._removed;
        this._added = this._removed = false;
        if (added) {
            this._play('macos-trash-move', 'Moved to Trash');
            return;
        }
        if (!removed)
            return;
        let count;
        try {
            const info = await this._trash.query_info_async(COUNT,
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancel);
            count = info.get_attribute_uint32(COUNT);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`macos-sounds: cannot read the Trash: ${e.message}`);
            return;
        }
        if (!cancel.is_cancelled() && count === 0)
            this._play('trash-empty', 'Trash emptied');
    }

    _play(id, description) {
        if (!this._sound.get_boolean('event-sounds'))
            return;
        global.display.get_sound_player().play_from_theme(id, description, null);
    }
}
