// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style Notification Center and banners for GNOME Shell 50.
//
// Notification Center (click the clock): one column at the right edge, notifications
//   (GNOME groups them by app) above the calendar, events, clocks and weather. It
//   slides in from the edge; macos-glass-shell moves it (it sees _macosSlide).
// Banners: at the top right, sliding in from the edge and back out.
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MessageTray} from 'resource:///org/gnome/shell/ui/messageTray.js';

import * as Motion from './motion.js';

const CLASS = 'macos-notification-center';
const BANNER_IN = {response: 0.38, damping: 0.84};
const BANNER_OUT = {response: 0.26, damping: 1};
const DAY_GAP = 7;
const EDGE = 24; // past the banner's own width, so its shadow leaves too

export default class MacosNotificationsExtension extends Extension {
    enable() {
        const menu = Main.panel.statusArea.dateMenu.menu;
        this._menu = menu;
        this._list = Main.panel.statusArea.dateMenu._messageList;
        this._columns = this._list.get_parent();
        this._columns.orientation = Clutter.Orientation.VERTICAL;
        this._list.y_expand = false;
        this._list._clearButton.x_align = Clutter.ActorAlign.END;
        this._list._clearButton.visible = !this._list._placeholder.visible;
        this._list._placeholder._icon.hide();   // one line instead of a big bell
        this._list._scrollView.vscrollbar_policy = St.PolicyType.EXTERNAL;
        // the days fill the card
        this._grid = Main.panel.statusArea.dateMenu._calendar.layout_manager;
        this._grid.column_spacing = DAY_GAP;
        menu.box.add_style_class_name(CLASS);
        menu._boxPointer._macosSlide = true;

        this._alignment = Main.messageTray.bannerAlignment;
        Main.messageTray.bannerAlignment = Clutter.ActorAlign.END;
        Main.messageTray.add_style_class_name('macos-banners');
        this._patchBanners();
    }

    disable() {
        this._injections.clear();
        this._injections = null;
        const banner = Main.messageTray._banner;
        if (banner) {
            Motion.stop(banner);
            banner.translation_x = 0;
        }
        Main.messageTray.remove_style_class_name('macos-banners');
        Main.messageTray.bannerAlignment = this._alignment;

        this._menu.box.remove_style_class_name(CLASS);
        delete this._menu._boxPointer._macosSlide;
        this._columns.orientation = Clutter.Orientation.HORIZONTAL;
        this._list.y_expand = true;
        this._list._placeholder._icon.show();
        this._list._scrollView.vscrollbar_policy = St.PolicyType.AUTOMATIC;
        this._list._clearButton.x_align = Clutter.ActorAlign.START;
        this._grid.column_spacing = 0;
        this._menu = this._grid = this._list = this._columns = null;
    }

    // GNOME drops the banner's container from above and bounces it. Its transitions are
    // kept, because their end moves the tray to its next state, but they no longer
    // move or scale anything; the banner itself slides instead.
    _patchBanners() {
        this._injections = new InjectionManager();
        const proto = MessageTray.prototype;
        const still = (bin, name, value) => {
            const transition = bin.get_transition(name);
            if (transition) {
                transition.interval.initial = value;
                transition.interval.final = value;
            }
            bin[name.replace('-', '_')] = value;
        };

        this._injections.overrideMethod(proto, '_updateShowingNotification', original =>
            function (...args) {
                const banner = this._banner;
                original.apply(this, args);
                still(this._bannerBin, 'y', 0);
                still(this._bannerBin, 'scale-x', 1);
                still(this._bannerBin, 'scale-y', 1);
                if (!banner)
                    return;
                if (!banner._macosSlid) {
                    banner._macosSlid = true;
                    if (Motion.animationsEnabled() && !Motion.reducedMotion())
                        banner.translation_x = banner.get_preferred_width(-1)[1] + EDGE;
                }
                Motion.spring(banner, {translation_x: 0}, BANNER_IN);
            });

        this._injections.overrideMethod(proto, '_hideNotification', original =>
            function (animate) {
                const banner = this._banner;
                original.call(this, animate);
                if (!animate || !banner || this._banner !== banner)
                    return;
                still(this._bannerBin, 'y', 0);
                if (!Motion.reducedMotion())
                    Motion.spring(banner, {translation_x: banner.width + EDGE}, BANNER_OUT);
            });
    }
}
