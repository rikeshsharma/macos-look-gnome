// SPDX-License-Identifier: GPL-2.0-or-later
// Clipboard history: watches the clipboard, keeps text, links and images, and
// stores them only on this computer, in ~/.local/share/macos-clipboard (folder 0700,
// files 0600).
//
// Not recorded:
//  - copies a password manager marks as secret (KeePassXC and others add the
//    x-kde-passwordManagerHint type), or that come while a password manager is the
//    focused app;
//  - whitespace-only text, text over MAX_TEXT characters, images over MAX_IMAGE bytes.
//
// The same content copied again moves to the top instead of being added twice.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

const MAX_TEXT = 200000;
const MAX_IMAGE = 15 * 1024 * 1024;
const SAVE_DELAY_MS = 800;

const SECRET_TYPES = ['x-kde-passwordManagerHint', 'application/x-kde-passwordManagerHint'];
const PASSWORD_APPS = /keepass|bitwarden|1password|org\.gnome\.World\.Secrets|gnome-secrets|seahorse|org\.gnome\.seahorse|enpass|proton.*pass|lastpass|dashlane|nordpass|keeper/i;
const TEXT_TYPES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING', 'TEXT'];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/bmp', 'image/gif', 'image/webp'];
const LINK = /^(https?:\/\/|ftp:\/\/|mailto:|www\.)\S+$/i;

function dataDir() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), 'macos-clipboard']);
}

export class ClipboardHistory {
    constructor(maxItems, onChanged) {
        this._max = maxItems;
        this._onChanged = onChanged;
        this._dir = dataDir();
        this._imgDir = GLib.build_filenamev([this._dir, 'images']);
        GLib.mkdir_with_parents(this._imgDir, 0o700);
        GLib.chmod(this._dir, 0o700);
        this._file = GLib.build_filenamev([this._dir, 'history.json']);
        this.items = this._load();

        this._clipboard = St.Clipboard.get_default();
        this._selection = global.display.get_selection();
        this._ownerId = this._selection.connect('owner-changed', (_sel, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._read();
        });
    }

    _load() {
        try {
            const [ok, bytes] = GLib.file_get_contents(this._file);
            if (ok) {
                const items = JSON.parse(new TextDecoder().decode(bytes));
                if (Array.isArray(items))
                    return items.filter(i => i && i.id && (i.kind !== 'image' || GLib.file_test(i.file ?? '', GLib.FileTest.EXISTS)));
            }
        } catch (e) {
            // first run or unreadable: start empty
        }
        return [];
    }

    _queueSave() {
        if (this._saveId)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this.save();
            return GLib.SOURCE_REMOVE;
        });
    }

    save() {
        try {
            const tmp = `${this._file}.tmp`;
            GLib.file_set_contents(tmp, JSON.stringify(this.items));
            GLib.chmod(tmp, 0o600);
            GLib.rename(tmp, this._file);
        } catch (e) {
            console.warn(`macos-clipboard: could not save history: ${e.message}`);
        }
    }

    // ---------- watching ----------

    _secret(mimetypes) {
        if (mimetypes.some(m => SECRET_TYPES.includes(m)))
            return true;
        const win = global.display.focus_window;
        const ids = [win?.get_wm_class(), win?.get_gtk_application_id?.(), win?.get_sandboxed_app_id?.(),
            win ? Shell.WindowTracker.get_default().get_window_app(win)?.get_id() : null];
        return ids.some(id => id && PASSWORD_APPS.test(id));
    }

    _read() {
        const mimetypes = this._clipboard.get_mimetypes(St.ClipboardType.CLIPBOARD) ?? [];
        if (!mimetypes.length || this._secret(mimetypes))
            return;
        const hasText = TEXT_TYPES.some(t => mimetypes.includes(t));
        const image = IMAGE_TYPES.find(t => mimetypes.includes(t));
        const source = this._sourceApp();

        if (hasText) {
            this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_c, text) => {
                if (text && text.trim() && text.length <= MAX_TEXT)
                    this._addText(text, source);
            });
        } else if (image) {
            this._clipboard.get_content(St.ClipboardType.CLIPBOARD, image, (_c, bytes) => {
                if (bytes && bytes.get_size() > 0 && bytes.get_size() <= MAX_IMAGE)
                    this._addImage(bytes, image, source);
            });
        }
    }

    _sourceApp() {
        const win = global.display.focus_window;
        const app = win ? Shell.WindowTracker.get_default().get_window_app(win) : null;
        return app && !app.get_id()?.startsWith('window:') ? app.get_id() : null;
    }

    _addText(text, app) {
        const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, text, -1);
        const kind = LINK.test(text.trim()) ? 'link' : 'text';
        this._push({kind, text, hash, app});
    }

    _addImage(bytes, mimetype, app) {
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        if (this._bump(hash))
            return;
        // store as PNG whatever came in, so it can be put back as image/png
        let png = bytes, width = 0, height = 0;
        try {
            const loader = new GdkPixbuf.PixbufLoader();
            loader.write_bytes(bytes);
            loader.close();
            const pix = loader.get_pixbuf();
            width = pix.get_width();
            height = pix.get_height();
            if (mimetype !== 'image/png') {
                const [ok, buf] = pix.save_to_bufferv('png', [], []);
                if (ok)
                    png = new GLib.Bytes(buf);
            }
        } catch (e) {
            console.warn(`macos-clipboard: unreadable image: ${e.message}`);
            return;
        }
        const file = GLib.build_filenamev([this._imgDir, `${hash.slice(0, 32)}.png`]);
        try {
            GLib.file_set_contents(file, png.toArray());
            GLib.chmod(file, 0o600);
        } catch (e) {
            console.warn(`macos-clipboard: could not store image: ${e.message}`);
            return;
        }
        this._push({kind: 'image', file, width, height, hash, app});
    }

    // Already there: move it to the top (keeping pin). Returns true if found.
    _bump(hash) {
        const i = this.items.findIndex(it => it.hash === hash);
        if (i < 0)
            return false;
        const [item] = this.items.splice(i, 1);
        item.time = Date.now();
        this.items.unshift(item);
        this._changed();
        return true;
    }

    _push(item) {
        if (this._bump(item.hash))
            return;
        this.items.unshift({id: GLib.uuid_string_random(), time: Date.now(), pinned: false, ...item});
        this._trim();
        this._changed();
    }

    _trim() {
        let unpinned = 0;
        this.items = this.items.filter(it => {
            if (it.pinned)
                return true;
            unpinned++;
            if (unpinned <= this._max)
                return true;
            this._deleteFile(it);
            return false;
        });
    }

    _deleteFile(item) {
        if (item.kind === 'image' && item.file && !this.items.some(o => o !== item && o.file === item.file)) {
            try {
                Gio.File.new_for_path(item.file).delete(null);
            } catch (e) {
                // already gone
            }
        }
    }

    _changed() {
        this._queueSave();
        this._onChanged?.();
    }

    // ---------- actions ----------

    setMax(max) {
        this._max = max;
        this._trim();
        this._changed();
    }

    togglePin(id) {
        const item = this.items.find(it => it.id === id);
        if (!item)
            return;
        item.pinned = !item.pinned;
        this._trim();
        this._changed();
    }

    remove(id) {
        const i = this.items.findIndex(it => it.id === id);
        if (i < 0)
            return;
        const [item] = this.items.splice(i, 1);
        this._deleteFile(item);
        this._changed();
    }

    // everything except pinned items
    clear() {
        for (const it of this.items.filter(i => !i.pinned))
            this._deleteFile(it);
        this.items = this.items.filter(i => i.pinned);
        this._changed();
    }

    // Put an item back on the clipboard (it then moves to the top, via owner-changed).
    copy(item) {
        if (item.kind === 'image') {
            try {
                const [, data] = GLib.file_get_contents(item.file);
                this._clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(data));
            } catch (e) {
                console.warn(`macos-clipboard: image missing: ${e.message}`);
                return false;
            }
        } else {
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, item.text);
        }
        return true;
    }

    destroy() {
        this._selection.disconnect(this._ownerId);
        if (this._saveId) {
            GLib.source_remove(this._saveId);
            this._saveId = 0;
        }
        this.save();
    }
}
