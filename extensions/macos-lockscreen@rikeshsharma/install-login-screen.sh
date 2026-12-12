#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Apply the macOS-style look to the GDM login screen.
#
#   sudo ./install-login-screen.sh [wallpaper.jpg]
#
# The login screen runs as the "gdm" user, which cannot read your home
# folder, so this copies the extension and a wallpaper into system folders
# and turns them on in GDM's settings. Run it again after changing the
# extension. Undo with uninstall-login-screen.sh.
#
# Without a wallpaper argument the login screen follows your desktop
# wallpaper: a user service (macos-login-wallpaper.service) copies it into
# the system folder whenever it changes, no sudo needed. With an argument
# that picture stays put and the service is turned off.
set -eu

UUID=macos-lockscreen@rikeshsharma
SRC_DIR=$(cd "$(dirname "$0")" && pwd)
EXT_DEST=/usr/share/gnome-shell/extensions/$UUID
WALL_DIR=/usr/share/backgrounds/macos-login
DCONF_FILE=/usr/share/gdm/dconf/95-macos-login
SERVICE=macos-login-wallpaper.service

if [ "$(id -u)" -ne 0 ]; then
    echo "Run this with sudo." >&2
    exit 1
fi

TARGET_USER=${SUDO_USER:-}
USER_HOME=$(getent passwd "${TARGET_USER:-root}" | cut -d: -f6)
UNIT_DIR=$USER_HOME/.config/systemd/user

# Wallpaper: argument, else the desktop wallpaper of the user running sudo
if [ $# -ge 1 ]; then
    WALL_SRC=$1
    FOLLOW=no
else
    WALL_SRC=$USER_HOME/.config/background
    FOLLOW=yes
fi
if [ ! -f "$WALL_SRC" ]; then
    echo "Wallpaper not found: $WALL_SRC" >&2
    exit 1
fi

echo "Installing extension to $EXT_DEST"
install -d -m 755 "$EXT_DEST"
install -m 644 "$SRC_DIR/extension.js" "$SRC_DIR/stylesheet.css" "$SRC_DIR/metadata.json" "$EXT_DEST/"
install -m 755 "$SRC_DIR/sync-login-wallpaper.py" "$EXT_DEST/"

echo "Copying wallpaper from $WALL_SRC"
install -d -m 755 "$WALL_DIR"
install -m 644 "$WALL_SRC" "$WALL_DIR/wallpaper"

if [ "$FOLLOW" = yes ] && [ -n "$TARGET_USER" ]; then
    # Let the user's service replace the picture without sudo
    echo "Login screen wallpaper will follow $TARGET_USER's desktop wallpaper"
    chown -R "$TARGET_USER:" "$WALL_DIR"
    install -d -o "$TARGET_USER" -g "$(id -gn "$TARGET_USER")" \
        "$USER_HOME/.config/systemd" "$UNIT_DIR"
    cat > "$UNIT_DIR/$SERVICE" <<EOF
[Unit]
Description=Keep the login screen wallpaper the same as the desktop wallpaper
After=graphical-session.target
PartOf=graphical-session.target

[Service]
ExecStart=/usr/bin/python3 $EXT_DEST/sync-login-wallpaper.py
Restart=on-failure
RestartSec=5

[Install]
WantedBy=graphical-session.target
EOF
    chown "$TARGET_USER:" "$UNIT_DIR/$SERVICE"
    systemctl --user -M "$TARGET_USER@" daemon-reload || true
    systemctl --user -M "$TARGET_USER@" enable --now "$SERVICE" ||
        echo "Could not start it; run: systemctl --user enable --now $SERVICE"
else
    chown -R root:root "$WALL_DIR"
    if [ -f "$UNIT_DIR/$SERVICE" ]; then
        systemctl --user -M "$TARGET_USER@" disable --now "$SERVICE" || true
        rm -f "$UNIT_DIR/$SERVICE"
    fi
fi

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
