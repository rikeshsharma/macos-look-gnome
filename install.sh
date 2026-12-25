#!/bin/bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Install macOS Look for GNOME for the current user.
#
#   ./install.sh            install everything
#   ./install.sh --no-gtk   skip the GTK 3/4 app styling
#
# Backs up whatever it changes to ~/.local/share/macos-look-gnome/backup;
# ./uninstall.sh puts it back. Log out and back in afterwards.
set -euo pipefail

SRC=$(cd "$(dirname "$0")" && pwd)
EXT_DIR=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions
CONF=${XDG_CONFIG_HOME:-$HOME/.config}
BACKUP=${XDG_DATA_HOME:-$HOME/.local/share}/macos-look-gnome/backup
BEGIN='/* >>> macos-look-gnome >>> (managed by install.sh, removed by uninstall.sh) */'
END='/* <<< macos-look-gnome <<< */'

WITH_GTK=1
DATA=${XDG_DATA_HOME:-$HOME/.local/share}
for arg in "$@"; do
    case $arg in
        --no-gtk) WITH_GTK=0 ;;
        -h|--help) sed -n '3,9p' "$0"; exit 0 ;;
        *) echo "Unknown option: $arg" >&2; exit 1 ;;
    esac
done

warn() { printf '  ! %s\n' "$*"; }

echo "Checking requirements"
SHELL_MAJOR=$(gnome-shell --version 2>/dev/null | sed -n 's/^GNOME Shell \([0-9]*\).*/\1/p')
if [ -z "$SHELL_MAJOR" ]; then
    echo "GNOME Shell not found." >&2; exit 1
elif [ "$SHELL_MAJOR" != 50 ]; then
    warn "Tested on GNOME Shell 50 only; you have $SHELL_MAJOR. The extensions may refuse to load."
fi
have_ext() { [ -d "$EXT_DIR/$1" ] || [ -d "/usr/share/gnome-shell/extensions/$1" ]; }
have_ext blur-my-shell@aunetx || warn "Blur my Shell is not installed: no glass blur (https://extensions.gnome.org/extension/3193/)."
have_ext dash-to-dock@micxgx.gmail.com || have_ext ubuntu-dock@ubuntu.com \
    || warn "Dash to Dock is not installed: the dock styling has nothing to style (https://extensions.gnome.org/extension/307/)."
fc-list : family | grep -qx 'Inter' \
    || warn "The Inter font is not installed: keeping your font (sudo apt install fonts-inter)."

mkdir -p "$BACKUP" "$EXT_DIR"
[ -f "$BACKUP/enabled-extensions.txt" ] || gsettings get org.gnome.shell enabled-extensions > "$BACKUP/enabled-extensions.txt"

echo "Installing extensions to $EXT_DIR"
UUIDS=()
for d in "$SRC"/extensions/*/; do
    uuid=$(basename "$d")
    rm -rf "${EXT_DIR:?}/$uuid"
    cp -r "$d" "$EXT_DIR/$uuid"
    if [ -d "$EXT_DIR/$uuid/schemas" ]; then glib-compile-schemas "$EXT_DIR/$uuid/schemas"; fi
    UUIDS+=("$uuid")
    echo "  $uuid"
done

if [ "$WITH_GTK" = 1 ]; then
    echo "Adding GTK 3/4 app styling"
    for v in gtk-3.0 gtk-4.0; do
        f=$CONF/$v/gtk.css
        mkdir -p "$CONF/$v"
        touch "$f"
        [ -f "$BACKUP/$v.css" ] || cp "$f" "$BACKUP/$v.css"
        # drop an earlier managed block, then append the current one
        sed -i "\#^/\* >>> macos-look-gnome >>>#,\#^/\* <<< macos-look-gnome <<<#d" "$f"
        { [ -s "$f" ] && echo; echo "$BEGIN"; cat "$SRC/gtk/$v/gtk.css"; echo "$END"; } >> "$f"
        echo "  $f"
    done
fi

echo "Naming the Files previewer \"Quick Look\""
if [ -x /usr/libexec/org.gnome.NautilusPreviewer ]; then
    mkdir -p "$DATA/applications"
    cp "$SRC/extras/applications/org.gnome.NautilusPreviewer.desktop" "$DATA/applications/"
    echo "  $DATA/applications/org.gnome.NautilusPreviewer.desktop"
else
    warn "Quick Look (Space in Files) needs gnome-sushi: sudo apt install gnome-sushi"
fi

mkdir -p "$DATA/applications"
for f in macos-widgets-edit macos-hot-corners macos-focus io.github.rikeshsharma.Markup; do
    cp "$SRC/extras/applications/$f.desktop" "$DATA/applications/"
done

echo "Adding the macOS cursor and sounds"
rm -rf "$DATA/sounds/macos-look"
mkdir -p "$DATA/sounds"
cp -r "$SRC/sounds/macos-look" "$DATA/sounds/macos-look"
echo "  sounds: $DATA/sounds/macos-look"
if "$SRC/tools/install-cursor.sh"; then
    echo "  cursor: $DATA/icons/macOS"
else
    warn "Could not download the macOS cursor theme: keeping your cursor."
fi

echo "Applying Blur my Shell, Dash to Dock and desktop settings"
python3 -I "$SRC/tools/apply-settings.py" apply "$BACKUP"

echo "Enabling extensions"
python3 -I - "${UUIDS[@]}" <<'EOF'
import sys
from gi.repository import Gio
s = Gio.Settings.new('org.gnome.shell')
on = list(s.get_strv('enabled-extensions'))
on += [u for u in sys.argv[1:] if u not in on]
s.set_strv('enabled-extensions', on)
s.set_boolean('disable-user-extensions', False)
Gio.Settings.sync()
EOF

cat <<EOF

Done. Log out and back in to load the extensions (Wayland cannot reload GNOME Shell in place).
Optional extras:
  - login screen: sudo $EXT_DIR/macos-lockscreen@rikeshsharma/install-login-screen.sh
  - kitty terminal: add the lines in extras/kitty.conf to ~/.config/kitty/kitty.conf
  - weather widget: turn on Location Services (Settings → Privacy & Security → Location)
Super+V now opens the clipboard history; Notifications stay on Super+M.
Super+Q/W/H now quit, close and hide like Cmd on a Mac (Minimize moves off Super+H).
Super+Shift+3/4/5 take screenshots like Shift+Cmd+3/4/5; choose Hot Corners in Launchpad.
Super+Space now opens Spotlight; switch keyboard layouts from the top bar or the XF86Keyboard key.
Undo everything with ./uninstall.sh
EOF
