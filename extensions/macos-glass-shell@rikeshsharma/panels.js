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
const SLIDE_IN = {response: 0.42, damping: 0.9};
const SLIDE_OUT = {response: 0.28, damping: 1};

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

const slideWidth = box => box.get_preferred_width(-1)[1] + 24;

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
                const [opacity, scale, shift] = [this.opacity, this.scale_x, this.translation_x];
                original.call(this, PopupAnimation.NONE, onComplete);
                if (turning) {
                    this.opacity = opacity;
                    this.set_scale(scale, scale);
                }
                if (this._macosSlide && !Motion.reducedMotion()) {
                    // Notification Center comes in from the edge of the screen
                    if (turning) {
                        this.translation_x = shift;
                    } else {
                        this.opacity = 0;
                        this.translation_x = slideWidth(this);
                    }
                    Motion.spring(this, {opacity: 255, translation_x: 0, scale: 1}, SLIDE_IN);
                    self._watchButtons(this);
                    return;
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
                const onDone = () => original.call(this, PopupAnimation.NONE, onComplete);
                if (this._macosSlide && !Motion.reducedMotion())
                    Motion.spring(this, {opacity: 0, translation_x: slideWidth(this)}, {...SLIDE_OUT, onDone});
                else
                    Motion.popOut(this, 0.94, {onDone});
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
