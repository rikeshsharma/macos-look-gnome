#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Make the boot screen Mac-style: white Ubuntu logo on black with a thin
# progress bar.
#
#   sudo ./install-boot-screen.sh
#
# Copies the theme to /usr/share/plymouth/themes/macos-boot, makes it the
# default and rebuilds the initramfs (the boot screen runs from there).
# Shows at the next boot. Undo with uninstall-boot-screen.sh.
set -eu

SRC_DIR=$(cd "$(dirname "$0")" && pwd)/macos-boot
DEST=/usr/share/plymouth/themes/macos-boot

if [ "$(id -u)" -ne 0 ]; then
    echo "Run this with sudo." >&2
    exit 1
fi

echo "Installing theme to $DEST"
install -d -m 755 "$DEST"
install -m 644 "$SRC_DIR"/*.png "$SRC_DIR/macos-boot.script" "$SRC_DIR/macos-boot.plymouth" "$DEST/"

echo "Making it the default boot screen"
update-alternatives --install /usr/share/plymouth/themes/default.plymouth \
    default.plymouth "$DEST/macos-boot.plymouth" 150
update-alternatives --set default.plymouth "$DEST/macos-boot.plymouth"

echo "Rebuilding the initramfs (takes a minute)"
update-initramfs -u

echo "Done. Restart to see the new boot screen."
