#!/usr/bin/python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Keep the login screen wallpaper the same as the desktop wallpaper.

The login screen runs as the "gdm" user, which cannot read your home
folder, so install-login-screen.sh gives you a system folder for the
picture. This copies the desktop wallpaper there now and every time it
changes: when you pick another picture, switch light/dark, or something
rewrites the same file (as "Set as Background" does with
~/.config/background).

Runs as a user service (macos-login-wallpaper.service). With --once it
copies once and exits.
"""
import os
import sys
import tempfile

import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

DEST = '/usr/share/backgrounds/macos-login/wallpaper'
DEBOUNCE_MS = 1000  # wait for a file that is still being written


def log(msg):
    print(msg, flush=True)


class Syncer:
    def __init__(self):
        self.bg = Gio.Settings.new('org.gnome.desktop.background')
        self.iface = Gio.Settings.new('org.gnome.desktop.interface')
        self.file_monitor = None
        self.watched = None
        self.pending = 0

    def current_path(self):
        dark = self.iface.get_string('color-scheme') == 'prefer-dark'
        uri = self.bg.get_string('picture-uri-dark' if dark else 'picture-uri')
        if not uri and dark:
            uri = self.bg.get_string('picture-uri')
        if not uri:
            return None
        return Gio.File.new_for_uri(uri).get_path()

    def sync(self):
        src = self.current_path()
        if not src or not os.path.isfile(src):
            log(f'Wallpaper not found: {src}')
            return
        if src.endswith('.xml'):
            log(f'Slideshow wallpapers are not supported: {src}')
            return
        with open(src, 'rb') as f:
            data = f.read()
        try:
            with open(DEST, 'rb') as f:
                if f.read() == data:
                    return
        except FileNotFoundError:
            pass
        # Write beside the target and rename, so the login screen never
        # sees half a picture.
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(DEST), prefix='.wallpaper-')
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
            os.chmod(tmp, 0o644)
            os.replace(tmp, DEST)
        except BaseException:
            os.unlink(tmp)
            raise
        log(f'Login screen wallpaper updated from {src}')

    # Watch the current wallpaper file for rewrites in place
    def watch_file(self):
        path = self.current_path()
        if path == self.watched:
            return
        if self.file_monitor:
            self.file_monitor.cancel()
            self.file_monitor = None
        self.watched = path
        if path:
            self.file_monitor = Gio.File.new_for_path(path).monitor_file(
                Gio.FileMonitorFlags.WATCH_MOVES, None)
            self.file_monitor.connect('changed', lambda *a: self.queue())

    def queue(self):
        if self.pending:
            GLib.source_remove(self.pending)
        self.pending = GLib.timeout_add(DEBOUNCE_MS, self.run_queued)

    def run_queued(self):
        self.pending = 0
        self.watch_file()
        try:
            self.sync()
        except OSError as e:
            log(f'Could not update the login screen wallpaper: {e}')
        return GLib.SOURCE_REMOVE

    def run(self):
        for key in ('picture-uri', 'picture-uri-dark'):
            self.bg.connect(f'changed::{key}', lambda *a: self.queue())
        self.iface.connect('changed::color-scheme', lambda *a: self.queue())
        self.watch_file()
        self.run_queued()
        GLib.MainLoop().run()


if __name__ == '__main__':
    s = Syncer()
    if '--once' in sys.argv:
        s.sync()
    else:
        s.run()
