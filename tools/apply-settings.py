#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Apply (or undo) the Blur my Shell, Dash to Dock and GNOME desktop settings for macOS Look.

    tools/apply-settings.py apply  BACKUP_DIR   back up the current values, then apply
    tools/apply-settings.py revert BACKUP_DIR   restore the backed-up values

Only the keys listed in settings/*.ini are touched; the four glass pipelines are
merged into Blur my Shell's existing pipelines rather than replacing them.
"""
import configparser, json, os, subprocess, sys
from gi.repository import Gio, GLib

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
EXT_DIRS = [os.path.expanduser('~/.local/share/gnome-shell/extensions'),
            '/usr/share/gnome-shell/extensions', '/usr/local/share/gnome-shell/extensions']
TARGETS = {  # ini file -> (extension uuid, base schema id)
    'blur-my-shell.ini': ('blur-my-shell@aunetx', 'org.gnome.shell.extensions.blur-my-shell'),
    'dash-to-dock.ini': ('dash-to-dock@micxgx.gmail.com', 'org.gnome.shell.extensions.dash-to-dock'),
    'desktop.ini': (None, ''),  # sections are full schema ids
}
DATA = os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share')
PIPELINES = os.path.join(ROOT, 'settings', 'blur-my-shell-pipelines.gvariant')


def schema_source(uuid):
    default = Gio.SettingsSchemaSource.get_default()
    for d in (EXT_DIRS if uuid else []):
        sd = os.path.join(d, uuid, 'schemas')
        if os.path.exists(os.path.join(sd, 'gschemas.compiled')):
            return Gio.SettingsSchemaSource.new_from_directory(sd, default, False)
    return default


def settings(src, sid):
    schema = src.lookup(sid, True)
    return Gio.Settings.new_full(schema, None, None) if schema else None


def each_key(ini_name):
    uuid, base = TARGETS[ini_name]
    src = schema_source(uuid)
    cp = configparser.ConfigParser(interpolation=None, delimiters=('=',))
    cp.optionxform = str
    cp.read(os.path.join(ROOT, 'settings', ini_name))
    for section in cp.sections():
        sid = base if section == '/' else f'{base}.{section}' if base else section
        s = settings(src, sid)
        if s is None:
            print(f'  skip {sid}: schema not found (is {uuid} installed?)')
            continue
        for key, text in cp.items(section):
            if s.props.settings_schema.has_key(key) and available(key, text):
                yield s, sid, key, text


def available(key, text):
    """Whether what a desktop key points to is installed."""
    value = GLib.Variant.parse(None, text, None, None)
    if value.get_type_string() != 's':
        return True
    v = value.get_string()
    if key == 'cursor-theme':
        dirs = [os.path.join(DATA, 'icons'), os.path.expanduser('~/.icons'), '/usr/share/icons']
        found = any(os.path.isdir(os.path.join(d, v, 'cursors')) for d in dirs)
    elif key.endswith('font-name') or key == 'titlebar-font':
        family = v.rsplit(' ', 1)[0].replace(' SemiBold', '')
        out = subprocess.run(['fc-list', ':', 'family'], capture_output=True, text=True).stdout
        found = family in {f.strip() for line in out.splitlines() for f in line.split(',')}
    elif key == 'theme-name':
        found = os.path.isdir(os.path.join(DATA, 'sounds', v))
    else:
        return True
    if not found:
        print(f'  skip {key}: {v} is not installed')
    return found


def user_value(s, key):
    """The user's own value as GVariant text, or None if the key is at its default."""
    v = s.get_user_value(key)
    return None if v is None else v.print_(True)


def apply(backup_dir):
    os.makedirs(backup_dir, exist_ok=True)
    applied = 0
    saved = {}
    for ini in TARGETS:
        for s, sid, key, text in each_key(ini):
            saved[f'{sid} {key}'] = user_value(s, key)
            applied = len(saved)
            s.set_value(key, GLib.Variant.parse(s.get_value(key).get_type(), text, None, None))
    # merge pipelines
    src = schema_source(TARGETS['blur-my-shell.ini'][0])
    root = settings(src, TARGETS['blur-my-shell.ini'][1])
    if root is not None:
        cur = root.get_value('pipelines')
        saved['org.gnome.shell.extensions.blur-my-shell pipelines'] = user_value(root, 'pipelines')
        merged = {cur.get_child_value(i).get_child_value(0).get_string(): cur.get_child_value(i)
                  for i in range(cur.n_children())}
        ours = GLib.Variant.parse(cur.get_type(), open(PIPELINES).read(), None, None)
        for i in range(ours.n_children()):
            merged[ours.get_child_value(i).get_child_value(0).get_string()] = ours.get_child_value(i)
        b = GLib.VariantBuilder.new(cur.get_type())
        for e in merged.values():
            b.add_value(e)
        root.set_value('pipelines', b.end())
    Gio.Settings.sync()
    path = os.path.join(backup_dir, 'settings.json')
    # keep the very first backup of every key, and add keys that are new in this version
    if os.path.exists(path):
        saved = {**saved, **json.load(open(path))}
    json.dump(saved, open(path, 'w'), indent=1)
    print(f'  applied {applied} settings')


def revert(backup_dir):
    path = os.path.join(backup_dir, 'settings.json')
    if not os.path.exists(path):
        print('  no settings backup found, nothing to restore')
        return
    saved = json.load(open(path))
    sources = {base: schema_source(uuid) for uuid, base in TARGETS.values()}
    for k, text in saved.items():
        sid, key = k.split(' ')
        base = max((b for b in sources if sid.startswith(b)), key=len)
        s = settings(sources[base], sid)
        if s is None:
            continue
        if text is None:  # was at its default before install
            s.reset(key)
        else:
            s.set_value(key, GLib.Variant.parse(s.get_value(key).get_type(), text, None, None))
    Gio.Settings.sync()
    print(f'  restored {len(saved)} settings')


if __name__ == '__main__':
    if len(sys.argv) != 3 or sys.argv[1] not in ('apply', 'revert'):
        sys.exit(__doc__)
    (apply if sys.argv[1] == 'apply' else revert)(sys.argv[2])
