// SPDX-License-Identifier: GPL-2.0-or-later
// Batteries: the laptop first, then Bluetooth mice, keyboards, headphones, phones…
//   small  : up to 2×2 rings; one device alone gets a big ring
//   medium : up to 4 rings in a row, percentage under each; one device alone gets a big
//            ring with its name and state next to it
//   large  : a list: ring, device name, percentage, and a bar
// Read from UPower over D-Bus (UPowerGlib's device list isn't safe to call from JS).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {Widget, Ring, Bar, label, launchApp, readProc, GREEN, RED} from './util.js';

const BUS = 'org.freedesktop.UPower';
const PATH = '/org/freedesktop/UPower';
const DISPLAY = '/org/freedesktop/UPower/devices/DisplayDevice';
const SLOTS = 4;
const LIST_MAX = 6;

const ManagerProxy = Gio.DBusProxy.makeProxyWrapper(`
<node><interface name="org.freedesktop.UPower">
  <method name="EnumerateDevices"><arg type="ao" direction="out"/></method>
  <signal name="DeviceAdded"><arg type="o"/></signal>
  <signal name="DeviceRemoved"><arg type="o"/></signal>
</interface></node>`);

const DeviceProxy = Gio.DBusProxy.makeProxyWrapper(`
<node><interface name="org.freedesktop.UPower.Device">
  <property name="Type" type="u" access="read"/>
  <property name="PowerSupply" type="b" access="read"/>
  <property name="IsPresent" type="b" access="read"/>
  <property name="Percentage" type="d" access="read"/>
  <property name="State" type="u" access="read"/>
  <property name="Model" type="s" access="read"/>
  <property name="NativePath" type="s" access="read"/>
</interface></node>`);

// UPower device types → icon, and their order after the laptop
const KINDS = {
    2: 'laptop-symbolic',              // battery (DisplayDevice = this laptop)
    5: 'input-mouse-symbolic',
    6: 'input-keyboard-symbolic',
    8: 'phone-symbolic',
    12: 'computer-symbolic',           // tablet
    14: 'input-gaming-symbolic',
    15: 'input-tablet-symbolic',       // pen
    16: 'input-touchpad-symbolic',
    19: 'audio-headset-symbolic',
    20: 'audio-speakers-symbolic',
    21: 'audio-headphones-symbolic',
    24: 'input-gaming-symbolic',       // remote control
    28: 'bluetooth-active-symbolic',   // wearable
    30: 'bluetooth-active-symbolic',
};
const CHARGING = 1, FULL = 4;

const KIND_NAMES = {
    5: 'Mouse', 6: 'Keyboard', 8: 'Phone', 12: 'Tablet', 14: 'Controller', 15: 'Pen',
    16: 'Touchpad', 19: 'Headset', 20: 'Speakers', 21: 'Headphones', 24: 'Remote',
    28: 'Wearable', 30: 'Bluetooth Device',
};

function laptopName() {
    const name = readProc('/sys/class/dmi/id/product_name').trim();
    return name && !/to be filled|system product/i.test(name) ? name : 'This Laptop';
}

export class BatteriesWidget extends Widget {
    constructor() {
        super('batteries', 'medium');
        this._laptop = laptopName();

        this._devices = new Map();   // path → proxy
        this._cancel = new Gio.Cancellable();
        this._init().catch(e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`macos-widgets: UPower: ${e.message}`);
        });
        this.rebuild();
    }

    build() {
        const c = this.content;
        c.add_style_class_name(`macos-bat-${this.size}`);
        this._slots = [];
        this._list = null;
        if (this.size === 'large') {
            c.add_child(label('Batteries', 'macos-bat-title'));
            this._list = this.box('macos-bat-list', {y_expand: true});
            c.add_child(this._list);
            return;
        }
        const small = this.size === 'small';
        this._solo = this._devicesList().length === 1;
        if (this._solo) {
            this._buildSolo(small);
            return;
        }
        c.add_style_class_name('macos-rings');
        const rows = small ? [this.box('macos-ring-row', {y_expand: true}, false), this.box('macos-ring-row', {y_expand: true}, false)]
            : [this.box('macos-ring-row', {y_expand: true}, false)];
        rows.forEach(r => c.add_child(r));
        for (let i = 0; i < SLOTS; i++) {
            const col = this.box('macos-ring-col', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const ring = small ? new Ring(46, 5) : new Ring(62, 6);
            const icon = new St.Icon({style_class: small ? 'macos-ring-icon-small' : 'macos-ring-icon'});
            ring.center.child = icon;
            const text = label('', small ? 'macos-ring-label-small' : 'macos-ring-label', {x_align: Clutter.ActorAlign.CENTER});
            col.add_child(ring.actor);
            col.add_child(text);
            rows[small ? Math.floor(i / 2) : 0].add_child(col);
            this._slots.push({ring, icon, text, col});
        }
    }

    _buildSolo(small) {
        const c = this.content;
        const ring = small ? new Ring(84, 8) : new Ring(96, 9);
        const icon = new St.Icon({style_class: 'macos-bat-solo-icon'});
        ring.center.child = icon;
        const pct = label('', 'macos-bat-solo-pct');
        const row = this.box(`macos-bat-solo${small ? '-small' : ''}`, {
            x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.CENTER,
        }, small);
        row.add_child(ring.actor);
        this._slots.push({ring, icon, text: pct, col: row});
        if (small) {
            pct.x_align = Clutter.ActorAlign.CENTER;
            row.add_child(pct);
        } else {
            const mid = this.box('macos-bat-solo-text', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            this._soloName = label('', 'macos-bat-name');
            this._soloName.clutter_text.ellipsize = 3;
            this._soloState = label('', 'macos-bat-solo-state');
            mid.add_child(pct);
            mid.add_child(this._soloName);
            mid.add_child(this._soloState);
            row.add_child(mid);
        }
        c.add_child(row);
    }

    refresh() {
        this._render();
    }

    activate() {
        launchApp('gnome-power-panel.desktop');
    }

    async _init() {
        this._manager = await new Promise((resolve, reject) => {
            new ManagerProxy(Gio.DBus.system, BUS, PATH, (p, err) => (err ? reject(err) : resolve(p)), this._cancel);
        });
        this._addedId = this._manager.connectSignal('DeviceAdded', (_p, _s, [path]) => this._add(path));
        this._removedId = this._manager.connectSignal('DeviceRemoved', (_p, _s, [path]) => this._remove(path));
        const [paths] = await this._manager.EnumerateDevicesAsync();
        await Promise.all([DISPLAY, ...paths].map(p => this._add(p)));
    }

    async _add(path) {
        if (this._devices.has(path))
            return;
        let proxy;
        try {
            proxy = await new Promise((resolve, reject) => {
                new DeviceProxy(Gio.DBus.system, BUS, path, (p, err) => (err ? reject(err) : resolve(p)), this._cancel);
            });
        } catch (e) {
            return;
        }
        if (this._destroyed)
            return;
        proxy._macosId = proxy.connect('g-properties-changed', () => this._render());
        this._devices.set(path, proxy);
        this._render();
    }

    _remove(path) {
        const proxy = this._devices.get(path);
        if (!proxy)
            return;
        proxy.disconnect(proxy._macosId);
        this._devices.delete(path);
        this._render();
    }

    _devicesList() {
        const out = [];
        const display = this._devices.get(DISPLAY);
        if (display?.IsPresent && display.Type === 2)
            out.push({icon: KINDS[2], name: this._laptop, pct: display.Percentage, state: display.State});
        for (const [path, d] of this._devices) {
            if (path === DISPLAY || d.PowerSupply || !(d.Type in KINDS) || d.Type === 2)
                continue;
            if (d.Percentage <= 0)
                continue;
            out.push({icon: KINDS[d.Type], name: d.Model || KIND_NAMES[d.Type], pct: d.Percentage, state: d.State});
        }
        return out;
    }

    _render() {
        const list = this._devicesList();
        if (this._list) {
            this._renderList(list.slice(0, LIST_MAX));
            return;
        }
        if ((list.length === 1) !== this._solo) {
            this.rebuild();   // a device came or went: other layout
            return;
        }
        if (this._solo && this.size === 'medium') {
            const [{name, state}] = list;
            this._soloName.text = name;
            this._soloState.text = state === CHARGING ? 'Charging' : state === FULL ? 'Fully Charged' : 'On Battery';
        }
        this._slots.forEach((slot, i) => {
            const dev = list[i];
            if (!dev) {
                slot.col.hide();
                return;
            }
            const charging = dev.state === CHARGING || dev.state === FULL;
            slot.ring.set(dev.pct / 100, dev.pct <= 20 && !charging ? RED : GREEN, dev.state === CHARGING);
            slot.icon.icon_name = dev.icon;
            slot.col.show();
            slot.text.text = `${Math.round(dev.pct)}%`;
        });
    }

    _renderList(list) {
        this._list.destroy_all_children();
        for (const dev of list) {
            const charging = dev.state === CHARGING || dev.state === FULL;
            const color = dev.pct <= 20 && !charging ? RED : GREEN;
            const row = this.box('macos-bat-row', {}, false);
            const ring = new Ring(36, 4);
            ring.center.child = new St.Icon({icon_name: dev.icon, style_class: 'macos-ring-icon-small'});
            ring.set(dev.pct / 100, color, dev.state === CHARGING);
            row.add_child(ring.actor);
            const mid = this.box('macos-bat-mid', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const top = this.box(null, {}, false);
            const name = label(dev.name, 'macos-bat-name', {x_expand: true});
            name.clutter_text.ellipsize = 3;
            top.add_child(name);
            top.add_child(label(`${Math.round(dev.pct)}%`, 'macos-bat-pct'));
            mid.add_child(top);
            const bar = new Bar(4);
            bar.set(dev.pct / 100, color);
            mid.add_child(bar.actor);
            row.add_child(mid);
            this._list.add_child(row);
        }
    }

    destroy() {
        this._destroyed = true;
        this._cancel.cancel();
        if (this._manager) {
            this._manager.disconnectSignal(this._addedId);
            this._manager.disconnectSignal(this._removedId);
        }
        for (const path of [...this._devices.keys()])
            this._remove(path);
        super.destroy();
    }
}
