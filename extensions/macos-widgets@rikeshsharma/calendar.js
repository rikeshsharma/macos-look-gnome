// SPDX-License-Identifier: GPL-2.0-or-later
// Calendar.
//   small  : month name, weekday initials, the month's days, today circled
//   medium : today's weekday and date on the left, the month on the right
//   large  : month and year, and a bigger month grid
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Widget, label} from './util.js';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export class CalendarWidget extends Widget {
    constructor() {
        super('calendar', 'small');
        this._shown = '';
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            if (GLib.DateTime.new_now_local().format('%F') !== this._shown)
                this.rebuild();
            return GLib.SOURCE_CONTINUE;
        });
        this.rebuild();
    }

    build() {
        const now = GLib.DateTime.new_now_local();
        this._shown = now.format('%F');
        const c = this.content;
        c.add_style_class_name(`macos-cal-${this.size}`);

        if (this.size === 'medium') {
            c.orientation = Clutter.Orientation.HORIZONTAL;
            const today = this.box('macos-cal-today-col');
            today.add_child(label(now.format('%A').toUpperCase(), 'macos-cal-weekname'));
            today.add_child(label(String(now.get_day_of_month()), 'macos-cal-bigday'));
            today.add_child(new St.Widget({y_expand: true}));
            today.add_child(label(now.format('%B %Y'), 'macos-cal-monthyear'));
            c.add_child(today);
            const month = this.box('macos-cal-month-col', {x_expand: true});
            month.add_child(label(now.format('%B').toUpperCase(), 'macos-cal-month'));
            month.add_child(this._grid(now));
            c.add_child(month);
        } else if (this.size === 'large') {
            const head = this.box('macos-cal-head', {}, false);
            head.add_child(label(now.format('%B'), 'macos-cal-large-month'));
            head.add_child(label(now.format('%Y'), 'macos-cal-large-year'));
            c.add_child(head);
            c.add_child(this._grid(now, true, true));
        } else {
            c.add_child(label(now.format('%B').toUpperCase(), 'macos-cal-month'));
            c.add_child(this._grid(now));
        }
    }

    // expand: fill the height; ownHeader: weekday initials in their own short row
    // (in a tall grid, an equal-height header row leaves a gap under it)
    _grid(now, expand = false, ownHeader = false) {
        const layout = new Clutter.GridLayout({column_homogeneous: true, row_homogeneous: true});
        const grid = new St.Widget({
            style_class: 'macos-cal-grid',
            layout_manager: layout,
            x_expand: true,
            y_expand: expand,
        });
        let headLayout = layout, first = 1;
        let wrapper = grid;
        if (ownHeader) {
            headLayout = new Clutter.GridLayout({column_homogeneous: true});
            wrapper = this.box(null, {x_expand: true, y_expand: expand});
            wrapper.add_child(new St.Widget({style_class: 'macos-cal-head-row', layout_manager: headLayout, x_expand: true}));
            wrapper.add_child(grid);
            first = 0;
        }
        WEEKDAYS.forEach((d, col) =>
            headLayout.attach(label(d, 'macos-cal-weekday', {x_align: Clutter.ActorAlign.CENTER}), col, 0, 1, 1));

        const year = now.get_year(), month = now.get_month(), today = now.get_day_of_month();
        const offset = GLib.DateTime.new_local(year, month, 1, 0, 0, 0).get_day_of_week() % 7;  // Sunday first
        const days = GLib.Date.get_days_in_month(month, year);
        for (let d = 1; d <= days; d++) {
            const cell = offset + d - 1;
            const day = label(String(d), d === today ? 'macos-cal-day macos-cal-today' : 'macos-cal-day', {
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            layout.attach(day, cell % 7, first + Math.floor(cell / 7), 1, 1);
        }
        return wrapper;
    }

    destroy() {
        GLib.source_remove(this._timer);
        super.destroy();
    }
}
