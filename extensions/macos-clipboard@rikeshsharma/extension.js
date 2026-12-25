// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style clipboard history for GNOME Shell 50.
//
// Super+V opens a Liquid Glass panel (Blur my Shell blurs it through its
// bms-popup-blur-target opt-in): a search field, the history (Pinned, then Recent)
// and a preview of the selected item. Enter or a click copies the item and pastes
// it into the window that was focused before; Shift+Enter only copies it.
//
// Super+V is GNOME's Notifications shortcut by default. While this extension is on
// it is taken out of org.gnome.shell.keybindings toggle-message-tray (Super+M still
// opens Notifications) and given back when the extension is turned off. The
// extension also runs on the lock screen so locking does not flip that setting.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {ClipboardHistory} from './history.js';
import {popIn, popOut} from './motion.js';

const KEYBINDINGS = 'org.gnome.shell.keybindings';
const TRAY_KEY = 'toggle-message-tray';
const WIDTH = 760;
const HEIGHT = 470;
const PASTE_DELAY_MS = 120;
const PREVIEW_CHARS = 4000;
const TERMINALS = /terminal|ptyxis|kitty|alacritty|wezterm|foot|konsole|tilix|terminator|xterm|ghostty|guake|tilda|blackbox|rio/i;

function firstLine(text) {
    const line = text.split('\n').find(l => l.trim()) ?? text;
    return line.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function age(time) {
    const s = Math.max(0, (Date.now() - time) / 1000);
    if (s < 60)
        return 'Just now';
    if (s < 3600)
        return `${Math.floor(s / 60)} min ago`;
    if (s < 86400)
        return `${Math.floor(s / 3600)} h ago`;
    const d = GLib.DateTime.new_from_unix_local(Math.floor(time / 1000));
    const days = Math.floor(s / 86400);
    if (days < 2)
        return 'Yesterday';
    if (days < 7)
        return d.format('%A');
    return d.format('%e %b').trim();
}

function appInfo(id) {
    return id ? Shell.AppSystem.get_default().lookup_app(id) : null;
}

class ClipboardPanel {
    constructor(history, onPaste) {
        this._history = history;
        this._onPaste = onPaste;
        this._rows = [];
        this._selected = -1;
        this._open = false;

        // full-screen catcher: a click outside the panel closes it
        this.actor = new St.Widget({
            name: 'macosClipboard',
            reactive: true,
            visible: false,
        });
        this.actor.connect('button-press-event', (_a, event) => {
            const [x, y] = event.get_coords();
            const [px, py] = this._panel.get_transformed_position();
            const [pw, ph] = this._panel.get_transformed_size();
            if (x < px || y < py || x > px + pw || y > py + ph)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            style_class: 'macos-clipboard-panel bms-popup-blur-target',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            width: WIDTH,
            height: HEIGHT,
        });
        this.actor.add_child(this._panel);

        // search row
        const searchRow = new St.BoxLayout({style_class: 'macos-clipboard-search'});
        searchRow.add_child(new St.Icon({icon_name: 'edit-paste-symbolic', style_class: 'macos-clipboard-search-icon'}));
        this._entry = new St.Entry({
            hint_text: 'Search Clipboard',
            can_focus: true,
            x_expand: true,
            style_class: 'macos-clipboard-entry',
        });
        this._entry.clutter_text.connect('text-changed', () => this._fill());
        this._entry.clutter_text.connect('key-press-event', (_t, event) => this._onKey(event));
        searchRow.add_child(this._entry);
        this._count = new St.Label({style_class: 'macos-clipboard-count', y_align: Clutter.ActorAlign.CENTER});
        searchRow.add_child(this._count);
        this._panel.add_child(searchRow);
        this._panel.add_child(new St.Widget({style_class: 'macos-clipboard-separator'}));

        // list | preview
        const body = new St.BoxLayout({y_expand: true, x_expand: true});
        this._scroll = new St.ScrollView({
            style_class: 'macos-clipboard-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            y_expand: true,
        });
        this._list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'macos-clipboard-list'});
        this._scroll.set_child(this._list);
        body.add_child(this._scroll);
        body.add_child(new St.Widget({style_class: 'macos-clipboard-vseparator'}));
        this._preview = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'macos-clipboard-preview',
            x_expand: true,
        });
        body.add_child(this._preview);
        this._panel.add_child(body);

        // footer: keyboard hints and Clear
        const footer = new St.BoxLayout({style_class: 'macos-clipboard-footer'});
        footer.add_child(new St.Label({
            text: '↵ Paste   ⇧↵ Copy   Ctrl+P Pin   ⇧Del Delete',
            style_class: 'macos-clipboard-hints',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._clear = new St.Button({label: 'Clear', style_class: 'macos-clipboard-clear', can_focus: false});
        this._clear.connect('clicked', () => this._onClear());
        footer.add_child(this._clear);
        this._panel.add_child(footer);

        Main.layoutManager.addTopChrome(this.actor);
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._place());
    }

    get isOpen() {
        return this._open;
    }

    _place() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        this.actor.set_position(m.x, m.y);
        this.actor.set_size(m.width, m.height);
        this._panel.set_position(Math.round((m.width - WIDTH) / 2), Math.round(m.height * 0.18));
    }

    open() {
        if (this._open)
            return;
        this._grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
        if (!this._grab) {
            this._grab = null;
            return;
        }
        this._open = true;
        this._place();
        this._entry.text = '';
        this._resetClear();
        this.actor.show();
        this._fill();
        this._entry.grab_key_focus();
        this._panel.set_pivot_point(0.5, 0.2);
        this.actor.reactive = true;
        popIn(this._panel);
    }

    close() {
        if (!this._open)
            return;
        this._open = false;
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this.actor.reactive = false;   // clicks go to the desktop while it fades
        popOut(this._panel, 0.96, {onDone: () => {
            this.actor.hide();
            this._list.destroy_all_children();
            this._preview.destroy_all_children();
            this._rows = [];
        }});
    }

    toggle() {
        if (this._open)
            this.close();
        else
            this.open();
    }

    // history changed while open (copy elsewhere, pin, delete): redraw, keep selection
    refresh() {
        if (this._open)
            this._fill(this._rows[this._selected]?.item.id);
    }

    _matches(item, q) {
        if (!q)
            return true;
        if (item.kind === 'image')
            return 'image picture screenshot'.includes(q);
        return item.text.toLowerCase().includes(q);
    }

    _fill(keepId = null) {
        this._list.destroy_all_children();
        this._rows = [];
        const q = this._entry.text.trim().toLowerCase();
        const items = this._history.items.filter(i => this._matches(i, q));
        const pinned = items.filter(i => i.pinned);
        const recent = items.filter(i => !i.pinned);

        const section = (title, list) => {
            if (!list.length)
                return;
            this._list.add_child(new St.Label({text: title, style_class: 'macos-clipboard-section'}));
            for (const item of list)
                this._addRow(item);
        };
        section('Pinned', pinned);
        section(pinned.length ? 'Recent' : 'History', recent);

        const total = this._history.items.length;
        this._count.text = q ? `${items.length} of ${total}` : total === 1 ? '1 item' : `${total} items`;

        if (!this._rows.length) {
            this._list.add_child(new St.Label({
                text: q ? 'No Results' : 'Nothing copied yet',
                style_class: 'macos-clipboard-empty',
                x_align: Clutter.ActorAlign.CENTER,
            }));
            if (!q) {
                this._list.add_child(new St.Label({
                    text: 'Text, links and images you copy appear here.',
                    style_class: 'macos-clipboard-empty-sub',
                    x_align: Clutter.ActorAlign.CENTER,
                }));
            }
        }
        const keep = keepId ? this._rows.findIndex(r => r.item.id === keepId) : -1;
        this._select(keep >= 0 ? keep : 0, keep < 0);
        this._clear.visible = this._history.items.some(i => !i.pinned);
    }

    _thumb(item, size) {
        const app = appInfo(item.app);
        if (item.kind === 'image') {
            const bin = new St.Bin({style_class: 'macos-clipboard-thumb-image', width: size, height: size});
            bin.set_style(`background-image: url("${item.file}");`);
            return bin;
        }
        const box = new St.Bin({style_class: `macos-clipboard-thumb macos-clipboard-thumb-${item.kind}`, width: size, height: size});
        if (item.kind === 'link')
            box.set_child(new St.Icon({icon_name: 'web-browser-symbolic', icon_size: Math.round(size * 0.5)}));
        else if (app)
            box.set_child(app.create_icon_texture(Math.round(size * 0.78)));
        else
            box.set_child(new St.Icon({icon_name: 'text-x-generic-symbolic', icon_size: Math.round(size * 0.5)}));
        return box;
    }

    _subtitle(item) {
        const parts = [];
        if (item.kind === 'image')
            parts.push(item.width ? `Image · ${item.width}×${item.height}` : 'Image');
        else if (item.kind === 'link')
            parts.push('Link');
        else {
            const lines = item.text.split('\n').length;
            parts.push(lines > 1 ? `${lines} lines` : `${item.text.length} characters`);
        }
        parts.push(age(item.time));
        return parts.join(' · ');
    }

    _addRow(item) {
        const row = new St.Button({style_class: 'macos-clipboard-row', can_focus: false, x_expand: true});
        const box = new St.BoxLayout({x_expand: true});
        row.set_child(box);
        box.add_child(this._thumb(item, 30));

        const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const title = new St.Label({
            text: item.kind === 'image' ? 'Image' : firstLine(item.text),
            style_class: 'macos-clipboard-row-title',
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const sub = new St.Label({text: this._subtitle(item), style_class: 'macos-clipboard-row-sub'});
        sub.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(title);
        text.add_child(sub);
        box.add_child(text);

        const pin = new St.Button({
            style_class: `macos-clipboard-row-action${item.pinned ? ' pinned' : ''}`,
            child: new St.Icon({icon_name: 'view-pin-symbolic', icon_size: 14}),
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        pin.connect('clicked', () => this._history.togglePin(item.id));
        const del = new St.Button({
            style_class: 'macos-clipboard-row-action macos-clipboard-row-delete',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14}),
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        del.connect('clicked', () => this._history.remove(item.id));
        box.add_child(pin);
        box.add_child(del);

        const index = this._rows.length;
        row.connect('clicked', () => this._choose(index, true));
        row.connect('motion-event', () => {
            if (this._selected !== index)
                this._select(index, false);
            return Clutter.EVENT_PROPAGATE;
        });
        this._list.add_child(row);
        this._rows.push({row, item, pin, del});
    }

    _select(index, scroll = true) {
        if (!this._rows.length) {
            this._selected = -1;
            this._showPreview(null);
            return;
        }
        index = Math.max(0, Math.min(index, this._rows.length - 1));
        this._rows[this._selected]?.row.remove_style_pseudo_class('selected');
        this._selected = index;
        const {row, item} = this._rows[index];
        row.add_style_pseudo_class('selected');
        if (scroll)
            ensureActorVisibleInScrollView(this._scroll, row);
        this._showPreview(item);
    }

    _showPreview(item) {
        this._preview.destroy_all_children();
        if (!item)
            return;
        if (item.kind === 'image') {
            const img = new St.Bin({style_class: 'macos-clipboard-preview-image', x_expand: true, y_expand: true});
            img.set_style(`background-image: url("${item.file}");`);
            this._preview.add_child(img);
        } else {
            const scroll = new St.ScrollView({
                hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC,
                overlay_scrollbars: true,
                y_expand: true,
            });
            const text = item.text.length > PREVIEW_CHARS ? `${item.text.slice(0, PREVIEW_CHARS)}…` : item.text;
            const label = new St.Label({
                text,
                style_class: `macos-clipboard-preview-text${item.kind === 'link' ? ' link' : ''}`,
            });
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
            box.add_child(label);
            scroll.set_child(box);
            this._preview.add_child(scroll);
        }

        const meta = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'macos-clipboard-meta'});
        const add = (k, v) => {
            const line = new St.BoxLayout();
            line.add_child(new St.Label({text: k, style_class: 'macos-clipboard-meta-key', x_expand: true}));
            line.add_child(new St.Label({text: v, style_class: 'macos-clipboard-meta-value'}));
            meta.add_child(line);
        };
        const app = appInfo(item.app);
        if (app)
            add('Copied from', app.get_name());
        add('Copied', GLib.DateTime.new_from_unix_local(Math.floor(item.time / 1000)).format('%e %b, %H:%M').trim());
        if (item.kind === 'image')
            add('Size', `${item.width} × ${item.height}`);
        else
            add('Length', `${item.text.length} characters`);
        this._preview.add_child(meta);
    }

    _choose(index, paste) {
        const item = this._rows[index]?.item;
        if (!item)
            return;
        this.close();
        if (this._history.copy(item))
            this._onPaste(item, paste);
    }

    _onKey(event) {
        const key = event.get_key_symbol();
        const state = event.get_state();
        const shift = state & Clutter.ModifierType.SHIFT_MASK;
        const ctrl = state & Clutter.ModifierType.CONTROL_MASK;
        const item = this._rows[this._selected]?.item;
        switch (key) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_KP_Down:
            this._select(this._selected + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_KP_Up:
            this._select(this._selected - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Down:
            this._select(this._selected + 6);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Page_Up:
            this._select(this._selected - 6);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_ISO_Enter:
            this._choose(this._selected, !shift);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Delete:
        case Clutter.KEY_KP_Delete:
            if (shift && item) {
                this._history.remove(item.id);
                return Clutter.EVENT_STOP;
            }
            break;
        case Clutter.KEY_p:
        case Clutter.KEY_P:
            if (ctrl && item) {
                this._history.togglePin(item.id);
                return Clutter.EVENT_STOP;
            }
            break;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // first click asks, second click clears (pinned items stay)
    _onClear() {
        if (!this._clearArmed) {
            this._clearArmed = true;
            this._clear.label = 'Clear All?';
            this._clear.add_style_class_name('armed');
            this._clearTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                this._clearTimeout = 0;
                this._resetClear();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        this._resetClear();
        this._history.clear();
    }

    _resetClear() {
        if (this._clearTimeout) {
            GLib.source_remove(this._clearTimeout);
            this._clearTimeout = 0;
        }
        this._clearArmed = false;
        this._clear.label = 'Clear';
        this._clear.remove_style_class_name('armed');
    }

    destroy() {
        this.close();
        this._resetClear();
        Main.layoutManager.disconnect(this._monitorsId);
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

export default class MacosClipboardExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._history = new ClipboardHistory(this._settings.get_int('max-items'), () => this._panel?.refresh());
        this._panel = new ClipboardPanel(this._history, (item, paste) => this._paste(item, paste));
        this._maxId = this._settings.connect('changed::max-items', () => this._history.setMax(this._settings.get_int('max-items')));

        // created up front: the first keys sent by a brand-new virtual device get lost
        const seat = Clutter.get_default_backend().get_default_seat();
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

        this._takeShortcut();
        Main.wm.addKeybinding('toggle-clipboard', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._toggle());

        this._sessionId = Main.sessionMode.connect('updated', () => {
            if (Main.sessionMode.isLocked)
                this._panel.close();
        });
    }

    disable() {
        Main.wm.removeKeybinding('toggle-clipboard');
        this._giveBackShortcut();
        Main.sessionMode.disconnect(this._sessionId);
        this._settings.disconnect(this._maxId);
        if (this._pasteId) {
            GLib.source_remove(this._pasteId);
            this._pasteId = 0;
        }
        this._panel.destroy();
        this._panel = null;
        this._history.destroy();
        this._history = null;
        this._keyboard = null;
        this._settings = null;
    }

    _toggle() {
        if (Main.sessionMode.isLocked)
            return;
        if (!this._panel.isOpen)
            this._target = global.display.focus_window;
        if (Main.overview.visible && !this._panel.isOpen)
            this._target = null;
        this._panel.toggle();
    }

    // Super+V belongs to Notifications by default: take it while enabled.
    _takeShortcut() {
        const kb = new Gio.Settings({schema_id: KEYBINDINGS});
        const mine = this._settings.get_strv('toggle-clipboard').map(a => a.toLowerCase());
        const tray = kb.get_strv(TRAY_KEY);
        const taken = tray.filter(a => mine.includes(a.toLowerCase()));
        if (!taken.length)
            return;
        const before = this._settings.get_strv('message-tray-taken');
        this._settings.set_strv('message-tray-taken', [...new Set([...before, ...taken])]);
        kb.set_strv(TRAY_KEY, tray.filter(a => !taken.includes(a)));
    }

    _giveBackShortcut() {
        const taken = this._settings.get_strv('message-tray-taken');
        if (!taken.length)
            return;
        const kb = new Gio.Settings({schema_id: KEYBINDINGS});
        const tray = kb.get_strv(TRAY_KEY);
        kb.set_strv(TRAY_KEY, [...taken.filter(a => !tray.includes(a)), ...tray]);
        this._settings.set_strv('message-tray-taken', []);
    }

    // After the panel closes, focus goes back to the window it was opened over;
    // then press Ctrl+V there (Ctrl+Shift+V in terminals).
    _paste(item, paste) {
        const win = this._target;
        this._target = null;
        if (!paste || !win || win.minimized || win.get_window_type() === Meta.WindowType.DESKTOP)
            return;
        if (global.display.focus_window !== win)
            win.activate(global.get_current_time());
        const ids = [win.get_wm_class(), win.get_gtk_application_id?.(), win.get_sandboxed_app_id?.()];
        const terminal = item.kind !== 'image' && ids.some(id => id && TERMINALS.test(id));
        if (this._pasteId)
            GLib.source_remove(this._pasteId);
        this._pasteId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_DELAY_MS, () => {
            this._pasteId = 0;
            if (global.display.focus_window === win)
                this._sendPaste(terminal);
            return GLib.SOURCE_REMOVE;
        });
    }

    _sendPaste(terminal) {
        const keys = terminal
            ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_v]
            : [Clutter.KEY_Control_L, Clutter.KEY_v];
        let t = GLib.get_monotonic_time();
        for (const k of keys)
            this._keyboard.notify_keyval(t++, k, Clutter.KeyState.PRESSED);
        for (const k of [...keys].reverse())
            this._keyboard.notify_keyval(t++, k, Clutter.KeyState.RELEASED);
    }
}
