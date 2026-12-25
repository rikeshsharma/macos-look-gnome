// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style Focus for GNOME Shell 50.
//
// A Focus tile in Control Center, in place of Do Not Disturb. A mode silences banners
// (except from the apps it allows) and can also hide the desktop widgets, choose light
// or dark and turn on Night Light. When it ends, everything goes back to how it was,
// apart from what was changed by hand meanwhile.
//
// GNOME's own "show-banners" setting stays the truth about silence: turn Do Not
// Disturb on anywhere (Spotlight, Settings) and the Do Not Disturb mode is on; turn it
// off and the mode ends. What is on, and how things were, is kept in the settings, so
// locking or logging out changes nothing.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {MODES, inHours} from './modes.js';

const EVENING = 19; // "Until This Evening"
const MORNING = 7;  // "Until Tomorrow"

const now = () => GLib.get_real_time() / 1e6;
const modeOf = id => MODES.find(m => m.id === id) ?? null;

const FocusToggle = GObject.registerClass(
class MacosFocusToggle extends QuickMenuToggle {
    _init(focus) {
        super._init({title: 'Focus', menuButtonAccessibleName: 'Open Focus menu'});
        this._focus = focus;
        this.connect('clicked', () => focus.setMode(focus.mode ? null : focus.last));

        this._items = new Map();
        for (const mode of MODES) {
            const item = new PopupMenu.PopupImageMenuItem(mode.name, focus.gicon(mode.id));
            item.connect('activate', () => focus.setMode(focus.mode === mode.id ? null : mode.id));
            this._items.set(mode.id, item);
            this.menu.addMenuItem(item);
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('For 1 Hour', () => focus.setUntil(now() + 3600));
        this._evening = this.menu.addAction('Until This Evening', () => focus.setUntil(this._at(EVENING)));
        this.menu.addAction('Until Tomorrow', () => focus.setUntil(this._at(MORNING, 1)));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._settingsItem = this.menu.addAction('Focus Settings…', () => {
            Main.panel.closeQuickSettings();
            focus.openSettings();
        });
        this.menu.connect('open-state-changed', () => this.sync());
        this.sync();
    }

    _at(hour, days = 0) {
        const t = GLib.DateTime.new_now_local().add_days(days);
        return GLib.DateTime.new_local(t.get_year(), t.get_month(), t.get_day_of_month(), hour, 0, 0).to_unix();
    }

    sync() {
        const {mode, until} = this._focus;
        const end = until ? `until ${GLib.DateTime.new_from_unix_local(Math.round(until)).format('%H:%M')}` : '';
        this.set({
            checked: Boolean(mode),
            gicon: this._focus.gicon(mode ?? 'dnd'),
            subtitle: mode ? [modeOf(mode).name, end].filter(s => s).join(' · ') : null,
        });
        this.menu.setHeader(this._focus.gicon(mode ?? 'dnd'), 'Focus');
        for (const [id, item] of this._items)
            item.setOrnament(id === mode ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this._evening.visible = now() < this._at(EVENING) - 3600;
        this._settingsItem.visible = Main.sessionMode.allowSettings;
    }
});

const FocusIndicator = GObject.registerClass(
class MacosFocusIndicator extends SystemIndicator {
    _init(focus) {
        super._init();
        this._focus = focus;
        this._icon = this._addIndicator();
        this.toggle = new FocusToggle(focus);
        this.quickSettingsItems.push(this.toggle);
        this.sync();
    }

    sync() {
        const {mode} = this._focus;
        if (mode)
            this._icon.gicon = this._focus.gicon(mode);
        this._icon.visible = Boolean(mode);
        this.toggle.sync();
    }
});

export default class MacosFocusExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._banners = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._look = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._light = new Gio.Settings({schema_id: 'org.gnome.settings-daemon.plugins.color'});
        this._icons = new Map();

        this._letThrough();
        this._bannersId = this._banners.connect('changed::show-banners', () => this._onBanners());
        this._settingsId = this._settings.connect('changed', (_s, key) => this._onSetting(key));
        this._extensionId = Main.extensionManager.connect('extension-state-changed', (_m, ext) => {
            if (ext.uuid === this._widgetsUuid)
                this._syncWidgets();
        });

        // Control Center is still being put together when the shell starts
        if (!this._addIndicator()) {
            this._waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                if (!this._addIndicator())
                    return GLib.SOURCE_CONTINUE;
                this._waitId = 0;
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    // ---------- the mode ----------

    get mode() {
        return modeOf(this._settings.get_string('active'))?.id ?? null;
    }

    get last() {
        return modeOf(this._settings.get_string('last'))?.id ?? 'dnd';
    }

    get until() {
        return this._settings.get_double('until');
    }

    setMode(id, {schedule = false, until = 0} = {}) {
        // our own state first: _onBanners() then sees nothing to do
        this._busy = true;
        this._settings.set_string('active', id ?? '');
        this._settings.set_double('until', id ? until : 0);
        this._settings.set_boolean('by-schedule', Boolean(id) && schedule);
        if (id)
            this._settings.set_string('last', id);
        this._banners.set_boolean('show-banners', !id);
        this._busy = false;
        this._apply();
    }

    setUntil(time) {
        this.setMode(this.mode ?? this.last, {until: time});
    }

    // Move the desktop to what the mode wants, or back to how it was
    _apply() {
        const id = this.mode;
        const current = {dark: this._isDark(), night: this._light.get_boolean('night-light-enabled')};
        let saved = null;
        try {
            saved = JSON.parse(this._settings.get_string('saved') || 'null');
        } catch {}

        // changed by hand since we set it? then that is how they want it afterwards too
        const base = {...current};
        for (const key of Object.keys(base)) {
            if (saved && current[key] === saved.set[key])
                base[key] = saved.base[key];
        }
        const target = {...base};
        if (id) {
            const look = this._settings.get_string(`${id}-appearance`);
            if (look !== 'keep')
                target.dark = look === 'dark';
            if (this._settings.get_boolean(`${id}-night-light`))
                target.night = true;
        }
        this._busy = true;
        this._settings.set_string('saved', id ? JSON.stringify({base, set: target}) : '');
        this._busy = false;
        if (target.dark !== current.dark)
            this._setDark(target.dark);
        if (target.night !== current.night)
            this._light.set_boolean('night-light-enabled', target.night);
        this._syncWidgets();
        this._indicator?.sync();
        this._watchClock();
    }

    _isDark() {
        return this._look.get_string('color-scheme') === 'prefer-dark';
    }

    _setDark(dark) {
        // GNOME's own switch also changes Ubuntu's app theme, with a cross-fade
        const toggle = Main.panel.statusArea.quickSettings?._darkMode?.quickSettingsItems[0];
        if (toggle && toggle.checked !== dark)
            toggle.emit('clicked', 1);
        if (this._isDark() !== dark)
            this._look.set_string('color-scheme', dark ? 'prefer-dark' : 'default');
    }

    get _widgetsUuid() {
        return this.uuid.replace('macos-focus', 'macos-widgets');
    }

    _syncWidgets() {
        const id = this.mode;
        const hidden = Boolean(id) && this._settings.get_boolean(`${id}-hide-widgets`);
        Main.extensionManager.lookup(this._widgetsUuid)?.stateObj?.setHidden?.(hidden);
    }

    _onBanners() {
        if (this._busy)
            return;
        const silent = !this._banners.get_boolean('show-banners');
        if (silent !== Boolean(this.mode))
            this.setMode(silent ? 'dnd' : null);
    }

    _onSetting(key) {
        if (this._busy)
            return;
        if (/-(schedule|from|to|weekdays)$/.test(key))
            this._checkHours();
        else if (this.mode && key.startsWith(`${this.mode}-`))
            this._apply();
    }

    // ---------- time ----------

    _hours(id) {
        return {
            on: this._settings.get_boolean(`${id}-schedule`),
            from: this._settings.get_int(`${id}-from`),
            to: this._settings.get_int(`${id}-to`),
            weekdays: this._settings.get_boolean(`${id}-weekdays`),
        };
    }

    // Only the start and the end of the hours do something: a mode turned off by
    // hand in between stays off until next time.
    _checkHours() {
        if (this.mode && this.until && this.until <= now())
            this.setMode(null);

        const t = GLib.DateTime.new_now_local();
        const minute = t.get_hour() * 60 + t.get_minute();
        const before = this._settings.get_strv('inside');
        const inside = MODES.map(m => m.id).filter(id => {
            const hours = this._hours(id);
            return hours.on && inHours(hours, minute, t.get_day_of_week());
        });
        if (inside.join() !== before.join()) {
            this._settings.set_strv('inside', inside);
            const {mode} = this;
            const started = inside.find(id => !before.includes(id));
            const ended = mode && this._settings.get_boolean('by-schedule') && !inside.includes(mode);
            if (started && (!mode || ended))
                this.setMode(started, {schedule: true});
            else if (ended)
                this.setMode(null);
        }
        this._watchClock();
    }

    // once a minute, as it changes, and only while something waits for a time
    _watchClock() {
        const needed = Boolean(this._indicator) && (this.mode && this.until > 0 ||
            MODES.some(m => this._settings.get_boolean(`${m.id}-schedule`)));
        if (this._clockId)
            GLib.source_remove(this._clockId);
        this._clockId = 0;
        if (!needed)
            return;
        let wait = 60 - now() % 60;
        if (this.mode && this.until > now())
            wait = Math.min(wait, this.until - now());
        this._clockId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait * 1000) + 50, () => {
            this._clockId = 0;
            this._checkHours();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---------- the shell ----------

    gicon(id) {
        if (!this._icons.has(id)) {
            const file = this.dir.resolve_relative_path(`icons/hicolor/scalable/actions/${modeOf(id).icon}.svg`);
            this._icons.set(id, new Gio.FileIcon({file}));
        }
        return this._icons.get(id);
    }

    openSettings() {
        this.openPreferences();
    }

    // Allowed apps show their banners although show-banners is off
    _letThrough() {
        const proto = MessageTray.NotificationApplicationPolicy.prototype;
        const original = Object.getOwnPropertyDescriptor(proto, 'showBanners');
        const extension = this;
        this._policy = [proto, original];
        Object.defineProperty(proto, 'showBanners', {
            ...original,
            get() {
                if (original.get.call(this))
                    return true;
                const {mode} = extension;
                return Boolean(mode) && this._settings.get_boolean('show-banners') &&
                    extension._settings.get_strv(`${mode}-allow`).includes(this._canonicalId);
            },
        });
    }

    _addIndicator() {
        const quick = Main.panel.statusArea.quickSettings;
        const dnd = quick?._doNotDisturb;
        const old = dnd?.quickSettingsItems[0];
        if (!old?.get_parent() || !quick._darkMode)
            return false;

        this._indicator = new FocusIndicator(this);
        quick._indicators.insert_child_below(this._indicator, dnd);
        quick.menu.insertItemBefore(this._indicator.toggle, old);
        // ours says the same, and more
        old.hide();
        dnd.hide();
        this._dnd = dnd;
        this._dndId = dnd.connect('notify::visible', () => dnd.visible && dnd.hide());

        this._onBanners();   // it may have been changed while we were off
        this._apply();
        this._checkHours();
        return true;
    }

    disable() {
        // The mode itself stays on: this also runs when the shell restarts its
        // extensions, and flashing between dark and light then would be wrong.
        for (const id of ['_waitId', '_clockId']) {
            if (this[id])
                GLib.source_remove(this[id]);
            this[id] = 0;
        }
        this._banners.disconnect(this._bannersId);
        this._settings.disconnect(this._settingsId);
        Main.extensionManager.disconnect(this._extensionId);
        Object.defineProperty(this._policy[0], 'showBanners', this._policy[1]);
        this._policy = null;
        if (this._indicator) {
            this._dnd.disconnect(this._dndId);
            this._dnd.quickSettingsItems[0].show();
            this._dnd._syncIndicatorsVisible();
            this._indicator.toggle.destroy();
            this._indicator.destroy();
        }
        this._indicator = this._dnd = null;
        Main.extensionManager.lookup(this._widgetsUuid)?.stateObj?.setHidden?.(false);
        this._icons = null;
        this._settings = this._banners = this._look = this._light = null;
    }
}
