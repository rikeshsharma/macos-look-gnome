#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Put the GDM login screen back to stock.
#
#   sudo ./uninstall-login-screen.sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
    echo "Run this with sudo." >&2
    exit 1
fi

# Stop the service that keeps the login wallpaper in step with the desktop
if [ -n "${SUDO_USER:-}" ]; then
    UNIT=$(getent passwd "$SUDO_USER" | cut -d: -f6)/.config/systemd/user/macos-login-wallpaper.service
    if [ -f "$UNIT" ]; then
        systemctl --user -M "$SUDO_USER@" disable --now macos-login-wallpaper.service || true
        rm -f "$UNIT"
        systemctl --user -M "$SUDO_USER@" daemon-reload || true
    fi
fi

rm -f /usr/share/gdm/dconf/95-macos-login
rm -rf /usr/share/gnome-shell/extensions/macos-lockscreen@rikeshsharma
rm -rf /usr/share/backgrounds/macos-login
/usr/share/gdm/generate-config

echo "Done. The stock login screen returns at the next log out."
