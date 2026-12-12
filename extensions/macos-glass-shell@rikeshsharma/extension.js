// SPDX-License-Identifier: GPL-2.0-or-later
// Most styling lives in stylesheet.css, which GNOME Shell loads while this is enabled.
//
// The one thing CSS can't do is the dock's floating shadow: Dash to Dock clips its
// slide container to a rectangle (docking.js set_clip), so a box-shadow on
// .dash-background is cut into a visible box. Instead, each dock gets a separate
// shadow layer placed right below its container in uiGroup, outside that clip.
// The layer is drawn with cairo (Gaussian falloff) and the dock's own shape is
// cut out of it, so the shadow never darkens the translucent glass.
// Shadow values come from the .macos-dock-shadow rule in stylesheet.css.
//
// DockMagnifier adds macOS dock magnification: icons near the pointer grow from
// their base along a cosine bell, lift a little, push their neighbours apart, and
// the glass shelf widens to fit. It only sets transforms (scale/translation), so
// Dash to Dock's layout, struts and intellihide never change. While magnified,
// the two clips that would cut raised icons off (the slide container's set_clip
// and the scroll view's clip-to-view) are widened, then restored exactly.
// Tuning lives in stylesheet.css on .dash-background (-macos-magnify-*).

import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const DOCK_NAME = 'dashtodockContainer';

// Abramowitz & Stegun 7.1.26, max error 1.5e-7
function erfc(x) {
    const z = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * z);
    const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 +
        t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z);
    return x >= 0 ? y : 2 - y;
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

class DockShadow {
    constructor(container) {
        this._container = container;
        this._shape = null; // what the drawing was made for
        this._pos = null;

        this._area = new St.DrawingArea({
            style_class: 'macos-dock-shadow',
            reactive: false,
            visible: false,
        });
        this._area.connect('repaint', () => this._repaint());
        this._area.connect('style-changed', () => {
            this._shape = null;
        });

        this._destroyId = container.connect('destroy', () => this.destroy());
    }

    get container() {
        return this._container;
    }

    _style() {
        const node = this._area.get_theme_node();
        const len = (name, fallback) => {
            const [found, v] = node.lookup_length(name, false);
            return found ? v : fallback;
        };
        const [hasColor, color] = node.lookup_color('-shadow-color', false);
        return {
            x: len('-shadow-offset-x', 0),
            y: len('-shadow-offset-y', 10),
            blur: Math.max(1, len('-shadow-blur', 24)),
            color: hasColor ? color : {red: 0, green: 0, blue: 0, alpha: 90},
        };
    }

    // Called once per frame, before layout.
    update() {
        const container = this._container;
        const bg = container.dash?._background;
        const parent = container.get_parent();
        if (!bg || !parent) {
            this._area.hide();
            return;
        }

        // Keep the layer directly below the dock, even if chrome gets restacked.
        if (this._area.get_parent() !== parent) {
            this._area.get_parent()?.remove_child(this._area);
            parent.insert_child_below(this._area, container);
        } else if (container.get_previous_sibling() !== this._area) {
            parent.set_child_below_sibling(this._area, container);
        }

        const slideX = container._slider?.slideX ?? 1;
        const opacity = bg.is_mapped() ? bg.get_paint_opacity() * slideX : 0;
        if (opacity < 1 || bg.width <= 0 || bg.height <= 0) {
            this._area.hide();
            return;
        }

        const style = this._style();
        // sigma = blur / 2, and the falloff reaches 3 sigma past the edge
        const margin = Math.ceil(1.5 * style.blur + Math.max(Math.abs(style.x), Math.abs(style.y))) + 1;
        // Unscaled shelf geometry: the magnifier widens the shelf with scale_x, and the
        // layer mirrors that scale instead of being redrawn every frame.
        const [px, py] = parent.get_transformed_position();
        const [dx, dy] = bg.get_parent().get_transformed_position();
        const [bx, by] = [dx + bg.x, dy + bg.y];
        const [bw, bh] = [bg.width, bg.height];
        const node = bg.get_theme_node();
        const radius = Math.max(
            node.get_border_radius(St.Corner.TOPLEFT),
            node.get_border_radius(St.Corner.BOTTOMLEFT));

        const shape = [Math.round(bw), Math.round(bh), radius, margin,
            style.x, style.y, style.blur,
            style.color.red, style.color.green, style.color.blue, style.color.alpha].join();
        if (shape !== this._shape) {
            this._shape = shape;
            this._geom = {bw: Math.round(bw), bh: Math.round(bh), radius, margin, style};
            this._area.set_size(this._geom.bw + 2 * margin, this._geom.bh + 2 * margin);
            this._area.queue_repaint();
        }

        const x = Math.round(bx - px) - margin;
        const y = Math.round(by - py) - margin;
        if (this._area.x !== x || this._area.y !== y)
            this._area.set_position(x, y);

        this._area.set_pivot_point(0.5, 0.5);
        if (this._area.scale_x !== bg.scale_x || this._area.scale_y !== bg.scale_y)
            this._area.set_scale(bg.scale_x, bg.scale_y);

        const op = Math.round(opacity);
        if (this._area.opacity !== op)
            this._area.opacity = op;
        this._area.show();
    }

    _repaint() {
        const cr = this._area.get_context();
        const g = this._geom;
        if (g) {
            const {bw, bh, radius, margin, style} = g;
            const sigma = style.blur / 2;
            const {red, green, blue, alpha} = style.color;
            const sx = margin + style.x;
            const sy = margin + style.y;

            cr.setOperator(Cairo.Operator.SOURCE);
            // Concentric rounded rects from the outside in; each one overwrites the
            // previous with the Gaussian coverage at that distance from the edge.
            const inner = -Math.min(3 * sigma, Math.min(bw, bh) / 2 - 1);
            for (let d = Math.ceil(3 * sigma); d >= inner; d -= 1) {
                const a = (alpha / 255) * 0.5 * erfc(d / (sigma * Math.SQRT2));
                cr.setSourceRGBA(red / 255, green / 255, blue / 255, a);
                roundedRect(cr, sx - d, sy - d, bw + 2 * d, bh + 2 * d, radius + d);
                cr.fill();
            }

            // Cut the dock out so the glass stays clear.
            cr.setOperator(Cairo.Operator.CLEAR);
            roundedRect(cr, margin, margin, bw, bh, radius);
            cr.fill();
        }
        cr.$dispose();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._container.disconnect(this._destroyId);
        this._area.destroy();
        this.onDestroy?.();
    }
}

const EPS = 0.001;

class DockMagnifier {
    constructor(container) {
        this._c = container;
        this._box = container._box; // DTD's hover-tracked box; its clip is set by the slider
        this._amp = 0; // 0 = rest, 1 = fully magnified
        this._axisPos = 0; // smoothed pointer position along the dock axis
        this._last = 0;
        this._touched = new Set(); // [actor, kind]
        this._expanded = false;
        this._dragging = false;

        this._dtdClip = this._box.has_clip ? this._box.get_clip() : null;
        this._ourClip = null;

        this._timeline = new Clutter.Timeline({actor: container, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this._frame());

        this._ids = [
            [this._box, this._box.connect('notify::hover', () => this._box.hover && this._start())],
            [this._box, this._box.connect('notify::clip-rect', () => this._onClipChanged())],
            ...['item-drag-begin', 'item-drag-end', 'item-drag-cancelled'].map(sig =>
                [Main.overview, Main.overview.connect(sig, () => {
                    this._dragging = sig === 'item-drag-begin';
                    this._start();
                })]),
        ];
    }

    get _side() {
        return this._c._position ?? St.Side.BOTTOM;
    }

    _config(bg) {
        const node = bg.get_theme_node();
        const num = (name, fallback) => {
            const [found, v] = node.lookup_double(name, false);
            return found ? v : fallback;
        };
        const [hasLift, lift] = node.lookup_length('-macos-magnify-lift', false);
        return {
            scale: Math.max(1, num('-macos-magnify-scale', 1.45)),
            range: Math.max(0.5, num('-macos-magnify-range', 2.5)),
            lift: hasLift ? lift : 6,
        };
    }

    _start() {
        if (!this._timeline.is_playing()) {
            this._last = 0;
            this._timeline.start();
        }
    }

    // Every dock item with its icon (null for separators), in on-screen order.
    _items(dash, horizontal) {
        const containers = dash._box.get_children().filter(a => a.visible);
        if (dash._showAppsIcon?.visible)
            containers.push(dash._showAppsIcon);
        return containers.map(item => {
            const icon = item === dash._showAppsIcon ? item.icon : item.child?.icon;
            const [x, y] = item.get_transformed_position();
            const base = horizontal
                ? x - item.translation_x + item.width / 2
                : y - item.translation_y + item.height / 2;
            const size = icon instanceof St.Widget ? (horizontal ? icon.width : icon.height) : 0;
            return {item, icon: icon instanceof St.Widget ? icon : null, base, size};
        }).sort((a, b) => a.base - b.base);
    }

    _menuOpen(items) {
        return items.some(({item}) => item.child?._menu?.isOpen || item.child?.menu?.isOpen);
    }

    _frame() {
        const now = GLib.get_monotonic_time();
        const dt = this._last ? Math.min(0.05, (now - this._last) / 1e6) : 1 / 60;
        this._last = now;

        const dash = this._c.dash;
        const bg = dash?._background;
        if (!bg || !bg.is_mapped() || !dash._box) {
            this._reset();
            return;
        }

        const side = this._side;
        const horizontal = side === St.Side.TOP || side === St.Side.BOTTOM;
        const cfg = this._config(bg);
        const items = this._items(dash, horizontal);
        if (this._menuOpen(items))
            return; // hold the current pose while a context menu is open

        const iconSize = dash.iconSize || 48;
        const maxRaise = iconSize * (cfg.scale - 1) + cfg.lift;

        // Is the pointer over the shelf, or over the space the raised icons occupy?
        const [ptrX, ptrY] = global.get_pointer();
        const [dx, dy] = bg.get_parent().get_transformed_position();
        let x1 = dx + bg.x, y1 = dy + bg.y, x2 = x1 + bg.width, y2 = y1 + bg.height;
        const grow = (bg.scale_x - 1) * bg.width / 2 + (bg.scale_y - 1) * bg.height / 2;
        const raise = maxRaise * this._amp;
        if (horizontal) {
            x1 -= grow; x2 += grow;
            if (side === St.Side.BOTTOM) { y1 -= raise; y2 = Infinity; } else { y1 = -Infinity; y2 += raise; }
        } else {
            y1 -= grow; y2 += grow;
            if (side === St.Side.RIGHT) { x1 -= raise; x2 = Infinity; } else { x1 = -Infinity; x2 += raise; }
        }
        const slideX = this._c._slider?.slideX ?? 1;
        const active = !this._dragging && slideX > 1 - EPS &&
            ptrX >= x1 && ptrX <= x2 && ptrY >= y1 && ptrY <= y2;

        const ptrAxis = horizontal ? ptrX : ptrY;
        if (this._amp < EPS)
            this._axisPos = ptrAxis;
        else
            this._axisPos += (ptrAxis - this._axisPos) * (1 - Math.exp(-dt / 0.025));
        this._amp += ((active ? 1 : 0) - this._amp) * (1 - Math.exp(-dt / 0.07));

        if (!active && this._amp < EPS) {
            this._reset();
            return;
        }

        // Cosine bell over `range` icons on each side of the pointer.
        const span = iconSize * cfg.range;
        for (const it of items) {
            const d = (it.base - this._axisPos) / span;
            it.f = it.icon && Math.abs(d) < 1 ? (1 + Math.cos(Math.PI * d)) / 2 : 0;
            it.s = 1 + (cfg.scale - 1) * it.f * this._amp;
            it.extra = it.size * (it.s - 1);
        }
        const total = items.reduce((sum, it) => sum + it.extra, 0);

        // Grow away from the screen edge, keep the running dot where it is.
        const pivot = {
            [St.Side.BOTTOM]: [0.5, 1], [St.Side.TOP]: [0.5, 0],
            [St.Side.LEFT]: [0, 0.5], [St.Side.RIGHT]: [1, 0.5],
        }[side];
        const away = side === St.Side.BOTTOM || side === St.Side.RIGHT ? -1 : 1;

        let before = 0;
        for (const it of items) {
            const shift = (before - (total - before - it.extra)) / 2;
            before += it.extra;
            this._set(it.item, 'item', horizontal ? {translation_x: shift} : {translation_y: shift});
            if (it.icon) {
                it.icon.set_pivot_point(...pivot);
                const lift = away * cfg.lift * it.f * this._amp;
                this._set(it.icon, 'icon', {
                    scale_x: it.s, scale_y: it.s,
                    ...horizontal ? {translation_y: lift} : {translation_x: lift},
                });
            }
            this._placeLabel(it, horizontal, side, cfg, shift);
        }

        // Widen the glass shelf (and Blur my Shell's blur behind it) to fit.
        const length = horizontal ? bg.width : bg.height;
        const stretch = length > 0 ? (length + total) / length : 1;
        bg.set_pivot_point(0.5, 0.5);
        this._set(bg, 'bg', horizontal ? {scale_x: stretch} : {scale_y: stretch});
        for (const blur of this._blurWidgets(dash, bg)) {
            blur.set_pivot_point(0.5, 0.5);
            this._set(blur, 'bg', horizontal ? {scale_x: stretch} : {scale_y: stretch});
        }

        this._expandClips(maxRaise + iconSize * (cfg.scale - 1) * cfg.range + 24);
    }

    _blurWidgets(dash, bg) {
        const out = [];
        for (const group of dash.get_children()) {
            if (group.get_name() !== 'bms-dash-backgroundgroup')
                continue;
            // only the dynamic blur is a widget the size of the shelf
            for (const w of group.get_children()) {
                if (Math.abs(w.width - bg.width) < 2 && Math.abs(w.height - bg.height) < 2)
                    out.push(w);
            }
        }
        return out;
    }

    // Keep the name label centred above the magnified icon.
    _placeLabel(it, horizontal, side, cfg, shift) {
        const label = it.item.label;
        if (!label || !label.visible || !label.get_parent())
            return;
        const iconLen = it.icon ? (horizontal ? it.icon.height : it.icon.width) : 0;
        const out = iconLen * (it.s - 1) + cfg.lift * it.f * this._amp;
        const [ix, iy] = it.item.get_transformed_position();
        let props;
        if (horizontal) {
            const center = ix - it.item.translation_x + shift + it.item.width / 2;
            props = {
                translation_x: Math.round(center - (label.x + label.width / 2)),
                translation_y: Math.round(side === St.Side.BOTTOM ? -out : out),
            };
        } else {
            const center = iy - it.item.translation_y + shift + it.item.height / 2;
            props = {
                translation_y: Math.round(center - (label.y + label.height / 2)),
                translation_x: Math.round(side === St.Side.RIGHT ? -out : out),
            };
        }
        this._set(label, 'label', props);
    }

    _set(actor, kind, props) {
        this._touched.add(actor);
        actor._macosMagnifyKind = kind;
        for (const [k, v] of Object.entries(props)) {
            if (Math.abs(actor[k] - v) > 1e-3)
                actor[k] = v;
        }
    }

    _onClipChanged() {
        // Clutter can deliver this notification after set_clip() has returned, so
        // recognise our own clip by value rather than with a re-entrancy flag.
        const clip = this._box.has_clip ? this._box.get_clip() : null;
        if (clip && this._ourClip && clip.every((v, i) => Math.abs(v - this._ourClip[i]) < 0.5))
            return;
        // Dash to Dock just re-clipped (it does on every allocation): remember its clip.
        this._dtdClip = clip;
        if (this._expanded)
            this._applyClip();
    }

    _applyClip() {
        if (!this._dtdClip)
            return;
        const [x, y, w, h] = this._dtdClip;
        const p = this._pad;
        this._ourClip = [x - p, y - p, w + 2 * p, h + 2 * p];
        this._box.set_clip(...this._ourClip);
    }

    _expandClips(pad) {
        const viewport = this._c.dash?._boxContainer;
        if (!this._expanded) {
            this._expanded = true;
            this._viewport = viewport;
            this._viewportClip = viewport?.clip_to_view;
            if (viewport && 'clip_to_view' in viewport)
                viewport.clip_to_view = false;
            // The scroll view's edge-fade effect renders offscreen at the view's own
            // size, which would flatten raised icons; it only matters when scrolling.
            this._fades = (this._c.dash?._scrollView?.get_effects() ?? [])
                .filter(e => e instanceof St.ScrollViewFade && e.enabled);
            this._fades.forEach(e => (e.enabled = false));
            // GNOME's dash caches itself offscreen at its own size: same problem.
            this._cachedDash = this._c.dash;
            this._dashRedirect = this._cachedDash?.offscreen_redirect;
            if (this._cachedDash && this._dashRedirect & Clutter.OffscreenRedirect.ALWAYS)
                this._cachedDash.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        }
        if (this._pad !== pad) {
            this._pad = pad;
            this._applyClip();
        }
    }

    _restoreClips() {
        if (!this._expanded)
            return;
        this._expanded = false;
        this._pad = null;
        this._ourClip = null;
        if (this._dtdClip)
            this._box.set_clip(...this._dtdClip);
        if (this._viewport && this._viewportClip !== undefined)
            this._viewport.clip_to_view = this._viewportClip;
        this._viewport = null;
        this._fades?.forEach(e => (e.enabled = true));
        this._fades = null;
        if (this._cachedDash && this._dashRedirect !== undefined)
            this._cachedDash.offscreen_redirect = this._dashRedirect;
        this._cachedDash = null;
        this._dashRedirect = undefined;
    }

    _reset() {
        this._timeline.stop();
        this._amp = 0;
        for (const actor of this._touched) {
            const kind = actor._macosMagnifyKind;
            delete actor._macosMagnifyKind;
            if (kind === 'icon' || kind === 'bg')
                actor.set_scale(1, 1);
            if (kind !== 'bg') {
                actor.translation_x = 0;
                actor.translation_y = 0;
            }
        }
        this._touched.clear();
        this._restoreClips();
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        for (const [obj, id] of this._ids) {
            try {
                obj.disconnect(id);
            } catch {}
        }
        this._reset();
        this._timeline = null;
    }
}

export default class MacGlassShell extends Extension {
    enable() {
        this._shadows = new Map();
        const ui = Main.layoutManager.uiGroup;
        this._addedId = ui.connect('child-added', (_, actor) => this._track(actor));
        ui.get_children().forEach(actor => this._track(actor));

        this._updateId = global.stage.connect('before-update', () => {
            for (const shadow of this._shadows.values())
                shadow.update();
        });
    }

    _track(actor) {
        if (actor.get_name() !== DOCK_NAME || this._shadows.has(actor))
            return;
        const shadow = new DockShadow(actor);
        const magnifier = actor._box ? new DockMagnifier(actor) : null;
        shadow.onDestroy = () => {
            magnifier?.destroy();
            this._shadows.delete(actor);
        };
        shadow.magnifier = magnifier;
        this._shadows.set(actor, shadow);
        global.stage.queue_redraw();
    }

    disable() {
        global.stage.disconnect(this._updateId);
        Main.layoutManager.uiGroup.disconnect(this._addedId);
        for (const shadow of [...this._shadows.values()])
            shadow.destroy(); // also destroys its magnifier
        this._shadows = null;
    }
}
