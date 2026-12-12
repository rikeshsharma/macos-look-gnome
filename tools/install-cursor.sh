#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Download and install the "macOS" cursor theme (apple_cursor by ful1e5, GPL-3.0)
# to ~/.local/share/icons/macOS. Pinned to one release and checked by SHA-256.
#   tools/install-cursor.sh            install (does nothing if already there)
#   tools/install-cursor.sh --remove   remove it again
set -euo pipefail

VERSION=v2.0.1
URL=https://github.com/ful1e5/apple_cursor/releases/download/$VERSION/macOS.tar.xz
SHA256=9c6e5e13b068ce51a9e90a9abd6ce232ec7d25d4ceb05aa8ac76efbb99c76762
ICONS=${XDG_DATA_HOME:-$HOME/.local/share}/icons
DEST=$ICONS/macOS

if [ "${1:-}" = --remove ]; then
    # only remove the copy this script installed
    if grep -q "macOS ($VERSION)" "$DEST/index.theme" 2>/dev/null; then rm -rf "$DEST"; fi
    exit 0
fi
if [ -f "$DEST/cursors/left_ptr" ]; then exit 0; fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fsSL -o "$TMP/macOS.tar.xz" "$URL"
echo "$SHA256  $TMP/macOS.tar.xz" | sha256sum -c --quiet -
tar -xJf "$TMP/macOS.tar.xz" -C "$TMP" ./macOS
mkdir -p "$ICONS"
rm -rf "$DEST"
mv "$TMP/macOS" "$DEST"
