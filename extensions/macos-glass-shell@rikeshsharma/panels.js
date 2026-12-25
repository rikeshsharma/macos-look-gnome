// SPDX-License-Identifier: GPL-2.0-or-later
// Motion for menus and buttons: every menu grows out of what was clicked and shrinks
// back into it, and Control Center buttons give under the pointer.
import St from 'gi://St';
import {BoxPointer, PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Motion from './motion.js';

const MENU_SCALE = 0.88;
const PRESSED = 0.95;

// Scale around the point of the menu nearest the middle of what opened it.
function setPivot(box) {
    const source = box._sourceActor;
    if (!source?.get_stage() || box.width < 1 || box.height < 1)
        return;
    const [sx, sy] = source.get_transformed_position();
    const [sw, sh] = source.get_transformed_size();
    const at = (pos, size, start, length) =>
        Math.max(0, Math.min(1, (pos + size / 2 - start) / length));
    const [px, py] = box.get_parent().get_transformed_position();
    const fx = at(sx, sw, px + box.x, box.width), fy = at(sy, sh, py + box.y, box.height);
    switch (box._arrowSide) {
    case St.Side.TOP: box.set_pivot_point(fx, 0); break;
    case St.Side.BOTTOM: box.set_pivot_point(fx, 1); break;
    case St.Side.LEFT: box.set_pivot_point(0, fy); break;
    default: box.set_pivot_point(1, fy);
    }
}

export class PanelMotion {
    constructor() {
        this._buttons = new Map();   // St.Button -> signal ids
        this._injections = new InjectionManager();
        const self = this;

        this._injections.overrideMethod(BoxPointer.prototype, 'open', original =>
            function (animate, onComplete) {
                if (!(animate & PopupAnimation.FULL) || !Motion.animationsEnabled()) {
                    Motion.stop(this);
                    this.set_scale(1, 1);
                    original.call(this, animate, onComplete);
                    return;
                }
                // Reopened while closing: carry on from where it is.
                const turning = Motion.isMoving(this);
                const [opacity, scale] = [this.opacity, this.scale_x];
                original.call(this, PopupAnimation.NONE, onComplete);
                if (turning) {
                    this.opacity = opacity;
                    this.set_scale(scale, scale);
                }
                Motion.popIn(this, MENU_SCALE);
                setPivot(this);
                // the first time, the menu has no size until it has been laid out
                const id = this.connect('notify::allocation', () => {
                    this.disconnect(id);
                    setPivot(this);
                });
                self._watchButtons(this);
            });

        this._injections.overrideMethod(BoxPointer.prototype, 'close', original =>
            function (animate, onComplete) {
                if (!this.visible || !(animate & PopupAnimation.FULL) || !Motion.animationsEnabled()) {
                    Motion.stop(this);
                    original.call(this, animate, onComplete);
                    return;
                }
                this._muteInput = true;
                this._muteKeys = true;
                this.remove_all_transitions();
                Motion.popOut(this, 0.94, {
                    onDone: () => original.call(this, PopupAnimation.NONE, onComplete),
                });
            });
    }

    // Press feedback for the buttons of Control Center and Notification Center.
    _watchButtons(box) {
        if (![Main.panel.statusArea.quickSettings?.menu, Main.panel.statusArea.dateMenu?.menu]
            .some(m => m?._boxPointer === box))
            return;
        const visit = actor => {
            if (actor instanceof St.Button && !this._buttons.has(actor) &&
                /quick-toggle|icon-button|clear-button|power-item/.test(actor.style_class ?? ''))
                this._watch(actor);
            actor.get_children().forEach(visit);
        };
        visit(box.bin);
    }

    _watch(button) {
        // A toggle with an arrow is two buttons in one tile: move the whole tile.
        const tile = /quick-toggle/.test(button.get_parent()?.style_class ?? '')
            ? button.get_parent() : button;
        const ids = [
            button.connect('notify::pressed', () => {
                if (Motion.reducedMotion())
                    return;
                tile.set_pivot_point(0.5, 0.5);
                Motion.spring(tile, {scale: button.pressed ? PRESSED : 1},
                    button.pressed ? Motion.PRESS : Motion.RELEASE);
            }),
            button.connect('destroy', () => this._buttons.delete(button)),
        ];
        this._buttons.set(button, {ids, tile});
    }

    destroy() {
        this._injections.clear();
        for (const [button, {ids, tile}] of this._buttons) {
            ids.forEach(id => button.disconnect(id));
            Motion.stop(tile);
            tile.set_scale(1, 1);
        }
        this._buttons.clear();
    }
}
