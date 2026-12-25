// SPDX-License-Identifier: GPL-2.0-or-later
// macOS-style minimize for GNOME Shell 50: the Genie effect (default) or Scale.
//
// Genie: the window bends into a funnel toward its icon in the dock and pours
// into it, bottom first; restoring plays it backwards. Scale: the window shrinks
// straight into its icon (GNOME's own animation, without the fade).
// Hold Shift while minimizing for slow motion, like macOS.
//
// How: GNOME starts its own minimize/unminimize animation first; when it has
// decided to animate (it skips the overview, gestures and so on), this extension
// takes the window over, stops GNOME's animation and runs its own, then tells
// the window manager it is done. Dash to Dock gives each window its icon's place
// (Meta.Window.get_icon_geometry); without it the window goes to the bottom
// middle of its screen.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {reducedMotion} from './motion.js';

const FUNNEL = 0.3; // share of the Genie spent bending the window before it moves
const LAG = 0.35; // how much later the far edge of the window starts to move
const SLOW_MOTION = 5;


// The Genie as a GPU shader. (Clutter.DeformEffect, the mesh way, draws nothing
// on GNOME 50.) A clone of the window sits in a layer covering both the window and
// its dock icon; for every pixel of that layer the shader runs the Genie backwards
// to find which point of the window lands there.
//
// Funnel space: `along` runs from the window toward the dock, `across` along the
// dock's edge. A window row `a` (0 = far edge, 1 = edge nearest the dock) first
// stays put while the funnel bends in (progress 0..FUNNEL), then slides into the
// icon, the near edge first (LAG), squeezed to the funnel's width where it is.
const DECLARATIONS = `
uniform vec2 u_size;      // layer size, px
uniform vec4 u_win;       // window in funnel space: start, len, across, wide
uniform vec4 u_icon;      // icon, same
uniform float u_progress;
uniform float u_vertical; // 1: dock below/above, 0: dock at a side
uniform float u_forward;  // 1: dock after the window (below/right), 0: before
const float FUNNEL = ${FUNNEL.toFixed(3)};
const float LAG = ${LAG.toFixed(3)};

float easeInOut(float t) {
    return t < 0.5 ? 4.0 * t * t * t : 1.0 - pow(-2.0 * t + 2.0, 3.0) / 2.0;
}

float rowMove(float a, float move) {
    return clamp((move - LAG * (1.0 - a)) / (1.0 - LAG), 0.0, 1.0);
}

float rowPos(float a, float move) {
    return mix(u_win.x + a * u_win.y, u_icon.x + a * u_icon.y, rowMove(a, move));
}
`;

const CODE = `
vec2 px = cogl_tex_coord_in[0].xy * u_size;
float along = u_vertical > 0.5 ? px.y : px.x;
float across = u_vertical > 0.5 ? px.x : px.y;
if (u_forward < 0.5)
    along = -along;

float t = u_progress;
float bend = min(1.0, t / FUNNEL);
float move = t <= FUNNEL ? 0.0 : easeInOut((t - FUNNEL) / (1.0 - FUNNEL));

// which window row lands at this point (rows keep their order, so bisect)
float lo = 0.0, hi = 1.0;
for (int i = 0; i < 18; i++) {
    float mid = 0.5 * (lo + hi);
    if (rowPos(mid, move) < along)
        lo = mid;
    else
        hi = mid;
}
float a = 0.5 * (lo + hi);
bool inside = along >= rowPos(0.0, move) - 0.5 && along <= rowPos(1.0, move) + 0.5;

// the funnel's width at this point
float span = u_icon.x - u_win.x;
float f = span > 1.0 ? smoothstep(0.0, 1.0, (along - u_win.x) / span) : 1.0;
float left = mix(u_win.z, u_icon.z, f * bend);
float right = mix(u_win.z + u_win.w, u_icon.z + u_icon.w, f * bend);
float c = (across - left) / max(right - left, 0.001);
inside = inside && c >= 0.0 && c <= 1.0;

// back to the window's own pixel
float srcAlong = u_win.x + a * u_win.y;
if (u_forward < 0.5)
    srcAlong = -srcAlong;
float srcAcross = u_win.z + c * u_win.w;
vec2 src = u_vertical > 0.5 ? vec2(srcAcross, srcAlong) : vec2(srcAlong, srcAcross);
cogl_color_out = inside ? texture2D(cogl_sampler0, src / u_size) : vec4(0.0);
`;

const GenieEffect = GObject.registerClass(
class GenieEffect extends Shell.GLSLEffect {
    vfunc_build_pipeline() {
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE, true);
    }

    // rects relative to the layer: {x, y, width, height}
    setup(size, win, icon) {
        const wc = {x: win.x + win.width / 2, y: win.y + win.height / 2};
        const ic = {x: icon.x + icon.width / 2, y: icon.y + icon.height / 2};
        const dx = ic.x - wc.x, dy = ic.y - wc.y;
        // a dock at the bottom or top funnels vertically, at a side horizontally
        const vertical = Math.abs(dy) >= Math.abs(dx) * 0.5 || Math.abs(dy) > win.height / 2;
        const forward = vertical ? dy >= 0 : dx >= 0;
        const funnel = r => {
            const along = vertical ? [r.y, r.height] : [r.x, r.width];
            const across = vertical ? [r.x, r.width] : [r.y, r.height];
            const start = forward ? along[0] : -(along[0] + along[1]);
            return [start, along[1], across[0], across[1]];
        };
        const set = (name, values) =>
            this.set_uniform_float(this.get_uniform_location(name), values.length, values);
        set('u_size', [size.width, size.height]);
        set('u_win', funnel(win));
        set('u_icon', funnel(icon));
        set('u_vertical', [vertical ? 1 : 0]);
        set('u_forward', [forward ? 1 : 0]);
        this.progress = 0;
    }

    set progress(p) {
        this._progress = p;
        this.set_uniform_float(this.get_uniform_location('u_progress'), 1, [p]);
        this.queue_repaint();
    }

    get progress() {
        return this._progress;
    }
});

export default class MacosMinimizeExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._running = new Map(); // actor -> {timeline, finish}
        const wm = global.window_manager;
        // connected after GNOME's own handlers, so these run second
        this._ids = [
            wm.connect('minimize', (_wm, actor) => this._take(actor, true)),
            wm.connect('unminimize', (_wm, actor) => this._take(actor, false)),
            wm.connect('kill-window-effects', (_wm, actor) => this._running.get(actor)?.finish()),
        ];
    }

    disable() {
        for (const id of this._ids)
            global.window_manager.disconnect(id);
        this._ids = [];
        for (const run of [...this._running.values()])
            run.finish();
        this._running = null;
        this._settings = null;
    }

    _take(actor, minimizing) {
        const set = minimizing ? Main.wm._minimizing : Main.wm._unminimizing;
        // GNOME decided not to animate this one, or the user wants less motion: leave it
        if (!set?.has(actor) || reducedMotion())
            return;
        const win = actor.meta_window;
        // stop GNOME's animation without letting it finish the minimize
        set.delete(actor);
        actor.remove_all_transitions();
        actor.set_scale(1, 1);
        actor.set_opacity(255);
        actor.set_pivot_point(0, 0);
        const rect = win.get_buffer_rect();
        actor.set_position(rect.x, rect.y);
        if (!minimizing)
            actor.show();

        const done = () => {
            if (minimizing)
                global.window_manager.completed_minimize(actor);
            else
                global.window_manager.completed_unminimize(actor);
        };

        const icon = this._iconRect(win);
        const [, , mods] = global.get_pointer();
        const slow = minimizing && (mods & Clutter.ModifierType.SHIFT_MASK) ? SLOW_MOTION : 1;
        const duration = this._settings.get_int('duration') * slow;
        if (this._settings.get_string('effect') === 'scale')
            this._scale(actor, rect, icon, minimizing, duration, done);
        else
            this._genie(actor, rect, icon, minimizing, duration, done);
    }

    // the window's icon in the dock, or a small spot at the bottom of its screen
    _iconRect(win) {
        const [ok, geom] = win.get_icon_geometry();
        if (ok && geom.width > 0 && geom.height > 0)
            return {x: geom.x, y: geom.y, width: geom.width, height: geom.height};
        const m = Main.layoutManager.monitors[win.get_monitor()] ?? Main.layoutManager.primaryMonitor;
        return {x: m.x + m.width / 2 - 24, y: m.y + m.height - 56, width: 48, height: 48};
    }

    _genie(actor, rect, icon, minimizing, duration, done) {
        // a layer covering the window and its icon, with a clone of the window in it
        const win = {x: rect.x, y: rect.y, width: actor.width, height: actor.height};
        const x1 = Math.floor(Math.min(win.x, icon.x)), y1 = Math.floor(Math.min(win.y, icon.y));
        const x2 = Math.ceil(Math.max(win.x + win.width, icon.x + icon.width));
        const y2 = Math.ceil(Math.max(win.y + win.height, icon.y + icon.height));
        const layer = new Clutter.Actor({x: x1, y: y1, width: x2 - x1, height: y2 - y1});
        layer.add_child(new Clutter.Clone({source: actor, x: win.x - x1, y: win.y - y1}));
        const effect = new GenieEffect();
        layer.add_effect(effect);
        const rel = r => ({x: r.x - x1, y: r.y - y1, width: r.width, height: r.height});
        effect.setup({width: x2 - x1, height: y2 - y1}, rel(win), rel(icon));
        effect.progress = minimizing ? 0 : 1;
        // above the dock, so the window pours into its icon like on a Mac
        Main.layoutManager.uiGroup.add_child(layer);
        actor.opacity = 0; // the clone draws it (a Clone ignores its source's opacity)

        const timeline = new Clutter.Timeline({actor: layer, duration});
        const frame = () => {
            const p = timeline.get_progress();
            effect.progress = minimizing ? p : 1 - p;
        };
        timeline.connect('new-frame', frame);

        const finish = () => {
            if (!this._running?.has(actor))
                return;
            this._running.delete(actor);
            timeline.stop();
            layer.destroy();
            actor.opacity = 255;
            done();
        };
        timeline.connect('completed', finish);
        this._running.set(actor, {timeline, finish, effect});
        timeline.start();
    }

    _scale(actor, rect, icon, minimizing, duration, done) {
        const small = {
            x: icon.x,
            y: icon.y,
            scale_x: icon.width / actor.width,
            scale_y: icon.height / actor.height,
        };
        const full = {x: rect.x, y: rect.y, scale_x: 1, scale_y: 1};
        actor.set(minimizing ? full : small);
        const finish = () => {
            if (!this._running?.has(actor))
                return;
            this._running.delete(actor);
            actor.remove_all_transitions();
            actor.set({...full, opacity: 255});
            done();
        };
        this._running.set(actor, {finish});
        actor.ease({
            ...(minimizing ? small : full),
            duration,
            mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC,
            onStopped: finish,
        });
    }
}
