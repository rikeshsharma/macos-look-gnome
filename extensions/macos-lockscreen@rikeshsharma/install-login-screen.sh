#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Apply the macOS-style look to the GDM login screen.
#
#   sudo ./install-login-screen.sh [wallpaper.jpg]
#
# The login screen runs as the "gdm" user, which cannot read your home
# folder, so this copies the extension and a wallpaper into system folders
# and turns them on in GDM's settings. Run it again after changing the
# extension or your wallpaper. Undo with uninstall-login-screen.sh.
set -eu

UUID=macos-lockscreen@rikeshsharma
SRC_DIR=$(cd "$(dirname "$0")" && pwd)
EXT_DEST=/usr/share/gnome-shell/extensions/$UUID
WALL_DIR=/usr/share/backgrounds/macos-login
DCONF_FILE=/usr/share/gdm/dconf/95-macos-login

if [ "$(id -u)" -ne 0 ]; then
    echo "Run this with sudo." >&2
    exit 1
fi

# Wallpaper: argument, else the desktop wallpaper of the user running sudo
if [ $# -ge 1 ]; then
    WALL_SRC=$1
else
    USER_HOME=$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)
    WALL_SRC=$USER_HOME/.config/background
fi
if [ ! -f "$WALL_SRC" ]; then
    echo "Wallpaper not found: $WALL_SRC" >&2
    exit 1
fi

echo "Installing extension to $EXT_DEST"
install -d -m 755 "$EXT_DEST"
install -m 644 "$SRC_DIR/extension.js" "$SRC_DIR/stylesheet.css" "$SRC_DIR/metadata.json" "$EXT_DEST/"

echo "Copying wallpaper from $WALL_SRC"
install -d -m 755 "$WALL_DIR"
install -m 644 "$WALL_SRC" "$WALL_DIR/wallpaper"

echo "Writing GDM settings to $DCONF_FILE"
cat > "$DCONF_FILE" <<EOF
# macOS-style login screen (installed by $UUID/install-login-screen.sh)

[org/gnome/shell]
enabled-extensions=['$UUID']

[com/ubuntu/login-screen]
background-picture-uri='file://$WALL_DIR/wallpaper'
background-size='cover'

[org/gnome/desktop/interface]
font-name='Inter 11'
clock-format='24h'
color-scheme='prefer-dark'
EOF
chmod 644 "$DCONF_FILE"

echo "Rebuilding GDM settings"
/usr/share/gdm/generate-config

echo "Done. Log out to see the new login screen."
