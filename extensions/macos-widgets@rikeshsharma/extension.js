// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style desktop widgets for GNOME Shell 50.
//
// The widgets sit in one layer inside global.window_group, directly above the
// wallpaper and the desktop-icons window (DING), below every normal window, so
// they behave like part of the desktop: windows cover them, and they stay
// clickable while uncovered. The default layout is a macOS-like column at the
// top left of the primary monitor:
//
//   [Calendar] [Weather]
//   [   Screen Time   ]
//   [    Batteries    ]
//   [    Resources    ]
//
// Widgets can be dragged anywhere in the work area. They snap to a half-cell grid
// (93 px, so small and medium widgets line up with 16 px gaps), never land on top
// of each other (a drop on another widget goes to the nearest free spot), and the
// layout is kept in ~/.local/share/macos-widgets/layout.json. A click that doesn't
// move opens the widget's app.
//
// Right-click a widget: Small / Medium / Large (macOS sizes; bigger sizes show more,
// see each widget), and "Reset Widgets" for the default sizes and layout. A widget
// that grows into another one moves to the nearest free spot.
//
// The glass behind each widget is the blurred wallpaper (see glass.js); it is redrawn
// while a widget moves.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {SMALL, GAP, RADIUS, SIZE_NAMES, loadJSON, saveJSON} from './util.js';
import {WallpaperGlass} from './glass.js';
import {CalendarWidget} from './calendar.js';
import {WeatherWidget} from './weather.js';
import {ScreenTimeWidget} from './screentime.js';
import {BatteriesWidget} from './batteries.js';
import {ResourcesWidget} from './resources.js';

const MARGIN_X = 16;
const MARGIN_TOP = 12;
const STEP = (SMALL + GAP) / 2;   // snap grid: half a widget cell
const DRAG_THRESHOLD = 6;         // px of movement before a press becomes a drag
const GLASS_FRAME_MS = 33;        // redraw the glass of a moving widget ~30×/s
const SETTLE_MS = 200;
const LIFT = 1.03;                // scale while dragged
const LAYOUT_FILE = 'layout.json';

// [constructor, column, row] of the default layout
const LAYOUT = [
    [CalendarWidget, 0, 0],
    [WeatherWidget, 1, 0],
    [ScreenTimeWidget, 0, 1],
    [BatteriesWidget, 0, 2],
    [ResourcesWidget, 0, 3],
];

// Desktop Icons (DING) draws the desktop in a full-screen transparent window. The
// widgets must stay above it or it takes every click. DING hides that window from
// global.get_window_actors() (gnomeShellOverride.js), so window_group's children
// are searched instead. It marks itself DESKTOP a moment after it appears, hence
// the title check too ("Desktop Icons 1", one per monitor).
function isDesktopWindow(actor) {
    const win = actor.meta_window;
    if (!win)
        return false;
    return win.get_window_type() === Meta.WindowType.DESKTOP ||
        /^Desktop Icons( \d+)?$/.test(win.get_title() ?? '') ||
        win.get_gtk_application_id?.() === 'com.rastersoft.ding' ||
        win.get_wm_class() === 'com.rastersoft.ding';
}

function overlaps(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export default class MacosWidgetsExtension extends Extension {
    enable() {
        this._layer = new St.Widget({
            name: 'macosWidgetsLayer',
            layout_manager: new Clutter.FixedLayout(),
            reactive: false,
        });
        global.window_group.add_child(this._layer);

        this._watched = new Map();   // MetaWindow → signal ids
        for (const actor of global.window_group.get_children())
            this._onWindowAdded(actor);

        this._widgets = [];
        for (const [Ctor, col, row] of LAYOUT) {
            let widget;
            try {
                widget = new Ctor();
            } catch (e) {
                console.error(`macos-widgets: ${Ctor.name} failed: ${e.message}\n${e.stack}`);
                continue;
            }
            widget.col = col;
            widget.row = row;
            this._layer.add_child(widget.actor);
            this._widgets.push(widget);
            this._attach(widget);
        }

        this._buildMenu();
        this._saved = loadJSON(LAYOUT_FILE, {});

        this._glass = new WallpaperGlass(() => this._queueGlass());
        this._signals = [
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => this._relayout())],
            [Main.layoutManager.panelBox, Main.layoutManager.panelBox.connect('notify::height', () => this._relayout())],
            [global.display, global.display.connect('workareas-changed', () => this._relayout())],
            [global.display, global.display.connect('restacked', () => this._restack())],
            [global.window_group, global.window_group.connect('child-added', (_g, actor) => this._onWindowAdded(actor))],
            [Main.overview, Main.overview.connect('showing', () => this._layer.hide())],
            [Main.overview, Main.overview.connect('hidden', () => this._layer.show())],
        ];
        if (Main.overview.visible)
            this._layer.hide();

        this._relayout();
        this._restack();
    }

    // ---------- geometry (all relative to the primary monitor) ----------

    _monitor() {
        return Main.layoutManager.primaryMonitor;
    }

    _origin() {
        return {x: MARGIN_X, y: Main.layoutManager.panelBox.height + MARGIN_TOP};
    }

    // Where widgets may go: the work area (no top bar, no reserved dock space).
    _bounds() {
        const mon = this._monitor();
        const wa = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const o = this._origin();
        return {
            x0: Math.max(0, wa.x - mon.x),
            y0: Math.max(o.y, wa.y - mon.y),
            x1: wa.x - mon.x + wa.width,
            y1: wa.y - mon.y + wa.height,
        };
    }

    _fits(r, b = this._bounds()) {
        return r.x >= b.x0 && r.y >= b.y0 && r.x + r.w <= b.x1 && r.y + r.h <= b.y1;
    }

    _defaultPos(w) {
        const o = this._origin();
        return {x: o.x + w.col * (SMALL + GAP), y: o.y + w.row * (SMALL + GAP)};
    }

    _snap(x, y) {
        const o = this._origin();
        return {
            x: o.x + Math.round((x - o.x) / STEP) * STEP,
            y: o.y + Math.round((y - o.y) / STEP) * STEP,
        };
    }

    // The free grid spot closest to (x, y) for widget w, or null.
    _freeSpot(w, x, y, others) {
        const o = this._origin(), b = this._bounds();
        const blocked = others.map(v => ({x: v.pos.x, y: v.pos.y, w: v.width, h: v.height}));
        let best = null, bestD = Infinity;
        for (let gy = o.y; gy + w.height <= b.y1; gy += STEP) {
            for (let gx = o.x; gx + w.width <= b.x1; gx += STEP) {
                const r = {x: gx, y: gy, w: w.width, h: w.height};
                if (!this._fits(r, b) || blocked.some(q => overlaps(r, q)))
                    continue;
                const d = (gx - x) ** 2 + (gy - y) ** 2;
                if (d < bestD) {
                    bestD = d;
                    best = {x: gx, y: gy};
                }
            }
        }
        return best;
    }

    // Saved position if it's still valid, else the default, else the nearest free spot.
    _relayout() {
        const mon = this._monitor();
        if (!mon)
            return;
        const placed = [];
        for (const w of this._widgets) {
            const candidates = [];
            const s = this._saved[w.id];
            if (Array.isArray(s) && s.length >= 2) {
                if (SIZE_NAMES.includes(s[2]))
                    w.setSize(s[2]);
                candidates.push({x: s[0], y: s[1]});
            }
            candidates.push(this._defaultPos(w));
            let pos = candidates.find(p => {
                const r = {x: p.x, y: p.y, w: w.width, h: w.height};
                return this._fits(r) && !placed.some(v => overlaps(r, {x: v.pos.x, y: v.pos.y, w: v.width, h: v.height}));
            });
            pos ??= this._freeSpot(w, candidates[0].x, candidates[0].y, placed) ?? candidates[0];
            w.pos = pos;
            placed.push(w);
            if (w !== this._drag?.widget) {
                w.actor.remove_transition('x');
                w.actor.remove_transition('y');
                w.actor.set_position(mon.x + pos.x, mon.y + pos.y);
            }
        }
        this._queueGlass();
    }

    // ---------- glass ----------

    _queueGlass() {
        if (this._glassId)
            return;
        this._glassId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._glassId = 0;
            for (const w of this._widgets)
                this._paintGlass(w);
            return GLib.SOURCE_REMOVE;
        });
    }

    // Glass for where the widget is right now (also mid-drag / mid-animation).
    _paintGlass(w) {
        const mon = this._monitor();
        if (!mon)
            return;
        const x = Math.round(w.actor.x - mon.x), y = Math.round(w.actor.y - mon.y);
        let tile = null;
        try {
            tile = this._glass.tile(x, y, w.width, w.height, mon.width, mon.height, RADIUS);
        } catch (e) {
            console.warn(`macos-widgets: glass for ${w.id} failed: ${e.message}`);
        }
        w.setGlass(tile);
    }

    _startGlassLoop(w) {
        w._glassLoop ??= GLib.timeout_add(GLib.PRIORITY_DEFAULT, GLASS_FRAME_MS, () => {
            this._paintGlass(w);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopGlassLoop(w) {
        if (w._glassLoop)
            GLib.source_remove(w._glassLoop);
        w._glassLoop = null;
        this._paintGlass(w);
    }

    // ---------- click, drag, menu ----------

    _attach(w) {
        const a = w.actor;
        a.connect('button-press-event', (_a, event) => this._onPress(w, event));
        a.connect('motion-event', (_a, event) => this._onMotion(w, event));
        a.connect('button-release-event', (_a, event) => this._onRelease(w, event));
        a.connect('touch-event', () => Clutter.EVENT_STOP);
    }

    _onPress(w, event) {
        const button = event.get_button();
        if (button === Clutter.BUTTON_SECONDARY) {
            this._openMenu(w, event);
            return Clutter.EVENT_STOP;
        }
        if (button !== Clutter.BUTTON_PRIMARY || this._drag)
            return Clutter.EVENT_STOP;
        const [sx, sy] = event.get_coords();
        this._press = {widget: w, sx, sy, ax: w.actor.x, ay: w.actor.y};
        // Hold the pointer so motion and release come here even off the widget.
        this._grab = global.stage.grab(w.actor);
        return Clutter.EVENT_STOP;
    }

    _onMotion(w, event) {
        const p = this._press;
        if (!p || p.widget !== w)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const dx = x - p.sx, dy = y - p.sy;
        if (!this._drag) {
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD)
                return Clutter.EVENT_STOP;
            this._beginDrag(w);
        }
        const mon = this._monitor(), b = this._bounds();
        const nx = Math.max(b.x0, Math.min(b.x1 - w.width, p.ax - mon.x + dx));
        const ny = Math.max(b.y0, Math.min(b.y1 - w.height, p.ay - mon.y + dy));
        w.actor.set_position(mon.x + nx, mon.y + ny);
        return Clutter.EVENT_STOP;
    }

    _onRelease(w, event) {
        const p = this._press;
        if (!p || p.widget !== w || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_STOP;
        this._press = null;
        this._grab?.dismiss();
        this._grab = null;
        if (this._drag)
            this._endDrag(w);
        else
            w.activate?.();
        return Clutter.EVENT_STOP;
    }

    _beginDrag(w) {
        this._drag = {widget: w};
        const a = w.actor;
        this._layer.set_child_above_sibling(a, null);   // on top of the other widgets
        a.add_style_class_name('macos-widget-dragging');
        a.set_pivot_point(0.5, 0.5);
        a.ease({scale_x: LIFT, scale_y: LIFT, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        a.set_cursor_type(Clutter.CursorType.MOVE);
        this._startGlassLoop(w);
    }

    _endDrag(w) {
        this._drag = null;
        const mon = this._monitor();
        const a = w.actor;
        const at = {x: a.x - mon.x, y: a.y - mon.y};
        const others = this._widgets.filter(v => v !== w);

        let target = this._snap(at.x, at.y);
        const r = {...target, w: w.width, h: w.height};
        if (!this._fits(r) || others.some(v => overlaps(r, {x: v.pos.x, y: v.pos.y, w: v.width, h: v.height})))
            target = this._freeSpot(w, at.x, at.y, others) ?? w.pos;
        w.pos = target;

        this._saveLayout();

        a.set_cursor_type(Clutter.CursorType.DEFAULT);
        a.remove_style_class_name('macos-widget-dragging');
        a.ease({scale_x: 1, scale_y: 1, duration: SETTLE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        a.ease({
            x: mon.x + target.x,
            y: mon.y + target.y,
            duration: SETTLE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this._stopGlassLoop(w),
        });
    }

    _cancelPress() {
        if (this._drag) {
            const w = this._drag.widget;
            this._drag = null;
            w.actor.remove_style_class_name('macos-widget-dragging');
            w.actor.set_scale(1, 1);
            w.actor.set_cursor_type(Clutter.CursorType.DEFAULT);
            this._stopGlassLoop(w);
        }
        this._press = null;
        this._grab?.dismiss();
        this._grab = null;
    }

    _saveLayout() {
        this._saved = Object.fromEntries(this._widgets.map(v => [v.id, [v.pos.x, v.pos.y, v.size]]));
        saveJSON(LAYOUT_FILE, this._saved);
    }

    _buildMenu() {
        this._menuAnchor = new St.Widget({width: 1, height: 1, opacity: 0, reactive: false});
        Main.uiGroup.add_child(this._menuAnchor);
        this._menu = new PopupMenu.PopupMenu(this._menuAnchor, 0, St.Side.TOP);
        this._sizeItems = {};
        for (const size of SIZE_NAMES) {
            const title = size.charAt(0).toUpperCase() + size.slice(1);
            this._sizeItems[size] = this._menu.addAction(title, () => {
                if (this._menuWidget)
                    this._resize(this._menuWidget, size);
            });
        }
        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._menu.addAction('Reset Widgets', () => this._resetLayout());
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();
        this._menuManager = new PopupMenu.PopupMenuManager(this._menuAnchor);
        this._menuManager.addMenu(this._menu);
    }

    _openMenu(w, event) {
        this._menuWidget = w;
        for (const [size, item] of Object.entries(this._sizeItems))
            item.setOrnament(size === w.size ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NO_DOT);
        const [x, y] = event.get_coords();
        this._menuAnchor.set_position(Math.round(x), Math.round(y));
        this._menu.open(BoxPointer.PopupAnimation.FULL);
    }

    // New size: stay put if it fits there, else go to the nearest free spot, else
    // keep the old size.
    _resize(w, size) {
        const old = w.size;
        if (!w.setSize(size))
            return;
        const others = this._widgets.filter(v => v !== w);
        const r = {...w.pos, w: w.width, h: w.height};
        let target = w.pos;
        if (!this._fits(r) || others.some(v => overlaps(r, {x: v.pos.x, y: v.pos.y, w: v.width, h: v.height})))
            target = this._freeSpot(w, w.pos.x, w.pos.y, others);
        if (!target) {
            w.setSize(old);
            Main.notify('Widgets', `There's no room for a ${size} ${w.title ?? 'widget'} on the desktop.`);
            return;
        }
        const mon = this._monitor();
        const moved = target.x !== w.pos.x || target.y !== w.pos.y;
        w.pos = target;
        this._saveLayout();
        this._paintGlass(w);
        if (!moved)
            return;
        this._startGlassLoop(w);
        w.actor.ease({
            x: mon.x + target.x,
            y: mon.y + target.y,
            duration: SETTLE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this._stopGlassLoop(w),
        });
    }

    _resetLayout() {
        this._saved = {};
        saveJSON(LAYOUT_FILE, this._saved);
        const mon = this._monitor();
        for (const w of this._widgets)
            w.setSize(w.defaultSize);
        for (const w of this._widgets) {
            w.pos = this._defaultPos(w);
            this._startGlassLoop(w);
            w.actor.ease({
                x: mon.x + w.pos.x,
                y: mon.y + w.pos.y,
                duration: 300,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onStopped: () => this._stopGlassLoop(w),
            });
        }
    }

    // ---------- stacking ----------

    // A new window (e.g. DING after a restart) can turn into a desktop window after
    // it appears: restack again when its type or title changes.
    _onWindowAdded(actor) {
        this._queueRestack();
        const win = actor.meta_window;
        if (!win || this._watched.has(win))
            return;
        const ids = [
            win.connect('notify::window-type', () => this._queueRestack()),
            win.connect('notify::title', () => this._queueRestack()),
            win.connect('unmanaged', () => this._unwatch(win)),
        ];
        this._watched.set(win, ids);
    }

    _unwatch(win) {
        const ids = this._watched.get(win);
        if (!ids)
            return;
        for (const id of ids)
            win.disconnect(id);
        this._watched.delete(win);
    }

    _queueRestack() {
        if (this._restackId)
            return;
        this._restackId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._restackId = 0;
            this._restack();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Keep the layer right above the wallpaper and any desktop-icons windows.
    _restack() {
        const group = global.window_group;
        let anchor = Main.layoutManager._backgroundGroup;
        for (const actor of group.get_children()) {
            if (actor !== this._layer && isDesktopWindow(actor))
                anchor = actor;
        }
        if (anchor?.get_parent() !== group)
            return;
        if (this._layer.get_previous_sibling() !== anchor)
            group.set_child_above_sibling(this._layer, anchor);
    }

    disable() {
        this._cancelPress();
        for (const id of ['_glassId', '_restackId']) {
            if (this[id])
                GLib.source_remove(this[id]);
            this[id] = 0;
        }
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        for (const win of [...this._watched.keys()])
            this._unwatch(win);
        for (const w of this._widgets) {
            if (w._glassLoop)
                GLib.source_remove(w._glassLoop);
            w._glassLoop = null;
            w.actor.remove_all_transitions();
            try {
                w.destroy();
            } catch (e) {
                console.error(`macos-widgets: ${w.id} destroy: ${e.message}`);
            }
        }
        this._widgets = [];
        this._menuManager = null;
        this._menuWidget = null;
        this._sizeItems = null;
        this._menu.destroy();
        this._menu = null;
        this._menuAnchor.destroy();
        this._menuAnchor = null;
        this._glass.destroy();
        this._glass = null;
        this._layer.destroy();
        this._layer = null;
    }
}
