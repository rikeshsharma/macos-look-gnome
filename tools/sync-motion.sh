#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Copy the shared motion.js to every extension that uses it (--check: only compare).
cd "$(dirname "$0")/../extensions" || exit 1
SRC=macos-glass-shell@rikeshsharma/motion.js
for e in macos-spotlight macos-clipboard macos-widgets macos-minimize macos-notifications macos-screenshots macos-dock-previews; do
    dest=$e@rikeshsharma/motion.js
    if [ "$1" = --check ]; then cmp "$SRC" "$dest" || exit 1; else cp "$SRC" "$dest"; fi
done
