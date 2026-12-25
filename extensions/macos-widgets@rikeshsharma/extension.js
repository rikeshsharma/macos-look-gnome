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
// see each widget). A widget that grows into another one moves to the nearest free
// spot. "Remove Widget", "Add Widget", "Edit Widgets…" (prefs.js) and "Reset Widgets"
// (every widget, default sizes and layout) are there too. The removed ids are kept in
// removed.json, which prefs.js writes as well, so it is watched for changes.
//
// The glass behind each widget is the blurred wallpaper (see glass.js); it is redrawn
// while a widget moves.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {SMALL, GAP, RADIUS, SIZE_NAMES, stateDir, loadJSON, saveJSON} from './util.js';
import {WallpaperGlass} from './glass.js';
import * as Motion from './motion.js';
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
const LIFT = 1.04;                // scale while dragged
const LAYOUT_FILE = 'layout.json';
const REMOVED_FILE = 'removed.json';

// Every widget, with its column and row in the default layout. keepsRunning: a
// removed widget is kept off screen instead of destroyed, so it goes on recording.
const LAYOUT = [
    {id: 'calendar', title: 'Calendar', Ctor: CalendarWidget, col: 0, row: 0},
    {id: 'weather', title: 'Weather', Ctor: WeatherWidget, col: 1, row: 0},
    {id: 'screentime', title: 'Screen Time', Ctor: ScreenTimeWidget, col: 0, row: 1, keepsRunning: true},
    {id: 'batteries', title: 'Batteries', Ctor: BatteriesWidget, col: 0, row: 2},
    {id: 'resources', title: 'Resources', Ctor: ResourcesWidget, col: 0, row: 3},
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

        this._widgets = [];          // on the desktop
        this._parked = new Map();    // removed but still running: id → widget
        this._leaving = new Set();   // fading out before they are destroyed
        this._barGone = false;
        this._saved = loadJSON(LAYOUT_FILE, {});
        const removed = this._removed();
        for (const spec of LAYOUT) {
            const off = removed.includes(spec.id);
            if (off && !spec.keepsRunning)
                continue;
            const widget = this._create(spec);
            if (!widget)
                continue;
            if (off) {
                this._parked.set(spec.id, widget);
            } else {
                this._layer.add_child(widget.actor);
                this._widgets.push(widget);
            }
        }

        this._buildMenu();

        this._glass = new WallpaperGlass(() => this._queueGlass());
        this._signals = [
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => this._relayout())],
            [Main.layoutManager.panelBox, Main.layoutManager.panelBox.connect('notify::height', () => this._relayout())],
            // at logout the top bar goes first; don't lay out against it after that
            [Main.layoutManager.panelBox, Main.layoutManager.panelBox.connect('destroy', () => (this._barGone = true))],
            [global.display, global.display.connect('workareas-changed', () => this._relayout())],
            [global.display, global.display.connect('restacked', () => this._restack())],
            [global.window_group, global.window_group.connect('child-added', (_g, actor) => this._onWindowAdded(actor))],
            [Main.overview, Main.overview.connect('showing', () => this._layer.hide())],
            [Main.overview, Main.overview.connect('hidden', () => (this._layer.visible = !this._hidden))],
        ];
        if (Main.overview.visible)
            this._layer.hide();

        this._relayout();
        this._restack();

        const file = Gio.File.new_for_path(GLib.build_filenamev([stateDir(), REMOVED_FILE]));
        this._fileMonitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._fileMonitor.connect('changed', () => this._queueSync());
    }

    // A Focus mode (macos-focus) can clear the desktop: all widgets fade out together,
    // but they keep running and stay where they are.
    setHidden(hidden) {
        if (hidden === Boolean(this._hidden) || !this._layer)
            return;
        this._hidden = hidden;
        if (hidden) {
            this._cancelPress();
            Motion.spring(this._layer, {opacity: 0}, {response: 0.35, damping: 1, onDone: () => this._layer?.hide()});
        } else {
            this._layer.visible = !Main.overview.visible;
            Motion.spring(this._layer, {opacity: 255}, {response: 0.35, damping: 1});
        }
    }

    // ---------- adding and removing ----------

    _create(spec) {
        try {
            const widget = new spec.Ctor();
            widget.title = spec.title;
            widget.col = spec.col;
            widget.row = spec.row;
            this._attach(widget);
            return widget;
        } catch (e) {
            console.error(`macos-widgets: ${spec.id} failed: ${e.message}\n${e.stack}`);
            return null;
        }
    }

    _removed() {
        const ids = loadJSON(REMOVED_FILE, []);
        return Array.isArray(ids) ? ids : [];
    }

    _setRemoved(id, removed) {
        const ids = this._removed().filter(v => v !== id);
        if (removed)
            ids.push(id);
        saveJSON(REMOVED_FILE, ids);
        this._sync();
    }

    _queueSync() {
        if (this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Make the desktop match removed.json.
    _sync() {
        const removed = this._removed();
        for (const spec of LAYOUT) {
            const widget = this._widgets.find(w => w.id === spec.id);
            if (widget && removed.includes(spec.id))
                this._take(spec, widget);
            else if (!widget && !removed.includes(spec.id))
                this._add(spec);
        }
    }

    _take(spec, w) {
        if (this._press?.widget === w)
            this._cancelPress();
        this._stopGlassLoop(w);
        this._widgets = this._widgets.filter(v => v !== w);
        if (this._menuWidget === w)
            this._menuWidget = null;
        w.actor.reactive = false;
        w.actor.set_pivot_point(0.5, 0.5);
        if (spec.keepsRunning) {
            this._parked.set(spec.id, w);
            Motion.popOut(w.actor, 0.85, {onDone: () => this._layer.remove_child(w.actor)});
        } else {
            this._leaving.add(w);
            Motion.popOut(w.actor, 0.85, {
                onDone: () => {
                    this._leaving.delete(w);
                    w.destroy();
                },
            });
        }
    }

    // Back where it was if that spot is free, else the default spot, else the
    // nearest free one; widgets already on the desktop don't move.
    _add(spec) {
        const w = this._parked.get(spec.id) ?? this._create(spec);
        if (!w)
            return;
        this._parked.delete(spec.id);

        const s = this._saved[spec.id];
        const saved = Array.isArray(s) && s.length >= 2;
        if (saved && SIZE_NAMES.includes(s[2]))
            w.setSize(s[2]);
        const free = p => {
            const r = {x: p.x, y: p.y, w: w.width, h: w.height};
            return this._fits(r) && !this._widgets.some(v => overlaps(r, {x: v.pos.x, y: v.pos.y, w: v.width, h: v.height}));
        };
        const candidates = saved ? [{x: s[0], y: s[1]}, this._defaultPos(w)] : [this._defaultPos(w)];
        let pos = candidates.find(free) ?? this._freeSpot(w, candidates[0].x, candidates[0].y, this._widgets);
        if (!pos && w.setSize('small'))
            pos = this._freeSpot(w, candidates[0].x, candidates[0].y, this._widgets);
        if (!pos) {
            // no room: leave it removed
            if (spec.keepsRunning)
                this._parked.set(spec.id, w);
            else
                w.destroy();
            Main.notify('Widgets', `There's no room for ${spec.title} on the desktop.`);
            saveJSON(REMOVED_FILE, [...this._removed().filter(v => v !== spec.id), spec.id]);
            return;
        }

        w.pos = pos;
        if (!w.actor.get_parent())   // else it is still fading out: turn it round
            this._layer.add_child(w.actor);
        this._widgets.push(w);
        const mon = this._monitor();
        w.actor.reactive = true;
        w.actor.set_position(mon.x + pos.x, mon.y + pos.y);
        w.actor.set_pivot_point(0.5, 0.5);
        Motion.popIn(w.actor, 0.85);
        this._saveLayout();
        this._queueGlass();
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
        if (!mon || this._barGone)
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
                Motion.stop(w.actor);
                w.actor.set({scale_x: 1, scale_y: 1, opacity: 255});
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
        Motion.stop(a);   // it may still be settling from the last drop
        Motion.spring(a, {scale: Motion.reducedMotion() ? 1 : LIFT}, Motion.LIFT);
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
        this._glide(w);
    }

    // Spring to its place, at normal size.
    _glide(w) {
        const mon = this._monitor();
        Motion.spring(w.actor, {x: mon.x + w.pos.x, y: mon.y + w.pos.y, scale: 1, opacity: 255}, {
            ...Motion.SETTLE,
            damping: Motion.reducedMotion() ? 1 : Motion.SETTLE.damping,
            onDone: () => this._stopGlassLoop(w),
        });
    }

    _cancelPress() {
        if (this._drag) {
            const w = this._drag.widget;
            this._drag = null;
            w.actor.remove_style_class_name('macos-widget-dragging');
            Motion.stop(w.actor);
            w.actor.set_scale(1, 1);
            w.actor.set_cursor_type(Clutter.CursorType.DEFAULT);
            this._stopGlassLoop(w);
        }
        this._press = null;
        this._grab?.dismiss();
        this._grab = null;
    }

    _saveLayout() {
        // removed widgets keep their entry, so they come back where they were
        for (const v of this._widgets)
            this._saved[v.id] = [v.pos.x, v.pos.y, v.size];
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
        this._menu.addAction('Remove Widget', () => {
            if (this._menuWidget)
                this._setRemoved(this._menuWidget.id, true);
        });
        this._addMenu = new PopupMenu.PopupSubMenuMenuItem('Add Widget');
        this._menu.addMenuItem(this._addMenu);
        this._menu.addAction('Edit Widgets…', () => this.openPreferences());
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
        this._addMenu.menu.removeAll();
        const removed = this._removed();
        for (const {id, title} of LAYOUT) {
            if (removed.includes(id))
                this._addMenu.menu.addAction(title, () => this._setRemoved(id, false));
        }
        this._addMenu.visible = !this._addMenu.menu.isEmpty();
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
        this._glide(w);
    }

    _resetLayout() {
        this._saved = {};
        saveJSON(LAYOUT_FILE, this._saved);
        saveJSON(REMOVED_FILE, []);
        for (const spec of LAYOUT) {
            if (!this._widgets.some(w => w.id === spec.id))
                this._add(spec);
        }
        const mon = this._monitor();
        for (const w of this._widgets)
            w.setSize(w.defaultSize);
        for (const w of this._widgets) {
            w.pos = this._defaultPos(w);
            this._startGlassLoop(w);
            this._glide(w);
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
        Motion.stop(this._layer);
        this._hidden = false;
        this._cancelPress();
        this._fileMonitor?.cancel();
        this._fileMonitor = null;
        for (const id of ['_glassId', '_restackId', '_syncId']) {
            if (this[id])
                GLib.source_remove(this[id]);
            this[id] = 0;
        }
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        for (const win of [...this._watched.keys()])
            this._unwatch(win);
        for (const w of [...this._widgets, ...this._leaving]) {
            if (w._glassLoop)
                GLib.source_remove(w._glassLoop);
            w._glassLoop = null;
            Motion.stop(w.actor);
            try {
                w.destroy();
            } catch (e) {
                console.error(`macos-widgets: ${w.id} destroy: ${e.message}`);
            }
        }
        this._widgets = [];
        for (const w of this._parked.values())
            w.destroy();
        this._parked.clear();
        this._leaving.clear();
        this._addMenu = null;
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
