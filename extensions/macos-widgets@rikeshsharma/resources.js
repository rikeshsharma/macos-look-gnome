// SPDX-License-Identifier: GPL-2.0-or-later
// Resources: CPU, memory, Wi-Fi (signal strength, network name) and network speed,
// read every 2 s from /proc and NetworkManager. Click to open Resources.
//   small  : 2×2: CPU, memory and Wi-Fi rings, and the download/upload speed
//   medium : the rings in a row with captions, and the speeds
//   large  : medium, plus graphs of CPU and network over the last 2 minutes
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import NM from 'gi://NM';
import St from 'gi://St';

import {Widget, Ring, Sparkline, label, launchApp, readProc, formatRate, HISTORY,
    BLUE, PURPLE, TEAL, GREEN} from './util.js';

const INTERVAL_S = 2;

function push(list, v) {
    list.push(v);
    if (list.length > HISTORY)
        list.shift();
}

export class ResourcesWidget extends Widget {
    constructor() {
        super('resources', 'medium');
        this._data = {cpu: null, mem: null, wifi: null, rx: null, tx: null};
        this._hist = {cpu: [], rx: [], tx: []};
        this._prevCpu = null;
        this._prevNet = null;

        NM.Client.new_async(null, (_o, res) => {
            try {
                this._nm = NM.Client.new_finish(res);
                if (this._timer) {
                    this._readWifi();
                    this.refresh();
                }
            } catch (e) {
                console.warn(`macos-widgets: NetworkManager: ${e.message}`);
            }
        });

        this._sample();
        this.rebuild();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, INTERVAL_S, () => {
            this._sample();
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    activate() {
        launchApp('net.nokyan.Resources.desktop') || launchApp('org.gnome.SystemMonitor.desktop');
    }

    // ---------- data ----------

    _sample() {
        // CPU: busy share of jiffies since last time
        const f = readProc('/proc/stat').split('\n', 1)[0].trim().split(/\s+/).slice(1).map(Number);
        const idle = f[3] + (f[4] || 0);
        const total = f.slice(0, 8).reduce((a, b) => a + b, 0);
        if (this._prevCpu) {
            const dt = total - this._prevCpu.total;
            this._data.cpu = dt > 0 ? 1 - (idle - this._prevCpu.idle) / dt : 0;
            push(this._hist.cpu, this._data.cpu);
        }
        this._prevCpu = {idle, total};

        // Memory: what isn't available
        const mem = {};
        for (const line of readProc('/proc/meminfo').split('\n')) {
            const m = line.match(/^(\w+):\s+(\d+)/);
            if (m)
                mem[m[1]] = Number(m[2]);
        }
        if (mem.MemTotal) {
            this._data.mem = 1 - mem.MemAvailable / mem.MemTotal;
            this._data.memText = `${((mem.MemTotal - mem.MemAvailable) / 1048576).toFixed(1)} of ${Math.round(mem.MemTotal / 1048576)} GB`;
        }

        if (this._nm)
            this._readWifi();

        // Network speed over all real interfaces
        let rx = 0, tx = 0;
        for (const line of readProc('/proc/net/dev').split('\n').slice(2)) {
            const [name, rest] = line.split(':');
            if (!rest || name.trim() === 'lo')
                continue;
            const v = rest.trim().split(/\s+/).map(Number);
            rx += v[0];
            tx += v[8];
        }
        const now = GLib.get_monotonic_time();
        if (this._prevNet) {
            const secs = (now - this._prevNet.t) / 1e6;
            this._data.rx = Math.max(0, rx - this._prevNet.rx) / secs;
            this._data.tx = Math.max(0, tx - this._prevNet.tx) / secs;
            push(this._hist.rx, this._data.rx);
            push(this._hist.tx, this._data.tx);
        }
        this._prevNet = {rx, tx, t: now};
    }

    _readWifi() {
        const dev = this._nm.get_devices().find(d => d instanceof NM.DeviceWifi);
        const ap = dev?.get_active_access_point();
        if (ap) {
            const strength = ap.get_strength();
            const ssid = ap.get_ssid();
            const level = strength > 80 ? 'excellent' : strength > 55 ? 'good' : strength > 30 ? 'ok' : 'weak';
            this._data.wifi = {
                strength,
                name: ssid ? NM.utils_ssid_to_utf8(ssid.get_data()) : 'Wi-Fi',
                icon: `network-wireless-signal-${level}-symbolic`,
            };
        } else {
            this._data.wifi = {strength: 0, name: 'Wi-Fi off', icon: 'network-wireless-offline-symbolic'};
        }
    }

    // ---------- views ----------

    build() {
        const c = this.content;
        const small = this.size === 'small';
        c.add_style_class_name(`macos-res-${this.size}`);
        if (!small)
            c.add_style_class_name('macos-rings');
        this._v = {};

        const ringCol = (caption, center) => {
            const col = this.box('macos-ring-col', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const ring = small ? new Ring(46, 5) : new Ring(62, 6);
            ring.center.child = center;
            col.add_child(ring.actor);
            const text = label(caption, small ? 'macos-ring-label-small' : 'macos-ring-label', {x_align: Clutter.ActorAlign.CENTER});
            text.clutter_text.ellipsize = 3;
            col.add_child(text);
            return {col, ring, text};
        };
        const v = this._v;
        v.cpuValue = label('', small ? 'macos-ring-value-small' : 'macos-ring-value');
        v.memValue = label('', small ? 'macos-ring-value-small' : 'macos-ring-value');
        v.wifiIcon = new St.Icon({style_class: small ? 'macos-ring-icon-small' : 'macos-ring-icon'});
        v.cpu = ringCol('CPU', v.cpuValue);
        v.mem = ringCol('Memory', v.memValue);
        v.wifi = ringCol('Wi-Fi', v.wifiIcon);

        const net = this.box('macos-net-col', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        v.down = label('', small ? 'macos-net-rate-small' : 'macos-net-rate');
        v.up = label('', small ? 'macos-net-rate-small' : 'macos-net-rate');
        net.add_child(label('↓', 'macos-net-arrow'));
        net.add_child(v.down);
        net.add_child(label('↑', 'macos-net-arrow macos-net-arrow-up'));
        net.add_child(v.up);

        if (small) {
            const r1 = this.box('macos-ring-row', {y_expand: true}, false);
            const r2 = this.box('macos-ring-row', {y_expand: true}, false);
            r1.add_child(v.cpu.col);
            r1.add_child(v.mem.col);
            r2.add_child(v.wifi.col);
            r2.add_child(net);
            c.add_child(r1);
            c.add_child(r2);
            return;
        }

        const row = this.box('macos-ring-row', {y_expand: this.size === 'medium'}, false);
        [v.cpu.col, v.mem.col, v.wifi.col, net].forEach(a => row.add_child(a));
        c.add_child(row);
        if (this.size !== 'large')
            return;

        // graphs
        const graph = (title, colors) => {
            const box = this.box('macos-res-graph', {y_expand: true});
            const head = this.box(null, {}, false);
            head.add_child(label(title, 'macos-res-graph-title', {x_expand: true}));
            const value = label('', 'macos-res-graph-value');
            head.add_child(value);
            box.add_child(head);
            const line = new Sparkline(40, colors);
            line.actor.y_expand = true;
            box.add_child(line.actor);
            c.add_child(box);
            return {value, line};
        };
        v.cpuGraph = graph('CPU', [BLUE]);
        v.netGraph = graph('Network', [GREEN, TEAL]);
    }

    refresh() {
        const v = this._v, d = this._data;
        if (!v)
            return;
        if (d.cpu !== null) {
            v.cpu.ring.set(d.cpu, BLUE);
            v.cpuValue.text = `${Math.round(d.cpu * 100)}%`;
        }
        if (d.mem !== null) {
            v.mem.ring.set(d.mem, PURPLE);
            v.memValue.text = `${Math.round(d.mem * 100)}%`;
        }
        if (d.wifi) {
            v.wifi.ring.set(d.wifi.strength / 100, TEAL);
            v.wifi.text.text = d.wifi.name;
            v.wifiIcon.icon_name = d.wifi.icon;
        }
        v.down.text = d.rx === null ? '—' : formatRate(d.rx);
        v.up.text = d.tx === null ? '—' : formatRate(d.tx);

        if (v.cpuGraph) {
            v.cpuGraph.value.text = d.cpu === null ? '' : `${Math.round(d.cpu * 100)}%  ·  ${d.memText ?? ''}`;
            v.cpuGraph.line.set(this._hist.cpu);
            // network: scale to the busiest moment shown (at least 100 KB/s)
            const peak = Math.max(100e3, ...this._hist.rx, ...this._hist.tx);
            v.netGraph.value.text = `↓ ${v.down.text}   ↑ ${v.up.text}`;
            v.netGraph.line.set(this._hist.rx.map(x => x / peak), this._hist.tx.map(x => x / peak));
        }
    }

    destroy() {
        GLib.source_remove(this._timer);
        this._timer = 0;
        this._nm = null;
        super.destroy();
    }
}
