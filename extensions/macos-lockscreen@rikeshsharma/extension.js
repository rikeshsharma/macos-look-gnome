// SPDX-License-Identifier: GPL-2.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import {UnlockDialog} from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import {LoginDialog} from 'resource:///org/gnome/shell/gdm/loginDialog.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// macOS shows the wallpaper as-is on the lock screen: no blur, no dimming.
const BLUR_RADIUS = 0;
const BLUR_BRIGHTNESS = 1.0;

// Vertical placement, as a share of the monitor height (measured from
// the macOS Tahoe lock screen).
const CLOCK_TOP = 0.075;    // top of the date line
const ENTRY_TOP = 0.865;    // top of the password pill
const USERLIST_TOP = 0.76;  // top of the row of users on the login screen
const NAME_GAP = 10;        // px between the user's name and the pill
const NOTIF_GAP = 28;       // px between the clock and notifications

const PLACEHOLDER = 'Enter Password';

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

// Short date above a large time, updated on the minute.
function createClock() {
    const clock = new St.BoxLayout({
        style_class: 'macos-lock-clock',
        orientation: Clutter.Orientation.VERTICAL,
    });
    const date = new St.Label({
        style_class: 'macos-lock-date',
        x_align: Clutter.ActorAlign.CENTER,
    });
    const time = new St.Label({
        style_class: 'macos-lock-time',
        x_align: Clutter.ActorAlign.CENTER,
    });
    clock.add_child(date);
    clock.add_child(time);

    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const update = () => {
        const now = GLib.DateTime.new_now_local();
        const twelveHour = interfaceSettings.get_string('clock-format') === '12h';
        date.text = now.format('%a %b %-d');
        time.text = now.format(twelveHour ? '%-l:%M' : '%H:%M');
    };
    update();
    interfaceSettings.connectObject('changed::clock-format', update, clock);

    let timerId = 0;
    const schedule = () => {
        const now = GLib.DateTime.new_now_local();
        const ms = (60 - now.get_second()) * 1000 - Math.floor(now.get_microsecond() / 1000);
        timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(ms, 50), () => {
            update();
            schedule();
            return GLib.SOURCE_REMOVE;
        });
    };
    schedule();
    clock.connect('destroy', () => {
        if (timerId)
            GLib.source_remove(timerId);
        timerId = 0;
    });

    return clock;
}

// Changes shared by the lock and login prompts.
function macifyPromptCommon(prompt) {
    prompt._mainBox.x_align = Clutter.ActorAlign.CENTER;

    const origSetQuestion = prompt.setQuestion.bind(prompt);
    prompt.setQuestion = question => {
        origSetQuestion(/^password$/i.test(question ?? '') ? PLACEHOLDER : question);
    };
}

// ---------------------------------------------------------------------------
// Lock screen
// ---------------------------------------------------------------------------

// Lays out the whole lock screen: clock at the top, notifications under
// it, avatar + name + password pill near the bottom.
const MacLockLayout = GObject.registerClass(
class MacLockLayout extends Clutter.LayoutManager {
    _init(dialog) {
        super._init();
        this._dialog = dialog;
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        const d = this._dialog;
        const [w, h] = box.get_size();
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);

        const nat = actor => {
            const [, , nw, nh] = actor.get_preferred_size();
            return [Math.min(nw, w), nh];
        };
        const place = (actor, x, y, aw, ah) => {
            const b = new Clutter.ActorBox();
            b.set_origin(Math.round(x), Math.round(y));
            b.set_size(Math.round(aw), Math.round(ah));
            actor.allocate(b);
        };

        // Clock
        const [cw, ch] = nat(d._macClock);
        const clockY = h * CLOCK_TOP;
        place(d._macClock, (w - cw) / 2, clockY, cw, ch);

        // Password pill: the placeholder and the real prompt share a spot,
        // so switching between them does not move anything.
        const entryY = h * ENTRY_TOP;
        const [pw, ph] = nat(d._macPlaceholder);
        place(d._macPlaceholder, (w - pw) / 2, entryY, pw, ph);

        const [sw, sh] = nat(d._stack);
        place(d._stack, (w - sw) / 2, entryY, sw, Math.min(sh, h - entryY));

        // Avatar + name sit right above the pill
        const [uw, uh] = nat(d._macUser);
        const userY = entryY - NAME_GAP * scaleFactor - uh;
        place(d._macUser, (w - uw) / 2, userY, uw, uh);

        // Notifications go under the clock, as on macOS
        const notifications = d._notificationsBox;
        const [nw, nh] = nat(notifications);
        const notifY = clockY + ch + NOTIF_GAP * scaleFactor;
        const notifMax = Math.max(0, userY - NOTIF_GAP * scaleFactor - notifY);
        place(notifications, (w - nw) / 2, notifY, nw, Math.min(nh, notifMax));

        // Switch User / Login Options stay in the bottom corner
        const buttons = d._menuButtons;
        if (buttons.visible) {
            const [bw, bh] = nat(buttons);
            const rtl = buttons.get_text_direction() === Clutter.TextDirection.RTL;
            place(buttons, rtl ? 0 : w - bw, h - bh, bw, bh);
        }
    }
});

function macifyUnlockDialog(dialog) {
    const mainBox = dialog._stack.get_parent();
    dialog.add_style_class_name('macos-lock');

    const clock = createClock();

    // Avatar + name, always visible
    const userBox = new St.BoxLayout({
        style_class: 'macos-lock-user',
        orientation: Clutter.Orientation.VERTICAL,
    });
    const avatar = new Avatar(dialog._user, {styleClass: 'user-icon macos-lock-avatar'});
    avatar.x_align = Clutter.ActorAlign.CENTER;
    const name = new St.Label({
        style_class: 'macos-lock-name',
        x_align: Clutter.ActorAlign.CENTER,
    });
    userBox.add_child(avatar);
    userBox.add_child(name);
    const updateUser = () => {
        avatar.update();
        const user = dialog._user;
        name.text = (user.is_loaded && user.get_real_name()) || user.get_user_name() || GLib.get_user_name();
    };
    updateUser();
    dialog._user.connectObject(
        'notify::is-loaded', updateUser,
        'changed', updateUser, userBox);

    // Static "Enter Password" pill shown until the real prompt fades in
    const placeholder = new St.Label({
        style_class: 'macos-lock-placeholder',
        text: PLACEHOLDER,
    });

    mainBox.add_child(clock);
    mainBox.add_child(userBox);
    mainBox.add_child(placeholder);
    dialog._macClock = clock;
    dialog._macUser = userBox;
    dialog._macPlaceholder = placeholder;

    mainBox.layout_manager = new MacLockLayout(dialog);

    if (dialog._authPrompt)
        macifyUnlockPrompt(dialog._authPrompt);
    dialog._setTransitionProgress(dialog._adjustment.value);
}

// Strip GNOME's prompt down to the bare password pill: the avatar and name
// are drawn by us, and the empty cancel/spinner slots would push the pill
// off-centre.
function macifyUnlockPrompt(prompt) {
    if (!prompt || prompt._macified)
        return;
    prompt._macified = true;
    macifyPromptCommon(prompt);

    prompt._userWell.hide();
    prompt.cancelButton.hide();

    // Let the spinner sit just right of the pill instead of taking space
    const well = prompt._defaultButtonWell;
    well.clear_constraints();
    well.set_width(0);
    well.translation_x = 18 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
}

// ---------------------------------------------------------------------------
// Login screen (GDM)
// ---------------------------------------------------------------------------

// Places the clock at the top centre of the monitor, exactly where the
// lock screen puts it.
const ClockLayerLayout = GObject.registerClass(
class ClockLayerLayout extends Clutter.LayoutManager {
    _init(clock) {
        super._init();
        this._clock = clock;
    }

    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(container, box) {
        const [w, h] = box.get_size();
        const [, , cw, ch] = this._clock.get_preferred_size();
        const width = Math.min(cw, w);
        const b = new Clutter.ActorBox();
        b.set_origin(Math.round((w - width) / 2), Math.round(h * CLOCK_TOP));
        b.set_size(width, ch);
        this._clock.allocate(b);
    }
});

function macifyLoginDialog(dialog) {
    dialog.add_style_class_name('macos-lock');
    dialog.add_style_class_name('macos-login');
    dialog._macLogin = true;

    // No distro logo at the bottom
    dialog._logoBin.hide();

    // Clock in its own layer above the dialog. The dialog lays out its
    // children by hand, so it cannot hold extra actors itself.
    const clock = createClock();
    const layer = new St.Widget({
        layout_manager: new ClockLayerLayout(clock),
        style_class: 'macos-lock',
    });
    layer.add_constraint(new Layout.MonitorConstraint({primary: true}));
    layer.add_child(clock);
    dialog.get_parent().insert_child_above(layer, dialog);

    dialog.bind_property('visible', layer, 'visible', GObject.BindingFlags.SYNC_CREATE);
    dialog.bind_property('opacity', layer, 'opacity', GObject.BindingFlags.SYNC_CREATE);
    dialog.connect('destroy', () => layer.destroy());

    // Users in a centred row, avatar above name, like macOS
    const list = dialog._userList;
    list._box.orientation = Clutter.Orientation.HORIZONTAL;
    list._box.y_align = Clutter.ActorAlign.START;
    list.set_policy(St.PolicyType.AUTOMATIC, St.PolicyType.NEVER);
    list.x_align = Clutter.ActorAlign.CENTER;
    for (const item of list._items.values())
        macifyUserListItem(item);
    list.connectObject('item-added', (_list, item) => macifyUserListItem(item), dialog);

    dialog._notListedButton.x_align = Clutter.ActorAlign.CENTER;

    macifyPromptCommon(dialog._authPrompt);
    // Mirror the back button's gap on the right so the pill stays centred
    dialog._authPrompt._defaultButtonWell.set_style('margin-left: 8px;');
}

function macifyUserListItem(item) {
    const widget = item._userWidget;
    widget.orientation = Clutter.Orientation.VERTICAL;
    widget.remove_style_class_name('horizontal');
    widget.add_style_class_name('vertical');
    widget.x_align = Clutter.ActorAlign.CENTER;
    widget._label.x_align = Clutter.ActorAlign.CENTER;
    item.set({x_expand: false, y_align: Clutter.ActorAlign.START});
}

// Distance from the top of the login prompt to the top of its password pill
function loginEntryOffset(prompt, forWidth) {
    const node = prompt.get_theme_node();
    let offset = node.get_padding(St.Side.TOP);
    if (prompt._userWell.visible) {
        const [, natHeight] = prompt._userWell.get_preferred_height(forWidth);
        offset += natHeight + node.get_length('spacing');
    }
    return offset;
}

// ---------------------------------------------------------------------------

export default class MacLockscreen extends Extension {
    enable() {
        this._patchUnlockDialog();
        this._patchLoginDialog();

        // GDM may have built its login dialog before extensions loaded
        const existing = Main.screenShield?._dialog;
        if (existing instanceof LoginDialog && !existing._macLogin) {
            try {
                macifyLoginDialog(existing);
                existing.queue_relayout();
            } catch (e) {
                console.error(`macos-lockscreen (login): ${e}\n${e.stack}`);
            }
        }

        // The big clock replaces the menu bar clock while locked / at login
        this._dateMenuHidden = false;
        Main.sessionMode.connectObject('updated', () => this._syncPanel(), this);
        this._syncPanel();
    }

    _patchUnlockDialog() {
        const proto = UnlockDialog.prototype;
        const orig = this._origUnlock = {
            _init: proto._init,
            _setTransitionProgress: proto._setTransitionProgress,
            _updateBackgroundEffects: proto._updateBackgroundEffects,
            _ensureAuthPrompt: proto._ensureAuthPrompt,
        };

        proto._init = function (...args) {
            orig._init.apply(this, args);
            try {
                macifyUnlockDialog(this);
            } catch (e) {
                console.error(`macos-lockscreen: ${e}\n${e.stack}`);
            }
        };

        proto._ensureAuthPrompt = function () {
            orig._ensureAuthPrompt.call(this);
            if (this._macClock)
                macifyUnlockPrompt(this._authPrompt);
        };

        proto._setTransitionProgress = function (progress) {
            orig._setTransitionProgress.call(this, progress);
            if (!this._macClock)
                return;

            // GNOME's own clock is replaced by ours
            this._clock.opacity = 0;

            // Plain cross-fade between the placeholder and the real field,
            // without GNOME's zoom and slide
            this._promptBox.set({scale_x: 1, scale_y: 1, translation_y: 0});
            this._macPlaceholder.set({
                visible: progress < 1,
                opacity: 255 * (1 - progress),
            });
        };

        proto._updateBackgroundEffects = function () {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            for (const widget of this._backgroundGroup) {
                widget.get_effect('blur')?.set({
                    brightness: BLUR_BRIGHTNESS,
                    radius: BLUR_RADIUS * scale,
                });
            }
        };
    }

    _patchLoginDialog() {
        const proto = LoginDialog.prototype;
        const orig = this._origLogin = {
            _init: proto._init,
            _getCenterActorAllocation: proto._getCenterActorAllocation,
        };

        proto._init = function (...args) {
            orig._init.apply(this, args);
            try {
                macifyLoginDialog(this);
            } catch (e) {
                console.error(`macos-lockscreen (login): ${e}\n${e.stack}`);
            }
        };

        // GNOME centres the prompt and the user list on screen; move them
        // to the bottom instead.
        proto._getCenterActorAllocation = function (dialogBox, actor) {
            const box = orig._getCenterActorAllocation.call(this, dialogBox, actor);
            if (!this._macLogin)
                return box;

            try {
                const h = dialogBox.y2 - dialogBox.y1;
                const height = box.y2 - box.y1;
                let y1;

                if (actor === this._authPrompt) {
                    y1 = dialogBox.y1 + h * ENTRY_TOP - loginEntryOffset(actor, box.x2 - box.x1);
                } else if (actor === this._userSelectionBox) {
                    y1 = dialogBox.y1 + h * USERLIST_TOP;
                } else {
                    return box;
                }
                y1 = Math.round(Math.max(dialogBox.y1, Math.min(y1, dialogBox.y2 - height)));

                // When there is no banner, GNOME later grows the user list
                // by the same amount up and down; pre-shift so the row of
                // users still starts at y1.
                if (actor === this._userSelectionBox && !this._bannerView.visible) {
                    const logoHeight = this._logoBin.visible
                        ? this._logoBin.get_preferred_size()[3] : 0;
                    const leftOver = h - height - logoHeight;
                    if (leftOver > 0)
                        y1 += Math.floor(leftOver / 2);
                }

                box.y1 = y1;
                box.y2 = y1 + height;
            } catch (e) {
                console.error(`macos-lockscreen (login layout): ${e}`);
            }
            return box;
        };
    }

    _syncPanel() {
        const dateMenu = Main.panel?.statusArea?.dateMenu;
        if (!dateMenu)
            return;
        if (Main.sessionMode.isLocked || Main.sessionMode.isGreeter) {
            dateMenu.container.hide();
            this._dateMenuHidden = true;
        } else if (this._dateMenuHidden) {
            dateMenu.container.show();
            this._dateMenuHidden = false;
        }
    }

    disable() {
        // Runs when the extension is turned off (not when locking: we stay
        // enabled in the unlock-dialog session mode)
        Main.sessionMode.disconnectObject(this);
        if (this._dateMenuHidden)
            Main.panel.statusArea.dateMenu?.container.show();
        this._dateMenuHidden = false;

        Object.assign(UnlockDialog.prototype, this._origUnlock);
        Object.assign(LoginDialog.prototype, this._origLogin);
        this._origUnlock = null;
        this._origLogin = null;
    }
}
