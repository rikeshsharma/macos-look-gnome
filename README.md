# macOS Look for GNOME

Twelve GNOME Shell extensions, plus matching GTK app styling, blur settings, a Mac cursor and Mac-style sounds, that give a GNOME desktop the look of macOS 26 (Tahoe): a clear menu bar, a Liquid Glass dock and menus, a Control Center–style Quick Settings panel, a macOS lock screen, desktop widgets, Mission Control and Launchpad, Cmd-style shortcuts with a macOS app switcher, a Super+Space Spotlight search, a Super+V clipboard history, the Genie minimize effect, and text that turns black or white depending on what's behind it.

![Desktop with the clear menu bar, Liquid Glass dock and desktop icon](docs/screenshots/desktop.png)

## Screenshots

| | |
|---|---|
| ![Control Center](docs/screenshots/control-center.png) | ![Notification Center and calendar](docs/screenshots/notification-center.png) |
| **Control Center**: Quick Settings with rounded tiles, round toggles and wide sliders | **Notification Center**: notifications, media controls and calendar on glass |
| ![Right-click menu with submenu](docs/screenshots/menu.png) | ![App menu in the top bar](docs/screenshots/top-bar-menu.png) |
| **Menus**: macOS-style menus with the blue highlight | **App menu**: the focused app's name in bold opens its menu |
| ![Files with traffic-light buttons and a see-through sidebar](docs/screenshots/files-app.png) | ![Settings with traffic-light buttons and a see-through sidebar](docs/screenshots/settings-app.png) |
| **Files**: red/yellow/green window buttons and a glass sidebar | **Settings**: the same styling in every GTK 4 app |

**Lock screen**: date and large clock at the top, avatar and password field at the bottom.

![Lock screen](docs/screenshots/lockscreen.png)

**Notification banner** and **dock** in Liquid Glass:

![Notification banner](docs/screenshots/notification.png)

![Dock](docs/screenshots/dock.png)

**Adaptive contrast**: the menu bar text and icons turn white over a dark background and black over a light one.

![Menu bar over a dark background, white text](docs/screenshots/adaptive-contrast-light.png)
![Menu bar over a light background, black text](docs/screenshots/adaptive-contrast-dark.png)

**Desktop widgets**: Calendar, Weather, Screen Time, Batteries and Resources on frosted glass made from your own wallpaper. Each comes in Small, Medium and Large, and bigger sizes show more (hourly and 5-day forecast, app names, usage graphs).

![Desktop widgets in small, medium and large sizes](docs/screenshots/widgets.png)

**Clipboard history**: Super+V opens recent text, links and images on Liquid Glass, with search, pinned items and a preview. Enter or a click pastes into the app you were in.

![Clipboard history with an image selected](docs/screenshots/clipboard.png)

**Mission Control**: Super shows your windows spread out over the wallpaper, with a Spaces bar of desktops along the top. No search field and no workspace card; hover a window for its title.

![Mission Control with windows spread over the wallpaper and the Spaces bar](docs/screenshots/mission-control.png)

**Launchpad**: Super+A or the dock's apps button fades the windows away, blurs the wallpaper and zooms in the app grid, with a small Search field on top. Esc or a click on an empty spot goes back to the desktop.

![Launchpad over the blurred wallpaper](docs/screenshots/launchpad.png)

**App switcher and Cmd shortcuts**: Super works like Cmd. Super+Tab shows big app icons with the selected app's name; Super+Q quits, Super+W closes, Super+H hides.

![App switcher with large icons and the selected app's name](docs/screenshots/app-switcher.png)

**Genie minimize**: windows pour into their icon in the dock when minimized and flow back out when restored. Scale is there too, as on a Mac.

![A window pouring into its dock icon with the Genie effect, in three steps](docs/screenshots/genie.png)

**Spotlight**: Super+Space opens a search bar over your windows, without the full-screen overview. It finds apps, settings, files and folders, and answers sums and conversions as you type.

![Spotlight search with Top Hit, applications and other results](docs/screenshots/spotlight.png)

**Cursor and sounds**: the macOS pointer, and Mac-style sounds for screenshots, the Trash, volume, alerts and notifications.

**Desktop icons**: Finder-style selection, a grey square behind the icon and the name in a blue pill.

![Selected desktop icon](docs/screenshots/desktop-icon.png)

> **Tested on Ubuntu 26.04 with GNOME Shell 50.1 (Wayland, dark mode) only.** Other versions may refuse to load the extensions.

## What's included

| Extension | What it does |
|---|---|
| `macos-menubar@rikeshsharma` | Clear top bar: distro logo (opens a system menu like the Apple menu: About, System Settings, App Store, Force Quit, Sleep, Restart, Shut Down, Lock Screen, Log Out) and the focused app's name in bold on the left, status icons and the date and time on the right |
| `macos-focus@rikeshsharma` | Focus modes in Control Center: Do Not Disturb, Work and Sleep change notifications, widgets, appearance and Night Light together, by hand or on a schedule |
| `macos-glass-shell@rikeshsharma` | Glass menus, Notification Center, banners, volume/brightness OSD, app switcher, dialogs, overview and dock |
| `macos-controlcenter@rikeshsharma` | Quick Settings restyled like the macOS Control Center: rounded tiles, round toggles, wide white sliders |
| `macos-lockscreen@rikeshsharma` | Lock and login screen: date and large clock at the top, avatar, name and password field at the bottom, sharp wallpaper |
| `macos-adaptive-contrast@rikeshsharma` | Text and icons go black on light backgrounds and white on dark ones, judged on what is really behind the bar, menus and banners; also switches desktop-icon label colours |
| `macos-clipboard@rikeshsharma` | Clipboard history on Super+V: text, links and images, search, pin, preview; Enter or click pastes into the previous app. Stored only on your computer; password-manager copies are skipped |
| `macos-minimize@rikeshsharma` | macOS minimize animation: Genie (default) or Scale, into the window's dock icon and back out; hold Shift while minimizing for slow motion |
| `macos-dock-previews@rikeshsharma` | Rest the pointer on an app in the dock to see its windows live; click one to go to it, or close it from there |
| `macos-hot-corners@rikeshsharma` | Hot corners: Mission Control, Launchpad, Notification Center, Control Center, Desktop, Spotlight or Lock Screen for each corner of the screen |
| `macos-mission-control@rikeshsharma` | Mission Control and Launchpad: restyles the overview (windows over the dimmed wallpaper, an always-on Spaces bar, no window icons or search field) and the app grid (blurred wallpaper, zoom-in, small search field, Esc or click to close) |
| `macos-notifications@rikeshsharma` | Notification Center as one column that slides in from the right edge, notifications grouped by app above the calendar; banners at the top right |
| `macos-screenshots@rikeshsharma` | Super+Shift+3/4/5 screenshots with a floating thumbnail to mark up, drag into an app or delete; includes the Markup app |
| `macos-shortcuts@rikeshsharma` | Cmd-style shortcuts on Super (quit, close, hide, hide others, full screen, lock) and a macOS-style Super+Tab app switcher: big icons, the selected app's name, Q quits and H hides while it's open |
| `macos-sounds@rikeshsharma` | Trash sounds: a paper crumple when the Trash is emptied and a soft rustle when something is moved to it, from any app (Files on GNOME 50 plays none) |
| `macos-spotlight@rikeshsharma` | Spotlight on Super+Space: a centered glass search bar with Top Hit, Calculator, Applications, System Settings, Documents & Folders and the other GNOME search providers, and actions like `dark mode` or `timer 10m`; Enter opens, Ctrl+Enter shows a file in Files |
| `macos-widgets@rikeshsharma` | Desktop widgets on wallpaper glass: Calendar, Weather, Screen Time, Batteries, Resources (CPU, memory, Wi-Fi, network speed). Drag to move; right-click for size, add and remove |

Also included:

- `gtk/`: GTK 3 and GTK 4/libadwaita styling for apps: red/yellow/green window buttons, see-through sidebars with accent-coloured icons in Files, Finder-style desktop icon selection. Everything uses the accent colour from Settings > Appearance and follows it when you change it.
- `extras/applications/`: names the Files previewer "Quick Look" in the menu bar and dock (Space previews a file in Files; needs `gnome-sushi`).
- `settings/`: the Blur my Shell glass settings (dock, menus, menu bar, app windows), Dash to Dock layout, and the desktop settings below.
- `sounds/macos-look/`: a sound theme of Mac-style sounds, made from scratch by `tools/make-sounds.py`: a camera shutter for screenshots, a paper crumple for the Trash, a soft pop for volume, a tink and a boop for alerts, struck glass for notifications and a chime for the charger. Events a Mac makes no sound for (logging in, plugging in a USB stick) are silent; the rest fall back to Yaru.
- The [macOS cursor theme](https://github.com/ful1e5/apple_cursor) by ful1e5 (GPL-3.0), downloaded by `tools/install-cursor.sh` at a pinned version and checked against its SHA-256.
- The [Inter](https://rsms.me/inter/) font, the closest free match to SF Pro, for the interface and window titles, if it is installed (`sudo apt install fonts-inter`).
- `tools/install-status-icons.sh`: Mac-weight menu bar status icons (Wi-Fi, battery, volume, power mode) drawn by `tools/make-status-icons.py` on an 18px grid, installed as a small icon theme that inherits your current one; `--remove` undoes it.
- `extras/plymouth/`: optional Mac-style boot screen (white Ubuntu logo, thin progress bar); see [Boot screen](#boot-screen-optional-needs-sudo).
- `extras/kitty.conf`: optional see-through kitty terminal.

## Requirements

- GNOME Shell 50
- [Blur my Shell](https://extensions.gnome.org/extension/3193/) for the glass blur
- [Dash to Dock](https://extensions.gnome.org/extension/307/) (or Ubuntu Dock) for the dock
- Optional: Desktop Icons NG (ding), for the desktop icon styling
- Dark mode is the main target (`Settings → Appearance → Dark`)
- Optional: `fonts-inter` for the SF-style font, and an internet connection for the cursor

## Install

```sh
git clone https://github.com/rikeshsharma/macos-look-gnome.git
cd macos-look-gnome
./install.sh            # or ./install.sh --no-gtk to leave app styling alone
```

Then log out and back in.

`install.sh` copies the extensions to `~/.local/share/gnome-shell/extensions`, adds the GTK styling to `~/.config/gtk-{3,4}.0/gtk.css` between marker comments (your own rules are kept), installs the sound theme and the cursor, applies the Blur my Shell, Dash to Dock and desktop settings (cursor, font, sounds), and enables the extensions. Everything it changes is backed up to `~/.local/share/macos-look-gnome/backup`.

### Login screen (optional, needs sudo)

The lock screen works without this. To style the GDM login screen too:

```sh
sudo ~/.local/share/gnome-shell/extensions/macos-lockscreen@rikeshsharma/install-login-screen.sh [wallpaper.jpg]
```

It copies the extension and a wallpaper into system folders, because the login screen can't read your home folder. Without a wallpaper argument, the login screen keeps following your desktop wallpaper: a small user service (`macos-login-wallpaper.service`) copies it over whenever you change it. Undo with `uninstall-login-screen.sh` in the same folder.

### Boot screen (optional, needs sudo)

A Mac-style boot screen: a white Ubuntu logo on black with a thin progress bar that fills as the system starts. If your disk is encrypted, the password field matches it.

```sh
sudo extras/plymouth/install-boot-screen.sh
```

It installs a Plymouth theme, makes it the default and rebuilds the initramfs; it shows from the next restart. Undo with `sudo extras/plymouth/uninstall-boot-screen.sh`. The images come from `tools/make-boot-screen.py`.

## Desktop widgets

- **Move**: drag a widget anywhere on the desktop. It snaps to a grid and never lands on another widget.
- **Resize**: right-click → **Small**, **Medium** or **Large**. **Reset Widgets** puts back every widget, with the default sizes and layout.
- **Add or remove**: right-click → **Remove Widget** or **Add Widget**, or open **Edit Widgets…** in the menu bar's logo menu (also in Spotlight and Launchpad) for a switch per widget. A removed widget comes back where it was. Screen Time keeps recording while removed.
- **Open**: click Batteries for Power settings, Resources for the Resources app (or System Monitor).
- **Weather** needs Location Services: `Settings → Privacy & Security → Location`. Your location is found from nearby Wi-Fi networks; forecasts come from MET Norway. Temperatures are in °C unless you set `org.gnome.GWeather4 temperature-unit`.
- **Screen Time** is recorded by the extension itself, from the moment it's installed: time in the focused app, not counting idle (2 minutes) or locked time. It stays on your computer.
- Layout, screen time and the last weather location are kept in `~/.local/share/macos-widgets` (removed by `uninstall.sh`).

## Clipboard history

- **Super+V** opens it. Type to search; **↑/↓** to choose; **Enter** or a click pastes into the app you were in (Ctrl+Shift+V in terminals); **Shift+Enter** only copies; **Esc** closes.
- **Ctrl+P** or the pin button pins an item: pinned items stay at the top and are never removed by **Clear** or the 100-item limit. **Shift+Delete** or the × button deletes one item.
- Super+V is GNOME's Notifications shortcut by default. While the extension is on, Notifications stay on **Super+M**; turning the extension off gives Super+V back.
- **Privacy**: the history is kept only in `~/.local/share/macos-clipboard`, readable by you alone. Copies a password manager marks as secret, or made while a password manager is the focused app (KeePassXC, Bitwarden, 1Password, Secrets, Seahorse and others), are not recorded. `uninstall.sh` deletes the history.

## Mission Control and Launchpad

- **Mission Control**: press **Super** or swipe up with three fingers. Click a window to go to it; drag a window onto a desktop in the Spaces bar to move it there; the empty desktop at the end of the bar is a new one.
- **Launchpad**: **Super+A** or the dock's apps button. Type to search; **Esc** or a click on empty space goes back to the desktop.
- Both follow GNOME's own overview, so touchpad gestures and the keyboard work as before; turning the extension off brings back the standard overview.

## Shortcuts

Super is in the same place as Cmd on a Mac keyboard, so the Mac shortcuts use it:

| Mac | Here | Does |
|---|---|---|
| Cmd+Tab | **Super+Tab** | App switcher. Keep Super held: **Tab**/**←→** choose, **Q** quits, **H** hides, **W** closes a window, **↓** shows the app's windows |
| Cmd+\` | **Super+\`** | Next window of the same app |
| Cmd+Q | **Super+Q** | Quit the app |
| Cmd+W | **Super+W** | Close the window |
| Cmd+H | **Super+H** | Hide the app (all its windows) |
| Cmd+Option+H | **Super+Alt+H** | Hide the other apps |
| Ctrl+Cmd+F | **Super+Ctrl+F** | Full screen on/off |
| Ctrl+Cmd+Q | **Super+Ctrl+Q** | Lock the screen |
| Cmd+Space | **Super+Space** | Spotlight |
| Shift+Cmd+3 / 4 / 5 | **Super+Shift+3 / 4 / 5** | Screenshots, see below |

- Super+H is GNOME's Minimize and Super+Q shows Dash to Dock's app numbers by default; the extension takes both while it's on and gives them back when it's turned off. Copy, paste and other in-app shortcuts stay on Ctrl.

## Spotlight actions

Spotlight (Super+Space) also does things. Type a command and press Enter:

| Type | It does |
|---|---|
| `dark mode`, `light mode` | Changes the appearance |
| `wifi off`, `bluetooth on`, `airplane mode`, `night light`, `dnd` | Turns it on or off; without *on* or *off* it switches |
| `work focus`, `sleep focus`, `focus off` | Starts or ends a Focus mode |
| `volume 40`, `mute`, `unmute`, `brightness 70` | Sets the level |
| `power saver`, `balanced`, `performance` | Changes the power mode |
| `timer 10m tea`, `timer 1h 30m`, `timer 1:30` | Starts a timer; it counts down in the top bar, where you can cancel it |
| `quit chrome`, `hide chrome` | Quits an app (it can still ask you to save) or minimizes its windows |
| `empty trash` | Empties the Trash, after asking |

Timers are remembered when you lock, sleep or log out. One that ended meanwhile tells you when you are back.

## Focus

Focus takes the place of Do Not Disturb in Control Center. Click the tile to turn the last mode on or off; its arrow opens the list, where you can also pick *For 1 Hour*, *Until This Evening* or *Until Tomorrow*.

| Mode | At first it |
|---|---|
| Do Not Disturb | Silences notifications |
| Work | Also hides the desktop widgets |
| Sleep | Also hides the widgets, turns on Night Light and goes dark |

Open **Focus** from Spotlight or Launchpad to change what each mode does, choose apps that may still interrupt you, or give a mode a schedule. When a mode ends, everything goes back to how it was, except what you changed yourself meanwhile. Silenced notifications wait in Notification Center. A schedule only acts at its start and end: turn a mode off early and it stays off until next time.

## Dock previews

Rest the pointer on an open app in the dock and its windows appear above it, live. Click one to go to it; middle-click it, or press the × on it, to close it. Move along the dock to go from app to app.

## Taking screenshots

- **Super+Shift+3** captures the screen. **Super+Shift+4** lets you drag an area; press **Space** first to click a window instead; **Esc** cancels. **Super+Shift+5** opens the options, including screen recording.
- Each screenshot is saved in `Pictures/Screenshots` and copied. A thumbnail floats at the bottom right for a few seconds: click it to open **Markup**, drag it onto a window to paste it there (a terminal gets the file's path), flick it right to put it away, or hover for **Show in Files** and **Delete**. The Print key shows it too.
- **Markup**: pen (P), arrow (A), box (B), text (T), crop (C); Ctrl+Z undoes, Ctrl+C copies, Enter saves over the screenshot.
- Super+Shift+3/4/5 open new windows of dock apps in Dash to Dock by default; the extension takes them while it's on and gives them back when it's turned off.

## Hot corners

Open **Hot Corners** from Spotlight or Launchpad and choose an action for each corner; all are off at first. **Desktop** minimizes every window, and brings them back the second time. Corners do nothing while you drag or over a full-screen window.

## Minimize effect

- Minimizing (the yellow button, Super+H, or a click on the app's dock icon) pours the window into its icon in the dock; restoring it plays the Genie backwards.
- **Shift** held while minimizing plays it in slow motion, as on a Mac.
- Pick the effect and its speed the way macOS's Dock settings do:
  ```sh
  gsettings --schemadir ~/.local/share/gnome-shell/extensions/macos-minimize@rikeshsharma/schemas \
      set org.gnome.shell.extensions.macos-minimize effect scale     # or genie
  gsettings --schemadir ~/.local/share/gnome-shell/extensions/macos-minimize@rikeshsharma/schemas \
      set org.gnome.shell.extensions.macos-minimize duration 400     # milliseconds, default 500
  ```
- Windows that fill the screen, and windows minimized while the overview is open, keep GNOME's own fade. Without Dash to Dock, windows go to the bottom middle of the screen.

## Spotlight

- **Super+Space** opens it over whatever is on screen. Type to search; **↑/↓** or **Tab** to choose; **Enter** or a click opens; **Ctrl+Enter** shows a file in its folder; **Esc** clears the search, a second **Esc** closes.
- **Sums** such as `2+2`, `sqrt(2)*10`, `15% * 80`, `2^10` or `5!` are answered at once; **Enter** copies the answer. Conversions such as `5 km in miles` or `100 usd in eur` come from GNOME Calculator.
- Results come from the same search providers as the overview, in the order set in `Settings → Search`; turn a provider off there to hide it from Spotlight too. File results need the file indexer (Localsearch) to have indexed your folders.
- Super+Space switches keyboard layouts by default. While the extension is on, layouts still switch from the top bar's keyboard menu or the XF86Keyboard key; turning the extension off gives Super+Space back.

## Window buttons in other apps

GTK 3 and GTK 4 apps (Files, Text Editor, gedit, Settings, Quick Look) get the red/yellow/green buttons from `gtk/` with nothing to set. Apps that draw their own title bar need one setting each:

- **Google Chrome:** `Settings → Appearance → Theme → GTK`. The Classic theme and custom colours draw Windows-style buttons.
- **VS Code** and other Electron apps that use VS Code's title bar: in `settings.json`, set `"window.titleBarStyle": "native"` for traffic lights, and `"window.menuBarVisibility": "toggle"` to hide the menu row like on a Mac (Alt shows it).

## Uninstall

```sh
./uninstall.sh
```

Removes the extensions, the widgets' saved data, the clipboard history and the GTK styling, gives Super+V back to Notifications Super+Space back to layout switching, Super+H back to Minimize and Super+Q and Super+Shift+3/4/5 back to Dash to Dock, restores your previous Blur my Shell, Dash to Dock and desktop settings (cursor, font, sounds), removes the cursor and sound theme it installed, then asks you to log out and back in.

## Development

The springs live in `extensions/macos-glass-shell@rikeshsharma/motion.js`. Extensions can't import each other, so after editing it run `tools/sync-motion.sh` to copy it to the others.

The adaptive-contrast stylesheet is generated from the other three stylesheets. After editing the menu bar, glass shell or Control Center styles, run:

```sh
python3 tools/gen-on-light-css.py
```

Design notes and tokens are in [docs/PLAN.md](docs/PLAN.md).

## License

The code, stylesheets, scripts and settings in this repository are licensed under GPL-2.0-or-later. See [LICENSE](LICENSE).

The licence covers only what this project made. It does not cover the third-party images that appear inside the screenshots (see below).

## Trademarks and image credits

**Not affiliated with Apple.** This is an independent, unofficial project. It is not affiliated with, endorsed by, sponsored by or connected to Apple Inc. in any way.

**Trademarks.** Apple, macOS, Finder and Liquid Glass are trademarks of Apple Inc., registered in the U.S. and other countries. They are used here only to describe the look this project imitates, not to suggest any connection with Apple.

**No Apple material is included.** Every file in this repository was written for this project, except the Ubuntu logo noted below. It contains no Apple artwork, icons, fonts, wallpapers, sounds, logos or code. The sounds are synthesized from scratch by `tools/make-sounds.py`. The cursor theme is downloaded from its own third-party project (GPL-3.0), not from Apple. The menu bar shows your Linux distribution's logo from your icon theme, never the Apple logo.

**Ubuntu logo.** `extras/plymouth/macos-boot/logo.png` is the Ubuntu "Circle of Friends" from the [Yaru](https://github.com/ubuntu/yaru) icon theme (CC BY-SA 4.0), recoloured white by `tools/make-boot-screen.py`. Ubuntu and the Circle of Friends logo are trademarks of Canonical Ltd.

**Wallpapers in the screenshots.**

- The Monument Valley wallpaper in most screenshots is from macOS Sonoma and is © Apple Inc.
- The red apple photo in `notification.png` belongs to its photographer.
- Both are shown only to illustrate how the theme looks. They are **not included in this repository** and are **not covered by this project's licence**.
- `install.sh` does not download, include or set any wallpaper. Your desktop keeps whatever wallpaper you already use.
- The optional login-screen installer copies **your own** current wallpaper, or one you choose, into a system folder so the login screen can read it.

**Other third-party content in the screenshots.** App icons (such as Firefox, Chrome, Visual Studio Code, Vim and Ubuntu) and app names belong to their respective owners and appear only because those apps were open when the screenshots were taken.

**Removal requests.** If you own an image shown in a screenshot and want it removed, please open an issue and it will be replaced.
