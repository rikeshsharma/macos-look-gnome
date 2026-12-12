// SPDX-License-Identifier: GPL-2.0-or-later
// Screen Time: today's total and usage per hour, and the most used apps.
//   small  : total and the hourly chart
//   medium : total, chart, and the top 4 apps (icons and times)
//   large  : total, a taller chart, and the top 6 apps with names
//
// Ubuntu keeps no usage history, so this records it: every 10 s, if the user was
// active in the last 2 minutes, the time goes to the current hour and to the app
// of the focused window. Locked time isn't counted (the extension is disabled on
// the lock screen). Today's numbers are kept in ~/.local/share/macos-widgets/.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Widget, label, formatDuration, loadJSON, saveJSON} from './util.js';

const TICK_S = 10;
const SAVE_S = 60;
const IDLE_MS = 2 * 60 * 1000;
const STATE = 'screentime.json';
const TOP = 4;
const TOP_LARGE = 6;

function emptyDay(day) {
    return {day, hours: new Array(24).fill(0), apps: {}};
}

export class ScreenTimeWidget extends Widget {
    constructor() {
        super('screentime', 'medium');

        const today = GLib.DateTime.new_now_local().format('%F');
        this._data = loadJSON(STATE, null);
        if (this._data?.day !== today || this._data.hours?.length !== 24)
            this._data = emptyDay(today);

        this._last = GLib.get_monotonic_time();
        this._sinceSave = 0;
        this._tracker = Shell.WindowTracker.get_default();
        this._monitor = global.backend.get_core_idle_monitor();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, TICK_S, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
        this.rebuild();
    }

    build() {
        const c = this.content;
        c.add_style_class_name(`macos-st-${this.size}`);
        this._total = label('', 'macos-st-total');
        this._chart = new St.DrawingArea({style_class: 'macos-st-chart', x_expand: true, y_expand: true});
        this._chart.connect('repaint', () => this._paintChart());
        this._list = null;
        this._listKey = null;

        if (this.size === 'small') {
            c.add_child(this._total);
            c.add_child(this._chart);
        } else if (this.size === 'medium') {
            c.orientation = Clutter.Orientation.HORIZONTAL;
            const left = this.box('macos-st-left', {x_expand: true});
            left.add_child(this._total);
            left.add_child(this._chart);
            c.add_child(left);
            this._list = this.box('macos-st-apps', {y_align: Clutter.ActorAlign.CENTER});
            c.add_child(this._list);
        } else {
            const head = this.box('macos-st-head', {}, false);
            head.add_child(this._total);
            head.add_child(label('Today', 'macos-st-caption', {x_expand: true, x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER}));
            c.add_child(head);
            this._chart.y_expand = false;
            this._chart.height = 120;
            c.add_child(this._chart);
            this._list = this.box('macos-st-apps-large', {y_expand: true});
            c.add_child(this._list);
        }
    }

    refresh() {
        this._render();
    }

    _tick() {
        const now = GLib.get_monotonic_time();
        let dt = (now - this._last) / 1e6;
        this._last = now;
        if (dt > 3 * TICK_S)
            dt = TICK_S;   // after a stall, count one tick at most

        const date = GLib.DateTime.new_now_local();
        const day = date.format('%F');
        if (day !== this._data.day)
            this._data = emptyDay(day);

        const active = this._monitor.get_idletime() < IDLE_MS && !Main.sessionMode.isLocked;
        if (active) {
            this._data.hours[date.get_hour()] += dt;
            const win = global.display.focus_window;
            const app = win ? this._tracker.get_window_app(win) : null;
            const id = app?.get_id();
            if (id && !id.startsWith('window:'))
                this._data.apps[id] = (this._data.apps[id] ?? 0) + dt;
        }

        this._sinceSave += TICK_S;
        if (this._sinceSave >= SAVE_S) {
            this._sinceSave = 0;
            saveJSON(STATE, this._data);
        }
        if (active)
            this._render();
    }

    _render() {
        const total = this._data.hours.reduce((a, b) => a + b, 0);
        this._total.text = formatDuration(total);
        this._chart.queue_repaint();

        if (!this._list)
            return;
        const large = this.size === 'large';
        const appSys = Shell.AppSystem.get_default();
        const top = Object.entries(this._data.apps)
            .map(([id, secs]) => [appSys.lookup_app(id), secs])
            .filter(([app, secs]) => app && secs >= 60)
            .sort((a, b) => b[1] - a[1])
            .slice(0, large ? TOP_LARGE : TOP);
        const key = top.map(([app, s]) => `${app.get_id()}:${Math.floor(s / 60)}`).join();
        if (key === this._listKey)
            return;
        this._listKey = key;

        this._list.destroy_all_children();
        for (const [app, secs] of top) {
            const row = new St.BoxLayout({style_class: 'macos-st-row'});
            const icon = new St.Bin({style_class: 'macos-st-icon', child: app.create_icon_texture(18)});
            row.add_child(icon);
            if (large) {
                const name = label(app.get_name(), 'macos-st-name', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
                name.clutter_text.ellipsize = 3;
                row.add_child(name);
            }
            row.add_child(label(formatDuration(secs), 'macos-st-time', {y_align: Clutter.ActorAlign.CENTER}));
            this._list.add_child(row);
        }
        if (large && !top.length)
            this._list.add_child(label('Apps you use today will show here.', 'macos-st-empty'));
    }

    _paintChart() {
        const cr = this._chart.get_context();
        const [w, h] = this._chart.get_surface_size();
        const axisW = 24;       // y labels on the right
        const labelH = 14;      // x labels at the bottom
        const cw = w - axisW, ch = h - labelH - 4;
        const y0 = 4;

        cr.selectFontFace('Inter', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
        cr.setFontSize(9);

        // grid lines: 60m, 30m, 0
        cr.setLineWidth(1);
        [[0, '60m'], [0.5, '30m'], [1, '0']].forEach(([f, text]) => {
            const y = Math.round(y0 + f * ch) + 0.5;
            cr.setSourceRGBA(1, 1, 1, f === 1 ? 0.28 : 0.14);
            if (f !== 1)
                cr.setDash([2, 3], 0);
            cr.moveTo(0, y);
            cr.lineTo(cw, y);
            cr.stroke();
            cr.setDash([], 0);
            cr.setSourceRGBA(1, 1, 1, 0.55);
            cr.moveTo(cw + 4, y + 3);
            cr.showText(text);
        });

        // one bar per hour, full height = 60 minutes
        const slot = cw / 24;
        const bw = Math.max(2, slot * 0.58);
        const r = bw / 2;
        this._data.hours.forEach((secs, i) => {
            const v = Math.min(1, secs / 3600);
            if (v <= 0)
                return;
            const bh = Math.max(2, v * ch);
            const x = i * slot + (slot - bw) / 2;
            const y = y0 + ch - bh;
            cr.setSourceRGBA(1, 1, 1, 0.9);
            cr.newSubPath();
            cr.arc(x + r, y + Math.min(r, bh / 2), Math.min(r, bh / 2), Math.PI, 0);
            cr.lineTo(x + bw, y0 + ch);
            cr.lineTo(x, y0 + ch);
            cr.closePath();
            cr.fill();
        });

        // hour labels
        cr.setSourceRGBA(1, 1, 1, 0.55);
        const marks = this.size === 'small'
            ? [[0, '12A'], [6, '6A'], [12, '12P'], [18, '6P']]
            : [[0, '12 AM'], [6, '6 AM'], [12, '12 PM'], [18, '6 PM']];
        marks.forEach(([hr, text]) => {
            cr.moveTo(hr * slot + 1, h - 2);
            cr.showText(text);
        });
        cr.$dispose();
    }

    destroy() {
        GLib.source_remove(this._timer);
        saveJSON(STATE, this._data);
        super.destroy();
    }
}
