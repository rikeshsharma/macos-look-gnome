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

echo "Removing extensions"
for uuid in "${UUIDS[@]}"; do rm -rf "${EXT_DIR:?}/$uuid"; echo "  $uuid"; done

echo "Removing widget data (layout, screen time, last weather location)"
WIDGET_DATA=${XDG_DATA_HOME:-$HOME/.local/share}/macos-widgets
rm -rf "${WIDGET_DATA:?}"
echo "  $WIDGET_DATA"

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

echo "Restoring Blur my Shell and Dash to Dock settings"
python3 -I "$SRC/tools/apply-settings.py" revert "$BACKUP"

[ -d "$BACKUP" ] && rm -rf "$BACKUP"
echo
echo "Done. Log out and back in to finish."
