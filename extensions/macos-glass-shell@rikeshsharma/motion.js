// SPDX-License-Identifier: GPL-2.0-or-later
// Shared motion: damped springs for shell actors.
//
// SAME FILE in every extension that animates (extensions can't import each other).
// Edit macos-glass-shell's copy, then run tools/sync-motion.sh.
//
// Why springs: retargeting one mid-flight keeps its speed, so a panel closed while it
// is still opening turns round smoothly instead of jumping or restarting.
//   response : roughly how long the move takes, in seconds
//   damping  : 1 = no overshoot, lower = livelier
// With animations turned off everything jumps to its end state; with Reduced Motion
// (Settings > Accessibility) panels only cross-fade.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

export const PANEL_IN = {response: 0.30, damping: 0.82};
export const PANEL_OUT = {response: 0.18, damping: 1};
export const PRESS = {response: 0.16, damping: 0.9};
export const RELEASE = {response: 0.32, damping: 0.6};
export const LIFT = {response: 0.26, damping: 0.7};
export const SETTLE = {response: 0.36, damping: 0.78};

const STEP = 1 / 240;                                    // integration step, seconds
const REST = {scale: [0.0005, 0.005], opacity: [1, 20]}; // [distance, speed] counted as still
const REST_PX = [0.3, 4];

const running = new WeakMap();   // actor -> Spring
let a11y = null;

export function animationsEnabled() {
    return St.Settings.get().enable_animations;
}

export function reducedMotion() {
    if (a11y === null) {
        const schema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.desktop.a11y.interface', true);
        a11y = schema?.has_key('reduced-motion') ? new Gio.Settings({settings_schema: schema}) : false;
    }
    return !!a11y && a11y.get_string('reduced-motion') === 'reduce';
}

const read = (actor, prop) => (prop === 'scale' ? actor.scale_x : actor[prop]);

function write(actor, prop, value) {
    if (prop === 'scale')
        actor.set_scale(value, value);
    else if (prop === 'opacity')
        actor.opacity = Math.round(Math.max(0, Math.min(255, value)));
    else
        actor[prop] = value;
}

class Spring {
    constructor(actor) {
        this.actor = actor;
        this.props = new Map();   // name -> {x, v, to, k, c}
        this.last = 0;
        this.timeline = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        this.timeline.connect('new-frame', () => this.frame());
        this.destroyId = actor.connect('destroy', () => this.end(false));
        this.mappedId = actor.connect('notify::mapped', () => actor.mapped || this.end(true));
        running.set(actor, this);
    }

    frame() {
        const now = GLib.get_monotonic_time();
        const slow = St.Settings.get().slow_down_factor || 1;
        let dt = this.last ? Math.min(1 / 20, (now - this.last) / 1e6) : 1 / 60;
        dt /= slow;
        this.last = now;

        let still = true;
        for (const [name, p] of this.props) {
            for (let t = dt; t > 0; t -= STEP) {
                const h = Math.min(t, STEP);
                p.v += (p.k * (p.to - p.x) - p.c * p.v) * h;
                p.x += p.v * h;
            }
            const [dist, speed] = REST[name] ?? REST_PX;
            if (Math.abs(p.to - p.x) > dist || Math.abs(p.v) > speed)
                still = false;
            write(this.actor, name, p.x);
        }
        if (still)
            this.end(true);
    }

    end(finish) {
        if (running.get(this.actor) !== this)
            return;
        running.delete(this.actor);
        this.timeline.stop();
        const {onDone} = this;
        if (finish) {
            this.actor.disconnect(this.destroyId);
            this.actor.disconnect(this.mappedId);
            for (const [name, p] of this.props)
                write(this.actor, name, p.to);
            onDone?.();
        }
    }
}

// Move the actor's properties ('scale' = both axes, 'opacity', 'x', 'y',
// 'translation_x', …) to new values. A running spring is redirected, keeping its
// speed; its old onDone is dropped.
export function spring(actor, to, {response = 0.3, damping = 1, onDone = null} = {}) {
    if (!animationsEnabled() || !actor.mapped) {
        stop(actor);
        for (const [name, value] of Object.entries(to))
            write(actor, name, value);
        onDone?.();
        return;
    }
    let s = running.get(actor);
    if (!s) {
        s = new Spring(actor);
    }
    for (const [name, value] of Object.entries(to)) {
        const w = 2 * Math.PI / (name === 'opacity' ? response * 0.8 : response);
        const old = s.props.get(name);
        s.props.set(name, {
            x: old?.x ?? read(actor, name),
            v: old?.v ?? 0,
            to: value,
            k: w * w,
            c: 2 * (name === 'opacity' ? 1 : damping) * w,
        });
    }
    s.onDone = onDone;
    if (!s.timeline.is_playing())
        s.timeline.start();
}

// Stop where it is, without calling onDone.
export function stop(actor) {
    const s = running.get(actor);
    if (!s)
        return;
    actor.disconnect(s.destroyId);
    actor.disconnect(s.mappedId);
    s.end(false);
}

export const isMoving = actor => running.has(actor);

// A panel appears: grows from `scale` around its pivot while fading in.
export function popIn(actor, scale = 0.94, options = {}) {
    if (!isMoving(actor)) {
        actor.opacity = 0;
        const s = reducedMotion() ? 1 : scale;
        actor.set_scale(s, s);
    }
    spring(actor, {opacity: 255, scale: 1}, {...PANEL_IN, ...options});
}

// …and goes away: quicker, no bounce. onDone must hide it.
export function popOut(actor, scale = 0.96, options = {}) {
    spring(actor, {opacity: 0, scale: reducedMotion() ? 1 : scale}, {...PANEL_OUT, ...options});
}
