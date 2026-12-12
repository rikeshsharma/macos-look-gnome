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

rm -f /usr/share/gdm/dconf/95-macos-login
rm -rf /usr/share/gnome-shell/extensions/macos-lockscreen@rikeshsharma
rm -rf /usr/share/backgrounds/macos-login
/usr/share/gdm/generate-config

echo "Done. The stock login screen returns at the next log out."
