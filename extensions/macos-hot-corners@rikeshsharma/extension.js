// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style hot corners for GNOME Shell 50: move the pointer into a corner of the
// screen to run its action. All are off until chosen in "Hot Corners" (prefs.js).
//
// A corner with an action gets a 1px target; the others get nothing, so the menu bar's
// buttons keep their corner pixel. Nothing happens while a mouse button is held (that
// is a drag), over a full-screen window, or again until the pointer has left.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const AWAY = 6; // px from the corner that count as having left
const BUTTONS = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;

export default class MacosHotCornersExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._actors = [];
        this._waitId = 0;
        this._hidden = null;   // windows put away by "Desktop"
        this._settingsId = this._settings.connect('changed', () => this._build());
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => this._build());
        this._build();
    }

    disable() {
        this._settings.disconnect(this._settingsId);
        Main.layoutManager.disconnect(this._monitorsId);
        this._clear();
        if (this._waitId)
            GLib.source_remove(this._waitId);
        this._waitId = 0;
        this._hidden = null;
        this._settings = null;
    }

    _clear() {
        this._actors.forEach(a => a.destroy());
        this._actors = [];
    }

    _build() {
        this._clear();
        const {monitors} = Main.layoutManager;
        for (const monitor of monitors) {
            for (const corner of CORNERS) {
                if (this._settings.get_string(corner) === 'none')
                    continue;
                const right = corner.endsWith('right'), bottom = corner.startsWith('bottom');
                const x = right ? monitor.x + monitor.width - 1 : monitor.x;
                const y = bottom ? monitor.y + monitor.height - 1 : monitor.y;
                // where another display goes on, the pointer just passes through
                const beyondX = right ? x + 1 : x - 1, beyondY = bottom ? y + 1 : y - 1;
                if (monitors.some(m => m !== monitor &&
                    [[beyondX, y], [x, beyondY]].some(([px, py]) =>
                        px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height)))
                    continue;
                const actor = new Clutter.Actor({name: `macos-hot-corner-${corner}`, reactive: true, x, y, width: 1, height: 1});
                actor.connect('enter-event', () => {
                    this._arrive(corner, monitor, x, y);
                    return Clutter.EVENT_PROPAGATE;
                });
                Main.layoutManager.addTopChrome(actor);
                this._actors.push(actor);
            }
        }
    }

    // Opening an overview or a menu makes the shell send "enter" again while the pointer
    // sits still in the corner. So look where it is until it has really left.
    _arrive(corner, monitor, x, y) {
        if (this._waitId)
            return;
        this._waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            const [px, py] = global.get_pointer();
            if (Math.abs(px - x) <= AWAY && Math.abs(py - y) <= AWAY)
                return GLib.SOURCE_CONTINUE;
            this._waitId = 0;
            return GLib.SOURCE_REMOVE;
        });
        this._enter(corner, monitor);
    }

    _enter(corner, monitor) {
        const [, , mods] = global.get_pointer();
        if (mods & BUTTONS || monitor.inFullscreen || Main.modalCount > 0 && !Main.overview.visible)
            return;
        const {statusArea} = Main.panel;
        switch (this._settings.get_string(corner)) {
        case 'mission-control': Main.overview.toggle(); break;
        case 'launchpad':
            if (Main.overview.visible)
                Main.overview.hide();
            else
                Main.overview.showApps();
            break;
        case 'notification-center': statusArea.dateMenu.menu.toggle(); break;
        case 'control-center': statusArea.quickSettings.menu.toggle(); break;
        case 'desktop': this._toggleDesktop(); break;
        case 'spotlight': this._spotlight(); break;
        case 'lock-screen': Main.screenShield?.lock(true); break;
        }
    }

    // Minimize every window here; once more brings back those that are still away.
    _toggleDesktop() {
        const workspace = global.workspace_manager.get_active_workspace();
        const open = workspace.list_windows().filter(w =>
            !w.minimized && !w.skip_taskbar && w.can_minimize() && w.get_window_type() !== Meta.WindowType.DESKTOP);
        if (open.length) {
            this._hidden = open;
            open.forEach(w => w.minimize());
        } else {
            const alive = new Set(workspace.list_windows());
            this._hidden?.filter(w => alive.has(w) && w.minimized).forEach(w => w.unminimize());
            this._hidden = null;
        }
    }

    _spotlight() {
        const uuid = this.uuid.replace('macos-hot-corners', 'macos-spotlight');
        Main.extensionManager.lookup(uuid)?.stateObj?._panel?.toggle();
    }
}
