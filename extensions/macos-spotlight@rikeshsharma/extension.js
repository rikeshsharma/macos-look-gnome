// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style Spotlight for GNOME Shell 50.
//
// Super+Space opens a Liquid Glass search bar in the middle of the screen, over
// whatever is open (no overview). Results stream in below it as you type:
//   Top Hit, Calculator, Actions ("dark mode", "timer 10m", "quit chrome", see
//   actions.js), Applications, then GNOME's search providers in their
//   usual order (Settings, Files, Characters, Clocks, ...), so whatever the
//   overview can find, Spotlight finds too.
// Up/Down move, Enter opens, Ctrl+Enter shows a file in Files, Esc clears and
// then closes. A calculation's Enter copies the answer.
//
// Super+Space is GNOME's "switch input source" shortcut by default. While this
// extension is on it is taken out of org.gnome.desktop.wm.keybindings
// switch-input-source (XF86Keyboard keeps working) and given back when the
// extension is turned off. Like the clipboard history, the extension stays on at
// the lock screen so locking does not flip that setting.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as RemoteSearch from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {AppSearchProvider} from 'resource:///org/gnome/shell/ui/appDisplay.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {findActions} from './actions.js';
import {evaluate, format} from './calc.js';
import {Timers} from './timers.js';
import {popIn, popOut} from './motion.js';

const WM_KEYBINDINGS = 'org.gnome.desktop.wm.keybindings';
const INPUT_KEY = 'switch-input-source';
const SEARCH_SETTINGS = 'org.gnome.desktop.search-providers';
const WIDTH = 680;
const SEARCH_DELAY_MS = 60;
const RENDER_DELAY_MS = 25;
const MAX_APPS = 6;
const MAX_REMOTE = 5;
const TOP = 0.22; // the bar's top edge, as a share of the screen height
const MAX_MINOR = 2;
const CALCULATOR_ID = 'org.gnome.Calculator.desktop';
// providers that match almost anything (Unicode names, world cities): few rows,
// listed last, and only once the search is 3 letters long
const MINOR_IDS = ['org.gnome.Characters.desktop', 'org.gnome.clocks.desktop'];
const FILES_ID = 'org.gnome.Nautilus.desktop';

// Section titles like macOS, where GNOME's provider names read differently
const SECTION_NAMES = {
    'org.gnome.Settings.desktop': 'System Settings',
    'org.gnome.Nautilus.desktop': 'Documents & Folders',
    'org.gnome.Calculator.desktop': 'Conversion',
};

function terms(text) {
    text = text.trim();
    return text ? text.split(/\s+/) : [];
}

// bold every place a search term appears, the rest escaped
function highlight(text, words) {
    text = (text ?? '').split('\n')[0];
    const lower = text.toLowerCase();
    const marks = new Array(text.length).fill(false);
    for (const w of words) {
        const lw = w.toLowerCase();
        if (!lw)
            continue;
        for (let i = lower.indexOf(lw); i >= 0; i = lower.indexOf(lw, i + 1))
            marks.fill(true, i, i + lw.length);
    }
    let out = '';
    let i = 0;
    while (i < text.length) {
        let j = i;
        while (j < text.length && marks[j] === marks[i])
            j++;
        const chunk = GLib.markup_escape_text(text.slice(i, j), -1);
        out += marks[i] ? `<b>${chunk}</b>` : chunk;
        i = j;
    }
    return out;
}

class SpotlightPanel {
    constructor(timers) {
        this._timers = timers;
        this._open = false;
        this._rows = [];
        this._selected = -1;
        this._userMoved = false;
        this._sections = new Map(); // provider id -> {provider, metas}
        this._calc = null;

        this._appProvider = new AppSearchProvider();
        this._systemActions = SystemActions.getDefault();
        this._searchSettings = new Gio.Settings({schema_id: SEARCH_SETTINGS});
        this._searchSettingsId = this._searchSettings.connect('changed', () => this._loadProviders());
        this._loadProviders();

        // full-screen catcher: a click outside the panel closes it
        this.actor = new St.Widget({name: 'macosSpotlight', reactive: true, visible: false});
        this.actor.connect('button-press-event', (_a, event) => {
            const [x, y] = event.get_coords();
            const [px, py] = this._panel.get_transformed_position();
            const [pw, ph] = this._panel.get_transformed_size();
            if (x < px || y < py || x > px + pw || y > py + ph)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            style_class: 'macos-spotlight-panel bms-popup-blur-target',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            width: WIDTH,
        });
        this.actor.add_child(this._panel);

        const bar = new St.BoxLayout({style_class: 'macos-spotlight-bar'});
        bar.add_child(new St.Icon({
            icon_name: 'system-search-symbolic',
            style_class: 'macos-spotlight-bar-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._entry = new St.Entry({
            hint_text: 'Spotlight Search',
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'macos-spotlight-entry',
        });
        this._entry.clutter_text.connect('text-changed', () => this._onTextChanged());
        this._entry.clutter_text.connect('key-press-event', (_t, event) => this._onKey(event));
        bar.add_child(this._entry);
        // the top hit's kind, faded at the right end of the bar like macOS
        this._kind = new St.Label({style_class: 'macos-spotlight-kind', y_align: Clutter.ActorAlign.CENTER});
        bar.add_child(this._kind);
        this._panel.add_child(bar);

        this._separator = new St.Widget({style_class: 'macos-spotlight-separator', visible: false});
        this._panel.add_child(this._separator);

        this._scroll = new St.ScrollView({
            style_class: 'macos-spotlight-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            visible: false,
        });
        this._list = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'macos-spotlight-list'});
        this._scroll.set_child(this._list);
        this._panel.add_child(this._scroll);

        Main.layoutManager.addTopChrome(this.actor);
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._place());
    }

    get isOpen() {
        return this._open;
    }

    _loadProviders() {
        this._remote = RemoteSearch.loadRemoteSearchProviders(this._searchSettings);
    }

    _place() {
        const m = Main.layoutManager.primaryMonitor;
        if (!m)
            return;
        this.actor.set_position(m.x, m.y);
        this.actor.set_size(m.width, m.height);
        this._panel.set_position(Math.round((m.width - WIDTH) / 2), Math.round(m.height * TOP));
        // leave room under the results for the dock
        this._scroll.style = `max-height: ${Math.round(m.height * (0.92 - TOP)) - 80}px;`;
    }

    open() {
        if (this._open)
            return;
        if (Main.overview.visible)
            Main.overview.hide();
        this._grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
        if (!this._grab)
            return;
        this._open = true;
        this._place();
        this._entry.text = '';
        this._clearResults();
        this.actor.show();
        this._entry.grab_key_focus();
        this._panel.set_pivot_point(0.5, 0.0);
        this.actor.reactive = true;
        popIn(this._panel);
    }

    close() {
        if (!this._open)
            return;
        this._open = false;
        this._cancelSearch();
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this.actor.reactive = false;   // clicks go to the desktop while it fades
        popOut(this._panel, 0.96, {onDone: () => {
            this.actor.hide();
            this._clearResults();
        }});
    }

    toggle() {
        if (this._open)
            this.close();
        else
            this.open();
    }

    _clearResults() {
        this._sections.clear();
        this._calc = null;
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;
        this._userMoved = false;
        this._kind.text = '';
        this._scroll.hide();
        this._separator.hide();
        this._panel.remove_style_class_name('has-results');
    }

    _cancelSearch() {
        this._cancellable?.cancel();
        this._cancellable = null;
        for (const id of ['_searchId', '_renderId']) {
            if (this[id]) {
                GLib.source_remove(this[id]);
                this[id] = 0;
            }
        }
    }

    _onTextChanged() {
        this._cancelSearch();
        const text = this._entry.text;
        if (!terms(text).length) {
            this._clearResults();
            return;
        }
        // answer sums at once; ask the providers after a short pause in typing
        this._calc = evaluate(text);
        this._userMoved = false;
        this._render();
        this._searchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DELAY_MS, () => {
            this._searchId = 0;
            this._search(text);
            return GLib.SOURCE_REMOVE;
        });
    }

    _search(text) {
        const words = terms(text);
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        const seen = new Set();

        const run = async (provider, max) => {
            try {
                let ids = await provider.getInitialResultSet(words, cancellable);
                if (cancellable.is_cancelled())
                    return;
                ids = provider.filterResults(ids, max);
                const metas = ids.length ? await provider.getResultMetas(ids, cancellable) : [];
                if (cancellable.is_cancelled())
                    return;
                seen.add(provider.id);
                this._sections.set(provider.id, {provider, metas: metas.filter(m => m)});
                this._queueRender();
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    logError(e, `Spotlight: ${provider.id}`);
            }
        };

        run(this._appProvider, MAX_APPS);
        for (const provider of this._remote) {
            // our own answer is enough for plain sums; Calculator still does "5 km in miles"
            if (provider.id === CALCULATOR_ID && this._calc !== null)
                continue;
            if (MINOR_IDS.includes(provider.id)) {
                if (text.trim().length >= 3)
                    run(provider, MAX_MINOR);
                continue;
            }
            run(provider, MAX_REMOTE);
        }

        // providers that found nothing this time drop their old rows
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            if (this._cancellable === cancellable && !cancellable.is_cancelled()) {
                for (const id of [...this._sections.keys()]) {
                    if (!seen.has(id))
                        this._sections.delete(id);
                }
                this._queueRender();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueRender() {
        if (this._renderId)
            return;
        this._renderId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RENDER_DELAY_MS, () => {
            this._renderId = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Build the results: [{title, items: [{key, name, description, icon(size), kind, activate, reveal?}]}]
    _collect() {
        const text = this._entry.text;
        const words = terms(text);
        const sections = [];

        if (this._calc !== null) {
            const answer = format(this._calc);
            sections.push({
                title: 'Calculator',
                items: [{
                    key: 'calc',
                    calc: true,
                    name: answer,
                    description: `${text.trim().replace(/=$/, '').trim()} =`,
                    kind: 'Calculator',
                    icon: size => new St.Icon({icon_name: 'accessories-calculator', icon_size: size}),
                    activate: () => {
                        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, answer.replace(/,/g, ''));
                        Main.osdWindowManager.showAll?.(new Gio.ThemedIcon({name: 'edit-copy-symbolic'}), `Copied ${answer}`, null, null);
                    },
                }],
            });
        }

        const actions = this._calc === null ? findActions(text, this._timers) : [];
        const strong = actions.some(a => a.strong);
        if (strong)
            sections.push({title: 'Actions', items: actions});

        const apps = this._sections.get('applications');
        if (apps?.metas.length) {
            sections.push({
                title: 'Applications',
                items: apps.metas.map(meta => {
                    const isApp = meta.id.endsWith('.desktop');
                    return {
                        key: `app:${meta.id}`,
                        name: meta.name,
                        description: isApp ? this._appDescription(meta.id) : 'System Action',
                        kind: isApp ? 'Application' : 'System Action',
                        icon: size => meta.createIcon(size),
                        activate: () => {
                            if (isApp)
                                Shell.AppSystem.get_default().lookup_app(meta.id)?.activate();
                            else
                                this._systemActions.activateAction(meta.id);
                        },
                    };
                }),
            });
        }

        if (actions.length && !strong)
            sections.push({title: 'Actions', items: actions});

        const ordered = [
            ...this._remote.filter(p => !MINOR_IDS.includes(p.id)),
            ...this._remote.filter(p => MINOR_IDS.includes(p.id)),
        ];
        for (const provider of ordered) {
            const section = this._sections.get(provider.id);
            if (!section?.metas.length)
                continue;
            const appName = provider.appInfo.get_name();
            sections.push({
                title: SECTION_NAMES[provider.id] ?? appName,
                items: section.metas.map(meta => ({
                    key: `${provider.id}:${meta.id}`,
                    ...this._remoteText(provider, meta),
                    kind: SECTION_NAMES[provider.id] === 'System Settings' ? 'System Settings' : appName,
                    icon: size => meta.createIcon(size) ?? new St.Icon({gicon: provider.appInfo.get_icon(), icon_size: size}),
                    activate: () => {
                        provider.activateResult(meta.id, words);
                        if (meta.clipboardText)
                            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, meta.clipboardText);
                    },
                    reveal: meta.id.startsWith('file://') ? () => this._reveal(meta.id) : null,
                })),
            });
        }

        // the best match moves up into Top Hit: an app, else the first result
        const first = sections.find(s => s.title !== 'Calculator');
        if (this._calc === null && first) {
            const words0 = words.join(' ').toLowerCase();
            const appSection = sections.find(s => s.title === 'Applications');
            const best = actions.find(a => a.strong) ?? appSection?.items.find(i => i.name.toLowerCase().startsWith(words0)) ??
                appSection?.items[0] ?? first.items[0];
            const owner = sections.find(s => s.items.includes(best));
            owner.items = owner.items.filter(i => i !== best);
            sections.unshift({title: 'Top Hit', top: true, items: [best]});
        }

        // always offer to keep searching in Files, as macOS ends with "Search in Finder"
        const files = this._remote.find(p => p.id === FILES_ID);
        if (files?.canLaunchSearch && this._calc === null) {
            sections.push({
                title: null,
                items: [{
                    key: 'files-search',
                    name: `Search in Files for “${text.trim()}”`,
                    description: '',
                    kind: '',
                    icon: size => new St.Icon({icon_name: 'system-file-manager', icon_size: size}),
                    activate: () => files.launchSearch(words),
                }],
            });
        }

        return sections.filter(s => s.items.length);
    }

    _appDescription(id) {
        const info = Shell.AppSystem.get_default().lookup_app(id)?.get_app_info();
        return info?.get_description() ?? '';
    }

    _remoteText(provider, meta) {
        let description = (meta.description ?? '').split('\n')[0];
        // Calculator answers "5 km in miles" with " = 3.1": show the answer big
        if (provider.id === CALCULATOR_ID && /^\s*=/.test(description))
            return {name: description.replace(/^\s*=\s*/, ''), description: `${meta.name} =`, calc: true};
        // Files gives the full path: show it from the home folder, like ~/Documents
        const home = GLib.get_home_dir();
        if (description.startsWith(home))
            description = `~${description.slice(home.length)}`;
        return {name: meta.name, description};
    }

    _render() {
        if (!this._open)
            return;
        const keepKey = this._userMoved ? this._rows[this._selected]?.item.key : null;
        const words = terms(this._entry.text);
        const sections = this._collect();

        this._list.destroy_all_children();
        this._rows = [];
        for (const section of sections) {
            if (section.title)
                this._list.add_child(new St.Label({text: section.title, style_class: 'macos-spotlight-section'}));
            else if (this._rows.length)
                this._list.add_child(new St.Widget({style_class: 'macos-spotlight-list-separator'}));
            for (const item of section.items)
                this._addRow(item, words, section.top || item.calc);
        }

        const any = this._rows.length > 0;
        this._scroll.visible = any;
        this._separator.visible = any;
        if (any)
            this._panel.add_style_class_name('has-results');
        else
            this._panel.remove_style_class_name('has-results');

        const keep = keepKey ? this._rows.findIndex(r => r.item.key === keepKey) : -1;
        this._select(keep >= 0 ? keep : 0, keep < 0);
        const kind = this._rows[0]?.item.kind;
        this._kind.text = kind ? `— ${kind}` : '';
    }

    _addRow(item, words, big) {
        const row = new St.Button({
            style_class: `macos-spotlight-row${big ? ' top' : ''}`,
            can_focus: false,
            x_expand: true,
        });
        const box = new St.BoxLayout({x_expand: true});
        row.set_child(box);

        const iconSize = big ? 40 : 26;
        const iconBin = new St.Bin({style_class: 'macos-spotlight-icon', width: iconSize, height: iconSize});
        try {
            const icon = item.icon(iconSize);
            if (icon)
                iconBin.set_child(icon);
        } catch (e) {
            logError(e, 'Spotlight icon');
        }
        box.add_child(iconBin);

        const text = new St.BoxLayout({
            orientation: big ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'macos-spotlight-row-text',
        });
        const title = new St.Label({style_class: 'macos-spotlight-row-title', y_align: Clutter.ActorAlign.CENTER});
        if (item.calc)
            title.text = item.name;
        else
            title.clutter_text.set_markup(highlight(item.name, words));
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        text.add_child(title);
        if (item.description) {
            const sub = new St.Label({
                text: item.description,
                style_class: 'macos-spotlight-row-sub',
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: !big,
            });
            // keep paths' ends (the folder), cut long sentences at the end
            sub.clutter_text.ellipsize = !big && item.description.startsWith('~')
                ? Pango.EllipsizeMode.MIDDLE : Pango.EllipsizeMode.END;
            text.add_child(sub);
        }
        box.add_child(text);

        if (!big && item.reveal) {
            box.add_child(new St.Label({
                text: 'Ctrl ↵ Show in Files',
                style_class: 'macos-spotlight-row-hint',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        const index = this._rows.length;
        row.connect('clicked', () => this._activate(index));
        row.connect('motion-event', () => {
            if (this._selected !== index) {
                this._userMoved = true;
                this._select(index, false);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._list.add_child(row);
        this._rows.push({row, item});
    }

    _select(index, scroll = true) {
        if (!this._rows.length) {
            this._selected = -1;
            return;
        }
        index = Math.max(0, Math.min(index, this._rows.length - 1));
        this._rows[this._selected]?.row.remove_style_pseudo_class('selected');
        this._selected = index;
        const {row} = this._rows[index];
        row.add_style_pseudo_class('selected');
        if (scroll && index === 0)
            this._scroll.vadjustment.value = 0; // show the first section's title too
        else if (scroll)
            ensureActorVisibleInScrollView(this._scroll, row);
    }

    _activate(index, reveal = false) {
        const item = this._rows[index]?.item;
        if (!item)
            return;
        if (item.fill) { // needs a bit more: write it in the field and let them go on
            this._entry.text = item.fill;
            this._entry.clutter_text.set_cursor_position(-1);
            return;
        }
        this.close();
        try {
            if (reveal && item.reveal)
                item.reveal();
            else
                item.activate();
        } catch (e) {
            logError(e, `Spotlight: opening ${item.key}`);
        }
    }

    // open the file's folder with the file selected
    _reveal(uri) {
        Gio.DBus.session.call(
            'org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1', 'ShowItems',
            new GLib.Variant('(ass)', [[uri], '']),
            null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    _onKey(event) {
        const key = event.get_key_symbol();
        const ctrl = event.get_state() & Clutter.ModifierType.CONTROL_MASK;
        const move = by => {
            this._userMoved = true;
            this._select(this._selected + by);
            return Clutter.EVENT_STOP;
        };
        switch (key) {
        case Clutter.KEY_Escape:
            if (this._entry.text)
                this._entry.text = '';
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_KP_Down:
            return move(1);
        case Clutter.KEY_Up:
        case Clutter.KEY_KP_Up:
            return move(-1);
        case Clutter.KEY_Tab:
            return move(event.get_state() & Clutter.ModifierType.SHIFT_MASK ? -1 : 1);
        case Clutter.KEY_ISO_Left_Tab:
            return move(-1);
        case Clutter.KEY_Page_Down:
            return move(6);
        case Clutter.KEY_Page_Up:
            return move(-6);
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_ISO_Enter:
            this._activate(this._selected, Boolean(ctrl));
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        this.close();
        this._searchSettings.disconnect(this._searchSettingsId);
        Main.layoutManager.disconnect(this._monitorsId);
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}

export default class MacosSpotlightExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timers = new Timers(this._settings);
        this._panel = new SpotlightPanel(this._timers);
        this._takeShortcut();
        Main.wm.addKeybinding('toggle-spotlight', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => {
                if (!Main.sessionMode.isLocked)
                    this._panel.toggle();
            });
        this._sessionId = Main.sessionMode.connect('updated', () => {
            if (Main.sessionMode.isLocked)
                this._panel.close();
        });
    }

    disable() {
        Main.wm.removeKeybinding('toggle-spotlight');
        this._giveBackShortcut();
        Main.sessionMode.disconnect(this._sessionId);
        this._panel.destroy();
        this._panel = null;
        this._timers.destroy();
        this._timers = null;
        this._settings = null;
    }

    // Super+Space belongs to "switch input source" by default: take it while enabled.
    _takeShortcut() {
        const kb = new Gio.Settings({schema_id: WM_KEYBINDINGS});
        const mine = this._settings.get_strv('toggle-spotlight').map(a => a.toLowerCase());
        const current = kb.get_strv(INPUT_KEY);
        const taken = current.filter(a => mine.includes(a.toLowerCase()));
        if (!taken.length)
            return;
        const before = this._settings.get_strv('input-source-taken');
        this._settings.set_strv('input-source-taken', [...new Set([...before, ...taken])]);
        kb.set_strv(INPUT_KEY, current.filter(a => !taken.includes(a)));
    }

    _giveBackShortcut() {
        const taken = this._settings.get_strv('input-source-taken');
        if (!taken.length)
            return;
        const kb = new Gio.Settings({schema_id: WM_KEYBINDINGS});
        const current = kb.get_strv(INPUT_KEY);
        kb.set_strv(INPUT_KEY, [...taken.filter(a => !current.includes(a)), ...current]);
        this._settings.set_strv('input-source-taken', []);
    }
}
