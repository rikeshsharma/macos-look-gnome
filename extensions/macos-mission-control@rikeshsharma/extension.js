// SPDX-License-Identifier: GPL-2.0-or-later
// Mission Control and Launchpad for GNOME Shell 50.
//
// GNOME's overview already has the two states; this extension changes how they
// look and move, following the overview's own state adjustment so the keyboard,
// the dock's Show Apps button and touchpad swipes all keep working:
//
// Mission Control (window picker: Super, 3-finger swipe up)
//   - no search field and no rounded workspace "card": the windows spread out
//     over the wallpaper itself, which dims a little;
//   - the Spaces bar (desktop thumbnails) is always shown along the top, even
//     with one desktop: the empty desktop at the end is the "+";
//   - no app icons stuck under the windows; the title shows on hover.
//
// Launchpad (app grid: Super+A, the dock's Show Apps button)
//   - the windows shrink and fade away, the wallpaper blurs and darkens, the app
//     grid zooms in; a small Search field sits at the top;
//   - Esc, or a click on an empty spot, closes it straight to the desktop.
//
// Typing in either still searches, as in GNOME; the search field then appears.
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {WorkspaceBackground} from 'resource:///org/gnome/shell/ui/workspace.js';
import {ThumbnailsBox} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';
import {FitMode} from 'resource:///org/gnome/shell/ui/workspacesView.js';

const THUMBNAIL_SCALE = 0.085; // GNOME: 0.05
const PICKER_DIM = 0.74; // wallpaper brightness in Mission Control
const GRID_DIM = 0.62; // ... and in Launchpad
const GRID_BLUR = 38; // Launchpad blur radius (px)
const GRID_WINDOWS_SCALE = 0.86; // windows shrink to this as Launchpad opens
const GRID_ZOOM = 1.08; // the app grid zooms in from this
const SEARCH_ANIMATION_TIME = 250;
const CAPTION_ROOM = 44; // space under the lowest window for its hover title // GNOME's SIDE_CONTROLS_ANIMATION_TIME

const clamp01 = v => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;

export default class MacosMissionControlExtension extends Extension {
    enable() {
        this._overview = Main.overview._overview;
        this._controls = this._overview._controls;
        this._layout = this._controls.layout_manager;
        this._adjustment = this._controls._stateAdjustment;
        this._search = this._controls._searchController;
        this._entryBin = this._controls._searchEntryBin;
        this._entry = this._controls._searchEntry;
        this._thumbnails = this._controls._thumbnailsBox;
        this._workspaces = this._controls._workspacesDisplay;
        this._appDisplay = this._controls._appDisplay;
        this._restore = [];

        this._entry.add_style_class_name('macos-launchpad-search');
        this._hint = this._entry.hint_text;
        this._entry.hint_text = 'Search';
        this._addBackground();
        this._patchLayout();
        this._patchPrototypes();
        this._patchKeys();

        this._thumbnailScale = this._thumbnails._maxThumbnailScale;
        this._thumbnails._maxThumbnailScale = THUMBNAIL_SCALE;
        this._thumbnails._updateShouldShow();

        this._signals = [
            [this._adjustment, this._adjustment.connect('notify::value', () => this._sync())],
            // after GNOME's own handler: it eases these to full opacity when a search ends
            [this._search, this._search.connect('notify::search-active', () => this._onSearchChanged())],
            // watched on the stage: GNOME 50's gestures in the grid keep clicks from
            // reaching the app display's own event signals
            [global.stage, global.stage.connect('captured-event', (_a, e) => this._onGridEvent(e))],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => this._addBackground())],
        ];

        this._layout.layout_changed();
        this._sync();
    }

    disable() {
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        for (const undo of this._restore.reverse())
            undo();
        this._restore = [];

        this._thumbnails._maxThumbnailScale = this._thumbnailScale;
        this._thumbnails._updateShouldShow();
        this._entry.remove_style_class_name('macos-launchpad-search');
        this._entry.hint_text = this._hint;
        this._entryBin.set_height(-1);
        this._entryBin.opacity = 255;
        this._workspaces.set({opacity: 255, scale_x: 1, scale_y: 1, visible: true});
        this._appDisplay.set({opacity: 255, scale_x: 1, scale_y: 1});
        this._forEachWorkspaceBackground(bg => (bg.opacity = 255));

        this._bgManager?.destroy();
        this._bgManager = null;
        this._bg?.destroy();
        this._bg = null;
        this._blur = null;
        this._layout.layout_changed();

        this._overview = this._controls = this._layout = this._adjustment = null;
        this._search = this._entryBin = this._entry = this._thumbnails = null;
        this._workspaces = this._appDisplay = null;
    }

    // The wallpaper behind everything: plain at rest, dimmed for Mission Control,
    // blurred for Launchpad. It sits under the overview, above Blur my Shell's.
    _addBackground() {
        this._bgManager?.destroy();
        this._bg?.destroy();
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        this._bg = new Meta.BackgroundGroup({
            name: 'macosMissionControlBackground',
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            clip_to_allocation: true,
        });
        this._bgManager = new Background.BackgroundManager({
            container: this._bg,
            monitorIndex: Main.layoutManager.primaryIndex,
            vignette: false,
            controlPosition: false,
        });
        this._blur = new Shell.BlurEffect({mode: Shell.BlurMode.ACTOR});
        this._bg.add_effect(this._blur);
        Main.layoutManager.overviewGroup.insert_child_below(this._bg, this._overview);
        this._sync();
    }

    // How far into Launchpad we are: 0 in Mission Control or on the desktop, 1 in Launchpad.
    _gridFraction() {
        return clamp01(this._adjustment.value - ControlsState.WINDOW_PICKER);
    }

    // true while going straight between the desktop and Launchpad
    _skipsPicker() {
        const {initialState, finalState} = this._adjustment.getStateTransitionParams();
        return Math.min(initialState, finalState) === ControlsState.HIDDEN &&
            Math.max(initialState, finalState) === ControlsState.APP_GRID;
    }

    _sync() {
        const v = this._adjustment.value;
        const grid = this._gridFraction();
        const searching = this._search.searchActive;

        // wallpaper
        if (this._blur) {
            const brightness = v <= 1 ? lerp(1, PICKER_DIM, v) : lerp(PICKER_DIM, GRID_DIM, grid);
            this._blur.brightness = brightness;
            this._blur.radius = Math.round(GRID_BLUR * grid);
            this._blur.enabled = grid > 0 || brightness < 1;
        }

        // the search field only shows in Launchpad, or once you start typing
        const entry = searching ? 1 : grid;
        // Measure with no fixed height set: a fixed height is what the bin would
        // report back, and the field was then squeezed so the text was cut off.
        this._entryBin.set_height(-1);
        const [, natHeight] = this._entryBin.get_preferred_height(-1);
        this._entryNat = natHeight;
        if (entry < 1)
            this._entryBin.set_height(Math.round(natHeight * entry));
        this._entryBin.opacity = Math.round(255 * entry);

        // no Spaces bar flashing by on the way between desktop and Launchpad
        // (runs after GNOME's own update of it)
        if (this._skipsPicker())
            this._thumbnails.opacity = 0;

        // windows recede, apps zoom in
        if (!this._workspaces.get_transition('opacity'))
            this._workspaces.opacity = searching ? 0 : Math.round(255 * (1 - grid));
        // The faded windows still lie on top of the app grid (GNOME shrinks them
        // into a strip instead), and their windows take clicks even when faded
        // out: take them away once Launchpad is fully open, so the apps get clicked.
        this._workspaces.visible = grid < 1;
        const ws = lerp(1, GRID_WINDOWS_SCALE, grid);
        this._workspaces.set({scale_x: ws, scale_y: ws});
        this._workspaces.set_pivot_point(0.5, 0.5);

        if (!this._appDisplay.get_transition('opacity'))
            this._appDisplay.opacity = searching ? 0 : Math.round(255 * grid);
        const as = lerp(GRID_ZOOM, 1, grid);
        this._appDisplay.set({scale_x: as, scale_y: as});
        this._appDisplay.set_pivot_point(0.5, 0.5);
    }

    _onSearchChanged() {
        const searching = this._search.searchActive;
        const grid = this._gridFraction();
        const ease = (actor, opacity, onComplete) => actor.ease({
            opacity,
            duration: SEARCH_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete,
        });
        // replaces GNOME's ease, so repeat what its onComplete did
        ease(this._workspaces, searching ? 0 : Math.round(255 * (1 - grid)), () => {
            this._workspaces.reactive = !searching;
            this._workspaces.setPrimaryWorkspaceVisible(!searching);
        });
        ease(this._appDisplay, searching ? 0 : Math.round(255 * grid), () =>
            this._controls._updateAppDisplayVisibility());
        this._sync();
    }

    _patchLayout() {
        const layout = this._layout;
        const controls = this._controls;

        // Mission Control: windows from under the Spaces bar to above the dock.
        // Launchpad: the same box (the windows fade and shrink in place).
        const origWorkspaces = layout._computeWorkspacesBoxForState;
        layout._computeWorkspacesBoxForState = (state, box, searchHeight, dashHeight, thumbnailsHeight, spacing) => {
            // desktop <-> Launchpad directly: windows shrink where they are
            if (state === ControlsState.HIDDEN || (state === ControlsState.APP_GRID && this._skipsPicker()))
                return origWorkspaces.call(layout, ControlsState.HIDDEN, box, searchHeight, dashHeight, thumbnailsHeight, spacing);
            const workspaceBox = box.copy();
            const {y1: startY} = layout._workAreaBox;
            const top = startY + thumbnailsHeight + Math.round(spacing * (thumbnailsHeight > 0 ? 1.2 : 1));
            const bottom = Math.min(box.y2 - dashHeight - spacing, this._dockTop() - CAPTION_ROOM);
            workspaceBox.set_origin(0, top);
            workspaceBox.set_size(box.get_width(), Math.max(1, bottom - top));
            return workspaceBox;
        };

        // the app grid never slides; it fills the screen under the search field
        const origApps = layout._getAppDisplayBoxForState;
        layout._getAppDisplayBoxForState = (_state, box, _searchHeight, dashHeight, _workspacesBox, spacing) => {
            const {y1: startY} = layout._workAreaBox;
            const top = startY + (this._entryNat ?? 0) + spacing;
            const appBox = new Clutter.ActorBox();
            appBox.set_origin(0, top);
            const bottom = Math.min(box.y2 - dashHeight - spacing, this._dockTop() - spacing);
            appBox.set_size(box.get_width(), Math.max(1, bottom - top));
            return appBox;
        };

        // keep one desktop in view as Launchpad opens, not GNOME's strip of all of them
        const origFit = controls._getFitModeForState;
        controls._getFitModeForState = () => FitMode.SINGLE;

        this._restore.push(() => {
            layout._computeWorkspacesBoxForState = origWorkspaces;
            layout._getAppDisplayBoxForState = origApps;
            controls._getFitModeForState = origFit;
            delete layout._computeWorkspacesBoxForState;
            delete layout._getAppDisplayBoxForState;
            delete controls._getFitModeForState;
        });
    }

    // Dash to Dock floats over the overview's bottom edge without taking space from
    // it: keep windows (and their hover titles) above it. Relative to the monitor.
    _dockTop() {
        const monitor = Main.layoutManager.primaryMonitor;
        const dock = Main.uiGroup.get_children().find(a => a.name === 'dashtodockContainer');
        if (!monitor || !dock?.visible)
            return Infinity;
        const [, y] = dock.get_transformed_position();
        // a dock on the left or right (or hidden off-screen) leaves the bottom free
        if (dock.height > monitor.height / 2 || y >= monitor.y + monitor.height - 1)
            return Infinity;
        return y - monitor.y;
    }

    _forEachWorkspaceBackground(fn) {
        const walk = actor => {
            for (const child of actor.get_children()) {
                if (child instanceof WorkspaceBackground)
                    fn(child);
                else
                    walk(child);
            }
        };
        walk(this._workspaces);
    }

    _patchPrototypes() {
        const primary = () => Main.layoutManager.primaryIndex;

        // no rounded card on the main screen: our wallpaper shows through instead
        const origRadius = WorkspaceBackground.prototype._updateBorderRadius;
        WorkspaceBackground.prototype._updateBorderRadius = function (...args) {
            origRadius.apply(this, args);
            if (this._monitorIndex === primary())
                this.opacity = 0;
        };
        this._forEachWorkspaceBackground(bg => bg._updateBorderRadius());

        // the Spaces bar is always there, like macOS
        const origShow = ThumbnailsBox.prototype._updateShouldShow;
        ThumbnailsBox.prototype._updateShouldShow = function () {
            if (this._shouldShow === true)
                return;
            this._shouldShow = true;
            this.notify('should-show');
        };

        // no app icon under each window
        const origIcon = WindowPreview.prototype._updateIconScale;
        WindowPreview.prototype._updateIconScale = function (...args) {
            origIcon.apply(this, args);
            this._icon.visible = false;
        };

        this._restore.push(() => {
            WorkspaceBackground.prototype._updateBorderRadius = origRadius;
            ThumbnailsBox.prototype._updateShouldShow = origShow;
            WindowPreview.prototype._updateIconScale = origIcon;
        });
    }

    // Esc in Launchpad goes back to the desktop (GNOME goes to the window picker).
    // GNOME binds this handler each time the overview shows, so patching the
    // instance takes effect from the next time it opens.
    _patchKeys() {
        const search = this._search;
        const orig = search._onStageKeyPress;
        search._onStageKeyPress = function (actor, event) {
            if (event.get_key_symbol() === Clutter.KEY_Escape && Main.modalCount <= 1 &&
                !this._searchActive && this._showAppsButton.checked) {
                Main.overview.hide();
                return Clutter.EVENT_STOP;
            }
            return orig.call(this, actor, event);
        };
        this._restore.push(() => {
            delete search._onStageKeyPress;
        });
    }

    // a click on an empty part of Launchpad (not an icon, not a drag) closes it
    _onGridEvent(event) {
        const type = event.type();
        if (!Main.overview.visible || !this._appDisplay.mapped)
            return Clutter.EVENT_PROPAGATE;
        if (type === Clutter.EventType.BUTTON_PRESS) {
            this._press = event.get_button() === Clutter.BUTTON_PRIMARY ? event.get_coords() : null;
            return Clutter.EVENT_PROPAGATE;
        }
        if (type !== Clutter.EventType.BUTTON_RELEASE)
            return Clutter.EVENT_PROPAGATE;

        const press = this._press;
        this._press = null;
        if (!press || this._adjustment.value !== ControlsState.APP_GRID || this._search.searchActive)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        if (Math.hypot(x - press[0], y - press[1]) > 8)
            return Clutter.EVENT_PROPAGATE;
        // only inside the grid (not the dock or the top bar), and not over an app,
        // a folder, the page dots or arrows: leave those to them
        let a = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        for (; a && a !== this._appDisplay; a = a.get_parent()) {
            if (a instanceof St.Button)
                return Clutter.EVENT_PROPAGATE;
        }
        if (!a)
            return Clutter.EVENT_PROPAGATE;
        if (this._appDisplay._folderIcons?.some(f => f._dialog?.visible))
            return Clutter.EVENT_PROPAGATE;
        Main.overview.hide();
        return Clutter.EVENT_STOP;
    }
}
