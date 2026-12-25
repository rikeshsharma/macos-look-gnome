#!/usr/bin/env -S gjs -m
// SPDX-License-Identifier: GPL-2.0-or-later
// Markup: draw on a screenshot. Pen, arrow, box, text and crop; undo; copy; save.
//   gjs -m markup.js FILE.png
import Adw from 'gi://Adw?version=1';
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {programArgs, programInvocationName} from 'system';

const APP_ID = 'io.github.rikeshsharma.Markup';
const TOOLS = [
    ['pen', 'document-edit-symbolic', 'Pen (P)', Gdk.KEY_p],
    ['arrow', 'go-next-symbolic', 'Arrow (A)', Gdk.KEY_a],
    ['box', 'checkbox-symbolic', 'Box (B)', Gdk.KEY_b],
    ['text', 'insert-text-symbolic', 'Text (T)', Gdk.KEY_t],
    ['crop', 'edit-cut-symbolic', 'Crop (C)', Gdk.KEY_c],
];
const COLORS = [['Red', '#ff3b30'], ['Yellow', '#ffcc00'], ['Green', '#34c759'], ['Blue', '#007aff'], ['Black', '#000000'], ['White', '#ffffff']];

class Markup {
    constructor(app, path) {
        this.path = path;
        this.image = Cairo.ImageSurface.createFromPNG(path);
        this.w = this.image.getWidth();
        this.h = this.image.getHeight();
        this.marks = [];       // finished marks, in image pixels, in order; crops too
        this.current = null;
        this.tool = 'pen';
        this.color = COLORS[0][1];
        this.saved = 0;        // how many marks the file already has
        this.build(app);
    }

    // the part of the image left after the last crop
    get view() {
        return this.marks.findLast(m => m.tool === 'crop')?.rect ?? [0, 0, this.w, this.h];
    }

    // image pixels -> widget: {scale, ox, oy}
    fit() {
        const [x, y, w, h] = this.view;
        const aw = this.area.get_width(), ah = this.area.get_height();
        const scale = Math.min(aw / w, ah / h, 1);
        return {scale, ox: (aw - w * scale) / 2 - x * scale, oy: (ah - h * scale) / 2 - y * scale};
    }

    toImage(px, py) {
        const {scale, ox, oy} = this.fit();
        const [x, y, w, h] = this.view;
        return [Math.max(x, Math.min(x + w, (px - ox) / scale)), Math.max(y, Math.min(y + h, (py - oy) / scale))];
    }

    get stroke() {
        return Math.max(3, Math.min(this.w, this.h) / 160);
    }

    build(app) {
        const header = new Adw.HeaderBar();
        const tools = new Gtk.Box({css_classes: ['linked']});
        this.toolButtons = {};
        let first = null;
        for (const [id, icon_name, tooltip_text] of TOOLS) {
            const b = new Gtk.ToggleButton({icon_name, tooltip_text, group: first, active: id === this.tool});
            first ??= b;
            b.connect('toggled', () => {
                if (b.active)
                    this.tool = id;
            });
            tools.append(b);
            this.toolButtons[id] = b;
        }
        header.pack_start(tools);

        const colors = new Gtk.Box({spacing: 2, margin_start: 6});
        first = null;
        for (const [name, color] of COLORS) {
            const b = new Gtk.ToggleButton({
                tooltip_text: name, group: first, active: color === this.color, css_classes: ['flat', 'circular'],
                child: new Gtk.DrawingArea({
                    content_width: 16, content_height: 16, halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER,
                }),
            });
            first ??= b;
            b.child.set_draw_func((_a, cr) => {
                this.setColor(cr, color);
                cr.arc(8, 8, 7, 0, 2 * Math.PI);
                cr.fillPreserve();
                cr.setSourceRGBA(0.5, 0.5, 0.5, 0.6);
                cr.setLineWidth(1);
                cr.stroke();
                cr.$dispose();
            });
            b.connect('toggled', () => {
                if (b.active)
                    this.color = color;
            });
            colors.append(b);
        }
        header.pack_start(colors);

        const done = new Gtk.Button({label: 'Done', tooltip_text: 'Save and close (Enter)', css_classes: ['suggested-action']});
        done.connect('clicked', () => this.finish());
        header.pack_end(done);
        const copy = new Gtk.Button({icon_name: 'edit-copy-symbolic', tooltip_text: 'Copy (Ctrl+C)'});
        copy.connect('clicked', () => this.copy());
        header.pack_end(copy);
        this.undoButton = new Gtk.Button({icon_name: 'edit-undo-symbolic', tooltip_text: 'Undo (Ctrl+Z)', sensitive: false});
        this.undoButton.connect('clicked', () => this.undo());
        header.pack_end(this.undoButton);

        this.area = new Gtk.DrawingArea({
            hexpand: true, vexpand: true, margin_top: 12, margin_bottom: 12, margin_start: 12, margin_end: 12,
        });
        this.area.set_cursor_from_name('crosshair');
        this.area.set_draw_func((_a, cr) => {
            const {scale, ox, oy} = this.fit();
            cr.translate(ox, oy);
            cr.scale(scale, scale);
            this.paint(cr, true);
            cr.$dispose();
        });
        const drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', (_g, x, y) => {
            this.start = [x, y];
            this.begin(...this.toImage(x, y));
        });
        drag.connect('drag-update', (_g, dx, dy) => this.update(...this.toImage(this.start[0] + dx, this.start[1] + dy)));
        drag.connect('drag-end', (_g, dx, dy) => this.end(...this.toImage(this.start[0] + dx, this.start[1] + dy)));
        this.area.add_controller(drag);

        const content = new Adw.ToolbarView({content: this.area});
        content.add_top_bar(header);
        this.toasts = new Adw.ToastOverlay({child: content});
        this.window = new Adw.ApplicationWindow({
            application: app, content: this.toasts, title: 'Markup',
            default_width: Math.max(620, Math.min(1200, this.w + 24)),
            default_height: Math.max(360, Math.min(820, this.h + 72)),
        });
        // before the focused button, which would take Enter for itself
        const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        keys.connect('key-pressed', (_c, key, _code, mods) => this.key(key, mods & Gdk.ModifierType.CONTROL_MASK));
        this.window.add_controller(keys);
        this.window.connect('close-request', () => this.askToSave());
        this.window.present();
    }

    key(key, ctrl) {
        if (this.window.visible_dialog || this.window.get_focus() instanceof Gtk.Editable)
            return Gdk.EVENT_PROPAGATE;
        if (ctrl && key === Gdk.KEY_z)
            this.undo();
        else if (ctrl && key === Gdk.KEY_c)
            this.copy();
        else if (ctrl && key === Gdk.KEY_s)
            this.save();
        else if (key === Gdk.KEY_Escape)
            this.window.close();
        else if (key === Gdk.KEY_Return || key === Gdk.KEY_KP_Enter)
            this.finish();
        else if (!ctrl && TOOLS.some(t => t[3] === key))
            this.toolButtons[TOOLS.find(t => t[3] === key)[0]].active = true;
        else
            return Gdk.EVENT_PROPAGATE;
        return Gdk.EVENT_STOP;
    }

    // ---- drawing ----

    begin(x, y) {
        if (this.tool === 'text')
            return;
        this.current = {tool: this.tool, color: this.color, points: [[x, y]]};
    }

    update(x, y) {
        const {points, tool} = this.current ?? {};
        if (!points)
            return;
        if (tool === 'pen')
            points.push([x, y]);
        else
            points[1] = [x, y];
        this.area.queue_draw();
    }

    end(x, y) {
        if (this.tool === 'text' && !this.current) {
            this.askText(x, y);
            return;
        }
        const mark = this.current;
        this.current = null;
        if (!mark)
            return;
        if (mark.tool === 'pen') {
            this.add(mark);
        } else if (mark.points.length > 1) {
            const [[ax, ay], [bx, by]] = mark.points;
            if (mark.tool === 'crop') {
                mark.rect = [Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by)].map(Math.round);
                if (mark.rect[2] < 10 || mark.rect[3] < 10) {
                    this.area.queue_draw();
                    return;
                }
            }
            if (Math.hypot(ax - bx, ay - by) > 3)
                this.add(mark);
        }
        this.area.queue_draw();
    }

    askText(x, y) {
        const entry = new Gtk.Entry({placeholder_text: 'Text', width_chars: 24});
        const popover = new Gtk.Popover({child: entry});
        popover.set_parent(this.area);
        const {scale, ox, oy} = this.fit();
        popover.set_pointing_to(new Gdk.Rectangle({x: Math.round(x * scale + ox), y: Math.round(y * scale + oy), width: 1, height: 1}));
        entry.connect('activate', () => {
            if (entry.text.trim())
                this.add({tool: 'text', color: this.color, points: [[x, y]], text: entry.text});
            popover.popdown();
        });
        popover.connect('closed', () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            popover.unparent();
            return GLib.SOURCE_REMOVE;
        }));
        popover.popup();
        entry.grab_focus();
    }

    add(mark) {
        this.marks.push(mark);
        this.undoButton.sensitive = true;
        this.area.queue_draw();
    }

    undo() {
        this.marks.pop();
        this.undoButton.sensitive = this.marks.length > 0;
        this.area.queue_draw();
    }

    setColor(cr, hex) {
        const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
        cr.setSourceRGBA(r, g, b, 1);
    }

    paint(cr, live = false) {
        const [x, y, w, h] = this.view;
        cr.rectangle(x, y, w, h);
        cr.clip();
        cr.setSourceSurface(this.image, 0, 0);
        cr.paint();
        for (const mark of this.marks)
            this.paintMark(cr, mark);
        if (!live || !this.current)
            return;
        if (this.current.tool === 'crop' && this.current.points.length > 1) {
            const [[ax, ay], [bx, by]] = this.current.points;
            cr.setFillRule(Cairo.FillRule.EVEN_ODD);
            cr.rectangle(x, y, w, h);
            cr.rectangle(Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by));
            cr.setSourceRGBA(0, 0, 0, 0.5);
            cr.fill();
        } else {
            this.paintMark(cr, this.current);
        }
    }

    paintMark(cr, {tool, color, points, text}) {
        if (tool === 'crop')
            return;
        this.setColor(cr, color);
        cr.setLineWidth(this.stroke);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        const [[ax, ay]] = points;
        const [bx, by] = points[1] ?? points[0];
        if (tool === 'pen') {
            cr.moveTo(ax, ay);
            // through the middles of the segments: smooth instead of angular
            for (let i = 1; i < points.length - 1; i++) {
                const [px, py] = points[i], [nx, ny] = points[i + 1];
                const mx = (px + nx) / 2, my = (py + ny) / 2;
                const [cx, cy] = cr.getCurrentPoint();
                cr.curveTo(cx + (px - cx) * 2 / 3, cy + (py - cy) * 2 / 3, mx + (px - mx) * 2 / 3, my + (py - my) * 2 / 3, mx, my);
            }
            cr.lineTo(...points.at(-1));
            cr.stroke();
        } else if (tool === 'box') {
            cr.rectangle(Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by));
            cr.stroke();
        } else if (tool === 'arrow') {
            const angle = Math.atan2(by - ay, bx - ax), head = Math.min(this.stroke * 5, Math.hypot(bx - ax, by - ay));
            cr.moveTo(ax, ay);
            cr.lineTo(bx - Math.cos(angle) * head * 0.6, by - Math.sin(angle) * head * 0.6);
            cr.stroke();
            cr.moveTo(bx, by);
            for (const side of [-0.45, 0.45])
                cr.lineTo(bx - Math.cos(angle + side) * head, by - Math.sin(angle + side) * head);
            cr.closePath();
            cr.fill();
        } else if (tool === 'text') {
            cr.selectFontFace('Inter', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
            cr.setFontSize(Math.max(16, this.stroke * 6));
            cr.moveTo(ax, ay);
            cr.showText(text);
        }
    }

    // ---- output ----

    render(path) {
        const [x, y, w, h] = this.view;
        const out = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h);
        const cr = new Cairo.Context(out);
        cr.translate(-x, -y);
        this.paint(cr);
        cr.$dispose();
        out.flush();
        out.writeToPNG(path);
    }

    // Written next to the file first, so a failure can't leave half a picture.
    save() {
        const temp = `${this.path}.markup-tmp`;
        try {
            this.render(temp);
            Gio.File.new_for_path(temp).move(Gio.File.new_for_path(this.path), Gio.FileCopyFlags.OVERWRITE, null, null);
            this.saved = this.marks.length;
            return true;
        } catch (e) {
            GLib.unlink(temp);
            this.toasts.add_toast(new Adw.Toast({title: `Not saved: ${e.message}`}));
            return false;
        }
    }

    copy() {
        const [file, stream] = Gio.File.new_tmp('markup-XXXXXX.png');
        stream.close(null);
        this.render(file.get_path());
        const [, bytes] = file.load_contents(null);
        file.delete(null);
        this.window.get_clipboard().set_content(Gdk.ContentProvider.new_for_bytes('image/png', new GLib.Bytes(bytes)));
        this.toasts.add_toast(new Adw.Toast({title: 'Copied', timeout: 2}));
    }

    finish() {
        if (this.marks.length === this.saved || this.save())
            this.window.destroy();
    }

    askToSave() {
        if (this.marks.length === this.saved)
            return false;
        const dialog = new Adw.AlertDialog({heading: 'Save your changes?', body: 'They replace the original screenshot.'});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('discard', 'Don’t Save');
        dialog.add_response('save', 'Save');
        dialog.set_response_appearance('discard', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.set_response_appearance('save', Adw.ResponseAppearance.SUGGESTED);
        dialog.default_response = 'save';
        dialog.connect('response', (_d, response) => {
            if (response === 'save')
                this.finish();
            else if (response === 'discard')
                this.window.destroy();
        });
        dialog.present(this.window);
        return true;
    }
}

GLib.set_prgname(APP_ID);
GLib.set_application_name('Markup');
const app = new Adw.Application({application_id: APP_ID, flags: Gio.ApplicationFlags.HANDLES_OPEN | Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => printerr('Usage: markup.js FILE.png'));
app.connect('open', (_app, files) => {
    for (const file of files) {
        try {
            new Markup(app, file.get_path());
        } catch (e) {
            printerr(`Markup: cannot open ${file.get_path()}: ${e.message}`);
        }
    }
});
app.run([programInvocationName, ...programArgs]);
