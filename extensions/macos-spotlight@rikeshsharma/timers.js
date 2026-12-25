// SPDX-License-Identifier: GPL-2.0-or-later
// Timers started from Spotlight. The next one to end counts down in the top bar;
// its menu lists them all and cancels them. They are kept in the settings, by the time
// of day they end, so locking, sleeping or logging out doesn't lose them.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

const KEY = 'timers';
const ROLE = 'macos-timers';
const MAX_SECONDS = 24 * 3600;
const UNITS = {h: 3600, m: 60, s: 1};

// "10m tea", "1h 30m", "90 sec", "5" (minutes), "1:30" (minutes:seconds) -> {seconds, label}
export function parseTimer(text) {
    let rest = text.trim().replace(/^for\s+/i, '');
    let seconds = 0;
    const colon = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?=\s|$)/.exec(rest);
    if (colon) {
        seconds = Number(colon[1] ?? 0) * 3600 + Number(colon[2]) * 60 + Number(colon[3]);
        rest = rest.slice(colon[0].length);
    } else {
        const part = /^\s*(?:and\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/i;
        for (let m = part.exec(rest); m; m = part.exec(rest)) {
            seconds += Number(m[1]) * UNITS[m[2][0].toLowerCase()];
            rest = rest.slice(m[0].length);
        }
        const bare = seconds ? null : /^(\d+)(?=\s|$)/.exec(rest);
        if (bare) {
            seconds = Number(bare[1]) * 60;
            rest = rest.slice(bare[0].length);
        }
    }
    seconds = Math.round(seconds);
    if (seconds < 1 || seconds > MAX_SECONDS)
        return null;
    return {seconds, label: rest.trim().replace(/^for\s+/i, '').slice(0, 60)};
}

export function inWords(seconds) {
    const parts = [];
    for (const [unit, size] of [['Hour', 3600], ['Minute', 60], ['Second', 1]]) {
        const n = Math.floor(seconds / size);
        seconds %= size;
        if (n)
            parts.push(`${n} ${unit}`);
    }
    return parts.join(' ');
}

export function clock(seconds) {
    const pad = n => String(n).padStart(2, '0');
    const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

const now = () => GLib.get_real_time() / 1e6;

export class Timers {
    constructor(settings) {
        this._settings = settings;
        this._timers = settings.get_value(KEY).deepUnpack().map(([id, end, total, label]) => ({id, end, total, label}));
        this._update();
    }

    list() {
        return [...this._timers].sort((a, b) => a.end - b.end);
    }

    left(timer) {
        return Math.max(0, Math.ceil(timer.end - now()));
    }

    start(seconds, label) {
        this._timers.push({id: GLib.uuid_string_random(), end: now() + seconds, total: seconds, label});
        this._save();
        this._update();
    }

    cancel(id) {
        this._timers = this._timers.filter(t => t.id !== id);
        this._save();
        this._update();
    }

    _save() {
        this._settings.set_value(KEY, new GLib.Variant('a(sdds)',
            this._timers.map(t => [t.id, t.end, t.total, t.label])));
    }

    _update() {
        const done = this._timers.filter(t => t.end <= now() + 0.05);
        if (done.length) {
            this._timers = this._timers.filter(t => !done.includes(t));
            this._save();
            done.forEach(t => this._ring(t));
        }
        const next = this.list()[0];
        if (!next) {
            this._stop();
            return;
        }
        this._showButton();
        this._label.text = clock(this.left(next));
        if (this._button.menu.isOpen)
            this._fillMenu();
        // wake just as the number changes, not at some point during each second
        const toNext = (next.end - now()) % 1 || 1;
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(20, Math.ceil(toNext * 1000)), () => {
            this._tickId = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _showButton() {
        if (this._button)
            return;
        this._button = new PanelMenu.Button(0.5, 'Timers');
        const box = new St.BoxLayout({style_class: 'macos-timer-button'});
        box.add_child(new St.Icon({icon_name: 'alarm-symbolic', style_class: 'system-status-icon'}));
        this._label = new St.Label({style_class: 'macos-timer-time', y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._label);
        this._button.add_child(box);
        this._button.menu.connect('open-state-changed', (_m, open) => open && this._fillMenu());
        this._fillMenu();
        Main.panel.addToStatusArea(ROLE, this._button, 0, 'right');
    }

    // the rows are kept while the same timers run, so a click is never lost to a redraw
    _fillMenu() {
        const timers = this.list();
        const ids = timers.map(t => t.id).join();
        if (ids !== this._shown) {
            this._shown = ids;
            this._button.menu.removeAll();
            this._rows = timers.map(t => this._button.menu.addAction('', () => this.cancel(t.id)));
        }
        timers.forEach((t, i) => (this._rows[i].label.text =
            `Cancel ${t.label || `${inWords(t.total)} Timer`} — ${clock(this.left(t))}`));
    }

    _ring(timer) {
        const late = now() - timer.end > 60;
        const source = new MessageTray.Source({title: 'Timer', iconName: 'alarm-symbolic'});
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification({
            source,
            title: timer.label || 'Timer Done',
            body: late
                ? `Ended at ${GLib.DateTime.new_from_unix_local(Math.floor(timer.end)).format('%H:%M')}`
                : `Your ${inWords(timer.total).toLowerCase()} timer is done.`,
            urgency: MessageTray.Urgency.CRITICAL, // stays until dismissed, also in Do Not Disturb
        });
        notification.addAction('Repeat', () => this.start(timer.total, timer.label));
        source.addNotification(notification);
        if (!late)
            global.display.get_sound_player().play_from_theme('complete', 'Timer done', null);
    }

    _stop() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        this._tickId = 0;
        this._button?.destroy();
        this._button = null;
        this._shown = null;
    }

    destroy() {
        this._stop();
    }
}
