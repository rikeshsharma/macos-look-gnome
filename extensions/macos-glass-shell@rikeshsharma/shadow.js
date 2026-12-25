// SPDX-License-Identifier: GPL-2.0-or-later
// Soft shadows for glass panels.
//
// St's box-shadow is cut off before the blur has faded out, which leaves a visible
// rectangle around large panels. So the shadow is a layer of its own, right below the
// panel: a Gaussian falloff out to 3 sigma, with the panel's shape cut out so the glass
// stays clear. It follows the panel's position, scale and opacity.
//
// Values come from the panel's CSS rule (numbers, in px):
//   -macos-shadow-y, -macos-shadow-blur, -macos-shadow-alpha
import Cairo from 'cairo';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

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

// the falloff reaches 3 sigma (sigma = blur / 2) past the edge
export function shadowMargin({x, y, blur}) {
    return Math.ceil(1.5 * blur + Math.max(Math.abs(x), Math.abs(y))) + 1;
}

// g: {bw, bh, radius, margin, style: {x, y, blur, color: {red, green, blue, alpha}}}
export function paintShadow(cr, {bw, bh, radius, margin, style}) {
    const sigma = style.blur / 2;
    const {red, green, blue, alpha} = style.color;
    const sx = margin + style.x, sy = margin + style.y;
    // Rounded rings from the outside in, each with the Gaussian coverage at that
    // distance from the edge. They overlap by a pixel and overwrite each other, so
    // there are no seams. Deeper than `inner` everything is under the panel.
    const inner = -Math.min(Math.max(Math.abs(style.x), Math.abs(style.y)) + radius + 2,
        Math.min(bw, bh) / 2 - 3);
    cr.setOperator(Cairo.Operator.SOURCE);
    cr.setFillRule(Cairo.FillRule.EVEN_ODD);
    for (let d = Math.ceil(3 * sigma); d >= inner; d--) {
        const a = (alpha / 255) * 0.5 * erfc(d / (sigma * Math.SQRT2));
        cr.setSourceRGBA(red / 255, green / 255, blue / 255, a);
        roundedRect(cr, sx - d, sy - d, bw + 2 * d, bh + 2 * d, radius + d);
        const e = d - 2;
        roundedRect(cr, sx - e, sy - e, bw + 2 * e, bh + 2 * e, Math.max(0, radius + e));
        cr.fill();
    }
    cr.setOperator(Cairo.Operator.CLEAR);
    roundedRect(cr, margin, margin, bw, bh, radius);
    cr.fill();
}

// The panel inside a direct child of uiGroup, or null if that child isn't one of ours.
function panelOf(child) {
    if (child === Main.messageTray)
        return () => child._bannerBin?.get_first_child();
    if (child._hbox?.has_style_class_name?.('osd-window'))
        return () => child._hbox;
    if (child.name === 'macosSpotlight' || child.name === 'macosClipboard')
        return () => child.get_first_child();
    if (child.has_style_class_name?.('switcher-popup') || '_switcherList' in child)
        return () => child._switcherList;
    if (child.bin && '_arrowSide' in child)      // BoxPointer: every menu
        return () => child.bin.get_first_child();
    return null;
}

class PanelShadow {
    constructor(owner, getPanel) {
        this._owner = owner;
        this._getPanel = getPanel;
        this._area = null;
        this._shape = null;
    }

    _style(node) {
        const num = name => {
            const [found, v] = node.lookup_double(name, false);
            return found ? v : 0;
        };
        const blur = num('-macos-shadow-blur');
        return blur > 0 && {
            x: 0,
            y: num('-macos-shadow-y'),
            blur,
            color: {red: 0, green: 0, blue: 0, alpha: 255 * num('-macos-shadow-alpha')},
        };
    }

    update() {
        const panel = this._owner.mapped ? this._getPanel() : null;
        if (!(panel instanceof St.Widget) || !panel.mapped || panel.width < 1 || panel.height < 1) {
            this._area?.hide();
            return;
        }
        const node = panel.get_theme_node();
        const style = this._style(node);
        const opacity = panel.get_paint_opacity();
        if (!style || opacity < 1) {
            this._area?.hide();
            return;
        }

        const parent = this._owner.get_parent();
        if (!this._area) {
            this._area = new St.DrawingArea({reactive: false});
            this._area.set_pivot_point(0, 0);
            // at logout the shell can take it away before the panel
            this._area.connect('destroy', () => (this._area = null));
            this._area.connect('repaint', () => {
                const cr = this._area.get_context();
                if (this._geom)
                    paintShadow(cr, this._geom);
                cr.$dispose();
            });
            parent.insert_child_below(this._area, this._owner);
        } else if (this._owner.get_previous_sibling() !== this._area) {
            parent.set_child_below_sibling(this._area, this._owner);
        }

        const bw = Math.round(panel.width), bh = Math.round(panel.height);
        const radius = node.get_border_radius(St.Corner.TOPLEFT);
        const margin = shadowMargin(style);
        const shape = [bw, bh, radius, style.y, style.blur, style.color.alpha].join();
        if (shape !== this._shape) {
            this._shape = shape;
            this._geom = {bw, bh, radius, margin, style};
            this._area.set_size(bw + 2 * margin, bh + 2 * margin);
            this._area.queue_repaint();
        }

        // Only touch what changed: every setter queues a frame, and this runs once per
        // frame, so an unconditional one would redraw the desktop for ever.
        const [x, y] = panel.get_transformed_position();
        const [w] = panel.get_transformed_size();
        const [px, py] = parent.get_transformed_position();
        const s = w / panel.width;
        const ax = x - px - margin * s, ay = y - py - margin * s;
        if (Math.abs(this._area.scale_x - s) > 1e-4)
            this._area.set_scale(s, s);
        if (Math.abs(this._area.x - ax) > 0.05 || Math.abs(this._area.y - ay) > 0.05)
            this._area.set_position(ax, ay);
        if (this._area.opacity !== opacity)
            this._area.opacity = opacity;
        if (!this._area.visible)
            this._area.show();
    }

    destroy() {
        this._area?.destroy();
    }
}

export class PanelShadows {
    constructor() {
        this._shadows = new Map();   // child of uiGroup -> {shadow, id}
        const ui = Main.layoutManager.uiGroup;
        this._addedId = ui.connect('child-added', (_g, child) => this._track(child));
        ui.get_children().forEach(child => this._track(child));
    }

    _track(child) {
        if (this._shadows.has(child))
            return;
        const getPanel = panelOf(child);
        if (!getPanel)
            return;
        const shadow = new PanelShadow(child, getPanel);
        const id = child.connect('destroy', () => {
            shadow.destroy();
            this._shadows.delete(child);
        });
        this._shadows.set(child, {shadow, id});
    }

    update() {
        for (const {shadow} of this._shadows.values())
            shadow.update();
    }

    destroy() {
        Main.layoutManager.uiGroup.disconnect(this._addedId);
        for (const [child, {shadow, id}] of this._shadows) {
            child.disconnect(id);
            shadow.destroy();
        }
        this._shadows.clear();
    }
}
