#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Put the stock Ubuntu boot screen back.
#
#   sudo ./uninstall-boot-screen.sh
set -eu

DEST=/usr/share/plymouth/themes/macos-boot

if [ "$(id -u)" -ne 0 ]; then
    echo "Run this with sudo." >&2
    exit 1
fi

update-alternatives --remove default.plymouth "$DEST/macos-boot.plymouth" || true
update-alternatives --auto default.plymouth
rm -rf "$DEST"
update-initramfs -u

echo "Done. The stock boot screen returns at the next restart."
