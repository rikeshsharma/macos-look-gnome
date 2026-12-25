#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Remove macOS Look for GNOME and restore what install.sh backed up.
# (The login-screen part, if installed, is removed separately with sudo:
#  extensions/macos-lockscreen@rikeshsharma/uninstall-login-screen.sh)
set -euo pipefail

SRC=$(cd "$(dirname "$0")" && pwd)
EXT_DIR=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions
CONF=${XDG_CONFIG_HOME:-$HOME/.config}
BACKUP=${XDG_DATA_HOME:-$HOME/.local/share}/macos-look-gnome/backup

UUIDS=()
for d in "$SRC"/extensions/*/; do UUIDS+=("$(basename "$d")"); done

echo "Disabling extensions"
python3 -I - "${UUIDS[@]}" <<'EOF'
import sys
from gi.repository import Gio
s = Gio.Settings.new('org.gnome.shell')
s.set_strv('enabled-extensions', [u for u in s.get_strv('enabled-extensions') if u not in sys.argv[1:]])
Gio.Settings.sync()
EOF

# The clipboard extension gives Super+V back to Notifications when it is turned off.
# Do it here too, in case GNOME Shell was not running to do it.
sleep 1
CLIP=/org/gnome/shell/extensions/macos-clipboard/
taken=$(dconf read "${CLIP}message-tray-taken" 2>/dev/null || true)
if [ -n "$taken" ] && [ "$taken" != "@as []" ]; then
    echo "Giving Super+V back to Notifications"
    python3 -I - "$taken" <<'EOF'
import sys
from gi.repository import Gio, GLib
taken = GLib.Variant.parse(GLib.VariantType.new('as'), sys.argv[1], None, None).unpack()
s = Gio.Settings.new('org.gnome.shell.keybindings')
tray = s.get_strv('toggle-message-tray')
s.set_strv('toggle-message-tray', [a for a in taken if a not in tray] + tray)
Gio.Settings.sync()
EOF
fi
dconf reset -f "$CLIP" 2>/dev/null || true

# Spotlight likewise gives Super+Space back to "switch input source".
SPOT=/org/gnome/shell/extensions/macos-spotlight/
taken=$(dconf read "${SPOT}input-source-taken" 2>/dev/null || true)
if [ -n "$taken" ] && [ "$taken" != "@as []" ]; then
    echo "Giving Super+Space back to input source switching"
    python3 -I - "$taken" <<'EOF'
import sys
from gi.repository import Gio, GLib
taken = GLib.Variant.parse(GLib.VariantType.new('as'), sys.argv[1], None, None).unpack()
s = Gio.Settings.new('org.gnome.desktop.wm.keybindings')
cur = s.get_strv('switch-input-source')
s.set_strv('switch-input-source', [a for a in taken if a not in cur] + cur)
Gio.Settings.sync()
EOF
fi
dconf reset -f "$SPOT" 2>/dev/null || true

# The shortcuts extension gives Super+H back to Minimize and Super+Q back to Dash to Dock.
# The screenshots extension gives Super+Shift+3/4/5 back to Dash to Dock.
for KEYS in /org/gnome/shell/extensions/macos-shortcuts/ /org/gnome/shell/extensions/macos-screenshots/; do
taken=$(dconf read "${KEYS}taken" 2>/dev/null || true)
if [ -n "$taken" ] && [ "$taken" != "'{}'" ]; then
    echo "Giving back the shortcuts taken from Minimize and Dash to Dock"
    python3 -I - "$taken" <<'EOF'
import json, sys
from gi.repository import Gio, GLib
taken = json.loads(GLib.Variant.parse(GLib.VariantType.new('s'), sys.argv[1], None, None).unpack() or '{}')
source = Gio.SettingsSchemaSource.get_default()
for ident, accels in taken.items():
    schema, key = ident.split(' ')
    found = source.lookup(schema, True)
    if not found or not found.has_key(key):
        continue
    s = Gio.Settings.new(schema)
    cur = s.get_strv(key)
    s.set_strv(key, [a for a in accels if a not in cur] + cur)
Gio.Settings.sync()
EOF
fi
dconf reset -f "$KEYS" 2>/dev/null || true
done
dconf reset -f /org/gnome/shell/extensions/macos-hot-corners/ 2>/dev/null || true
# End a Focus mode that is still on, so notifications come back.
if [ -n "$(dconf read /org/gnome/shell/extensions/macos-focus/active 2>/dev/null | tr -d "'")" ]; then
    gsettings set org.gnome.desktop.notifications show-banners true
fi
dconf reset -f /org/gnome/shell/extensions/macos-focus/ 2>/dev/null || true

echo "Removing extensions"
for uuid in "${UUIDS[@]}"; do rm -rf "${EXT_DIR:?}/$uuid"; echo "  $uuid"; done

echo "Removing widget data and clipboard history"
for d in macos-widgets macos-clipboard; do
    rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/${d:?}"
    echo "  ${XDG_DATA_HOME:-$HOME/.local/share}/$d"
done

echo "Removing GTK 3/4 app styling"
for v in gtk-3.0 gtk-4.0; do
    f=$CONF/$v/gtk.css
    [ -f "$f" ] || continue
    python3 -I - "$f" <<'EOF'
import re, sys
p = sys.argv[1]
s = open(p).read()
s = re.sub(r'\n*/\* >>> macos-look-gnome >>>.*?/\* <<< macos-look-gnome <<< \*/\n?', '\n', s, flags=re.S)
open(p, 'w').write(s.strip('\n') + '\n' if s.strip() else '')
EOF
    echo "  $f"
done

echo "Restoring Blur my Shell, Dash to Dock and desktop settings"
python3 -I "$SRC/tools/apply-settings.py" revert "$BACKUP"

echo "Removing the macOS cursor and sounds"
DATA=${XDG_DATA_HOME:-$HOME/.local/share}
rm -f "$DATA/applications/org.gnome.NautilusPreviewer.desktop" "$DATA/applications/macos-widgets-edit.desktop" \
    "$DATA/applications/macos-hot-corners.desktop" "$DATA/applications/macos-focus.desktop" "$DATA/applications/io.github.rikeshsharma.Markup.desktop"
rm -rf "$DATA/sounds/macos-look"
"$SRC/tools/install-cursor.sh" --remove

[ -d "$BACKUP" ] && rm -rf "$BACKUP"
echo
echo "Done. Log out and back in to finish."
