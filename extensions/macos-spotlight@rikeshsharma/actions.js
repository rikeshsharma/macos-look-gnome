// SPDX-License-Identifier: GPL-2.0-or-later
// Things Spotlight can do, not just find:
//   dark mode · light mode · wifi off · bluetooth on · do not disturb · night light
//   airplane mode · volume 40 · mute · brightness 70 · power saver
//   work focus · focus off · timer 10m tea · quit chrome · hide chrome · empty trash
// Each match is a row like any other result. `strong` ones were clearly meant as a
// command and become the Top Hit; the others are listed below the applications.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

import {clock, inWords, parseTimer} from './timers.js';

const POWER = ['org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles'];
const FILLER = /^(turn|switch|set|enable|disable|the|to|my)$/;

const settings = (() => {
    const cache = new Map();
    return id => {
        if (!cache.has(id))
            cache.set(id, new Gio.Settings({schema_id: id}));
        return cache.get(id);
    };
})();
const quick = name => Main.panel.statusArea.quickSettings?.[name];
const quickToggle = name => quick(name)?.quickSettingsItems[0];

function osd(icon, label, level = null) {
    Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: icon}), label, level, level === null ? null : 1);
}

function flag(schema, key, inverted = false) {
    return {
        get: () => settings(schema).get_boolean(key) !== inverted,
        set: on => settings(schema).set_boolean(key, on !== inverted),
    };
}

// One of GNOME's own quick toggles, clicked when it isn't already right
function clicker(name) {
    return {
        available: () => quickToggle(name)?.visible ?? false,
        get: () => quickToggle(name).checked,
        set: on => {
            const toggle = quickToggle(name);
            if (toggle.checked !== on)
                toggle.emit('clicked', 1);
        },
    };
}

const SWITCHES = [
    {
        name: 'Dark Mode', words: 'dark mode appearance style theme', exact: ['dark', 'dark mode'],
        icon: 'dark-mode-symbolic', ...clicker('_darkMode'),
    },
    {
        name: 'Wi‑Fi', words: 'wifi wi-fi wireless wlan', exact: ['wifi', 'wi-fi'],
        icon: 'network-wireless-symbolic', offIcon: 'network-wireless-disabled-symbolic',
        available: () => Boolean(quick('_network')?._client?.wireless_hardware_enabled),
        get: () => quick('_network')._client.wireless_enabled,
        set: on => (quick('_network')._client.wireless_enabled = on),
    },
    {
        name: 'Bluetooth', words: 'bluetooth', exact: ['bluetooth'],
        icon: 'bluetooth-active-symbolic', offIcon: 'bluetooth-disabled-symbolic',
        available: () => Boolean(quick('_bluetooth')?._client?.available),
        get: () => quick('_bluetooth')._client.active,
        set: on => {
            const client = quick('_bluetooth')._client;
            if (client.active !== on)
                client.toggleActive();
        },
    },
    {
        name: 'Do Not Disturb', words: 'do not disturb dnd silence notifications', exact: ['dnd', 'do not disturb'],
        icon: 'notifications-disabled-symbolic', offIcon: 'notifications-symbolic',
        ...flag('org.gnome.desktop.notifications', 'show-banners', true),
    },
    {
        name: 'Night Light', words: 'night light shift warm', exact: ['night light', 'night shift'],
        icon: 'night-light-symbolic', offIcon: 'night-light-disabled-symbolic',
        ...flag('org.gnome.settings-daemon.plugins.color', 'night-light-enabled'),
    },
    {
        name: 'Airplane Mode', words: 'airplane aeroplane flight mode', exact: ['airplane mode', 'flight mode'],
        icon: 'airplane-mode-symbolic', offIcon: 'airplane-mode-disabled-symbolic', ...clicker('_rfkill'),
    },
];

function switchTo(sw, on) {
    sw.set(on);
    osd(on ? sw.icon : sw.offIcon ?? sw.icon, `${sw.name} ${on ? 'On' : 'Off'}`);
}

function item(key, name, description, icon, activate, strong = false, extra = {}) {
    return {
        key: `action:${key}`, name, description, strong, kind: 'Action', activate,
        icon: size => new St.Icon({
            icon_name: icon, icon_size: Math.round(size * 0.55),
            style_class: 'macos-spotlight-action-icon', width: size, height: size,
        }),
        ...extra,
    };
}

// every typed word starts one of the action's words; at least 3 letters in all
function matches(typed, words) {
    const all = words.split(' ');
    return typed.length > 0 && typed.join('').length >= 3 && typed.every(t => all.some(w => w.startsWith(t)));
}

function switches(words) {
    let want = null;
    const typed = [];
    for (const w of words) {
        if (w === 'on' || w === 'enable')
            want = true;
        else if (w === 'off' || w === 'disable')
            want = false;
        else if (!FILLER.test(w))
            typed.push(w);
    }
    const phrase = typed.join(' ');
    const rows = [];

    if (matches(typed, 'light mode appearance') && typed[0].startsWith('l') && want === null) {
        const dark = SWITCHES[0];
        if (dark.available()) {
            rows.push(item('light', 'Switch to Light Mode', dark.get() ? '' : 'Already on', 'weather-clear-symbolic',
                () => dark.set(false), phrase === 'light mode'));
        }
    }
    for (const sw of SWITCHES) {
        if (!matches(typed, sw.words) || !(sw.available?.() ?? true))
            continue;
        const now = sw.get();
        const on = want ?? !now;
        const command = sw.exact.includes(phrase) || (want !== null && sw.words.startsWith(typed[0]));
        rows.push(item(sw.name, `Turn ${sw.name} ${on ? 'On' : 'Off'}`,
            now === on ? `Already ${on ? 'on' : 'off'}` : `Now ${now ? 'on' : 'off'}`,
            on ? sw.icon : sw.offIcon ?? sw.icon, () => switchTo(sw, on), command));
    }
    return rows;
}

function setVolume(share) {
    const control = Volume.getMixerControl();
    const sink = control.get_default_sink();
    if (!sink)
        return;
    sink.volume = Math.round(share * control.get_vol_max_norm());
    sink.push_volume();
    if (share > 0 && sink.is_muted)
        sink.change_is_muted(false);
    osd(share ? 'audio-volume-high-symbolic' : 'audio-volume-muted-symbolic', null, share);
}

function setMuted(muted) {
    Volume.getMixerControl().get_default_sink()?.change_is_muted(muted);
    osd(muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic', muted ? 'Muted' : 'Sound On');
}

function levels(text) {
    if (/^(un)?mute$/.test(text)) {
        const muted = text === 'mute';
        return [item(text, muted ? 'Mute Sound' : 'Unmute Sound', '',
            muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic', () => setMuted(muted), true)];
    }
    const m = /^(?:set )?(volume|sound|brightness)(?: (?:to )?(\d{1,3}) ?%?)?$/.exec(text);
    if (!m)
        return [];
    const bright = m[1] === 'brightness';
    const scale = Main.brightnessManager?.globalScale;
    if (bright && !scale)
        return [];
    const icon = bright ? 'display-brightness-symbolic' : 'audio-volume-high-symbolic';
    const title = bright ? 'Brightness' : 'Volume';
    if (m[2] === undefined)
        return [item(title, `Set ${title}…`, `Type a number, like “${m[1]} 40”`, icon, null, false, {fill: `${m[1]} `})];
    const percent = Math.min(100, Number(m[2]));
    return [item(title, `Set ${title} to ${percent}%`, '', icon, () => {
        if (!bright) {
            setVolume(percent / 100);
            return;
        }
        const value = Math.max(0.05, percent / 100); // never a black screen
        scale.value = value;
        osd(icon, null, value);
    }, true)];
}

const PROFILES = [
    ['power-saver', 'Power Saver', 'low power saver mode battery', 'power-profile-power-saver-symbolic'],
    ['balanced', 'Balanced Power', 'balanced power mode', 'power-profile-balanced-symbolic'],
    ['performance', 'Performance Mode', 'performance high power mode', 'power-profile-performance-symbolic'],
];

function power(words) {
    if (!quickToggle('_powerProfiles')?.visible)
        return [];
    const typed = words.filter(w => !FILLER.test(w));
    return PROFILES.filter(p => matches(typed, p[2])).map(([id, name, all, icon]) =>
        item(id, `Use ${name}`, '', icon, () => {
            Gio.DBus.system.call(...POWER, 'org.freedesktop.DBus.Properties', 'Set',
                new GLib.Variant('(ssv)', [POWER[0], 'ActiveProfile', GLib.Variant.new_string(id)]),
                null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                    try {
                        bus.call_finish(result);
                        osd(icon, name);
                    } catch (e) {
                        logError(e, 'Spotlight: power mode');
                    }
                });
        }, typed.length > 1 && all.includes(typed.join(' '))));
}

function apps(text) {
    const m = /^(quit|close|hide)(?: (.*))?$/.exec(text);
    if (!m)
        return [];
    const hide = m[1] === 'hide';
    const wanted = (m[2] ?? '').trim();
    return Shell.AppSystem.get_default().get_running()
        .filter(app => app.get_windows().some(w => !w.skip_taskbar) &&
            (!wanted || app.get_name().toLowerCase().split(/\s+/).some(w => w.startsWith(wanted)) ||
                app.get_name().toLowerCase().startsWith(wanted)))
        .slice(0, 6)
        .map(app => {
            const windows = app.get_windows().filter(w => !w.skip_taskbar);
            return {
                ...item(`${m[1]}:${app.get_id()}`, `${hide ? 'Hide' : 'Quit'} ${app.get_name()}`,
                    windows.length === 1 ? '1 window' : `${windows.length} windows`, 'window-close-symbolic', () => {
                        if (hide)
                            windows.forEach(w => w.can_minimize() && w.minimize());
                        else if (!app.request_quit()) // asks the app, so it can offer to save
                            windows.forEach(w => w.delete(global.get_current_time()));
                    }, Boolean(wanted)), // just “quit” must not quit the first app on Enter
                icon: size => app.create_icon_texture(size),
            };
        });
}

function timer(text, timers) {
    if (!/^timers?(\s|$)/.test(text))
        return [];
    const running = timers.list().map(t => item(`cancel:${t.id}`, `Cancel ${t.label || 'Timer'}`,
        `${clock(timers.left(t))} left`, 'alarm-symbolic', () => timers.cancel(t.id)));
    const parsed = parseTimer(text.replace(/^timers?\s*/, ''));
    if (!parsed) {
        return [item('timer', 'Start a Timer…', 'Type a time, like “timer 10m tea”', 'alarm-symbolic', null,
            !running.length, {fill: 'timer '}), ...running];
    }
    const until = GLib.DateTime.new_now_local().add_seconds(parsed.seconds).format('%H:%M');
    return [item('timer', `Start a ${inWords(parsed.seconds)} Timer`,
        parsed.label ? `${parsed.label} · ends at ${until}` : `Ends at ${until}`, 'alarm-symbolic',
        () => timers.start(parsed.seconds, parsed.label), true), ...running];
}

// Focus modes, when the macos-focus extension is there
function focus(text) {
    const uuid = Main.extensionManager.getUuids().find(u => u.startsWith('macos-focus@'));
    const modes = Main.extensionManager.lookup(uuid)?.stateObj;
    if (!modes?.gicon || !modes.setMode)
        return [];
    const icon = id => size => new St.Icon({
        gicon: modes.gicon(id), icon_size: Math.round(size * 0.55),
        style_class: 'macos-spotlight-action-icon', width: size, height: size,
    });
    const rows = [];
    for (const [id, name, word] of [['work', 'Work Focus', 'work'], ['sleep', 'Sleep Focus', 'sleep'],
        ['dnd', 'Do Not Disturb', null]]) {
        const on = modes.mode === id;
        // "sleep" alone may well mean the computer: then this is only one of the results
        const m = new RegExp(word ? `^(?:${word}(?: (?:focus|mode))?|focus(?: ${word})?)( on| off)?$` : '^focus( on| off)?$').exec(text);
        if (!m)
            continue;
        const want = m[1] ? m[1] === ' on' : !on;
        if (!want && !on)
            continue;
        const strong = text.includes(word) && /focus|mode/.test(text) || on && text.startsWith('focus');
        rows.push({
            ...item(`focus:${id}`, `Turn ${name} ${want ? 'On' : 'Off'}`, on ? 'Now on' : '', '',
                () => {
                    modes.setMode(want ? id : null);
                    Main.osdWindowManager.showAll(modes.gicon(id), `${name} ${want ? 'On' : 'Off'}`, null, null);
                }, strong),
            icon: icon(id),
        });
    }
    return rows;
}

function trash(words) {
    if (words[0] !== 'empty' || !'trash'.startsWith(words[1] ?? '') || words.length > 2)
        return [];
    return [item('trash', 'Empty Trash…', 'Asks first', 'user-trash-symbolic', () => {
        Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus/FileOperations2',
            'org.gnome.Nautilus.FileOperations2', 'EmptyTrash', new GLib.Variant('(ba{sv})', [true, {}]),
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (e) {
                    logError(e, 'Spotlight: empty trash');
                }
            });
    }, true)];
}

export function findActions(input, timers) {
    // the timer's name keeps its capitals; everything else is matched in lower case
    const raw = input.trim().replace(/\s+/g, ' ');
    const text = raw.toLowerCase();
    if (text.length < 3)
        return [];
    const words = text.split(' ');
    const rows = [];
    for (const find of [
        () => timer(raw.replace(/^timers?/i, s => s.toLowerCase()), timers),
        () => apps(text), () => levels(text), () => trash(words), () => focus(text), () => switches(words), () => power(words),
    ]) {
        try {
            rows.push(...find());
        } catch (e) {
            logError(e, 'Spotlight actions'); // one missing part of the shell must not stop the search
        }
    }
    return rows;
}
