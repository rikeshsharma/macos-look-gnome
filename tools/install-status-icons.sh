#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Install the Mac-weight menu bar status icons (tools/make-status-icons.py).
#
#   tools/install-status-icons.sh            install and switch to them
#   tools/install-status-icons.sh --remove   switch back and remove them
#
# They come as a small icon theme, "macOS-Look", that holds only the status
# icons and inherits your current icon theme for everything else. The theme
# you had is kept in the theme's index (X-Previous-Theme) for --remove.
set -eu

DEST=${XDG_DATA_HOME:-$HOME/.local/share}/icons/macOS-Look
KEY="org.gnome.desktop.interface icon-theme"
current=$(gsettings get $KEY | tr -d "'")

if [ "${1:-}" = "--remove" ]; then
    prev=$(sed -n 's/^X-Previous-Theme=//p' "$DEST/index.theme" 2>/dev/null || true)
    [ "$current" = macOS-Look ] && gsettings set $KEY "${prev:-Adwaita}"
    rm -rf "$DEST"
    echo "Removed. Icon theme: $(gsettings get $KEY)"
    exit 0
fi

# Re-installing: keep inheriting the theme from before the first install
if [ "$current" = macOS-Look ]; then
    current=$(sed -n 's/^X-Previous-Theme=//p' "$DEST/index.theme" 2>/dev/null || echo Adwaita)
fi

INHERITS=$current python3 "$(dirname "$0")/make-status-icons.py" "$DEST"
echo "X-Previous-Theme=$current" >> "$DEST/index.theme"
gsettings set $KEY macOS-Look
echo "Icon theme: macOS-Look (status icons), everything else from $current"
