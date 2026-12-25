# macOS-style glass appearance, system wide — plan

Target: Ubuntu 26.04 · GNOME Shell 50 (Wayland) · GTK 4.22 / libadwaita 1.9 · GTK 3 · dark mode.
Everything is reversible: `install.sh` backs up what it replaces, `uninstall.sh` restores it.

## 1. Design language (Apple HIG, distilled into tokens)

**Materials.** Glass is blur + saturation boost + a translucent tint + a hairline edge.
Tint over the blur (dark mode, base `rgb(30,30,32)`):

| Material   | Tint alpha | Used for |
|------------|-----------|----------|
| ultra-thin | 0.30 | menu bar |
| thin       | 0.45 | dock, OSD, banners |
| regular    | 0.58 | Control Center, Notification Center, menus |
| thick      | 0.75 | dialogs, app switcher, popovers |

Blur pipeline "macOS Glass": dual-kawase radius 40, brightness 0.85, then saturation ×1.35
(the vibrancy that makes Apple glass look colourful, not grey).

**Edges & depth.** Hairline `1px rgba(255,255,255,0.14)` on glass. One soft lift shadow,
never a hard outline: menus `0 8px 24px /0.30`, panels `0 10px 28px /0.38`, dialogs `0 20px 50px /0.45`.
Separators `rgba(255,255,255,0.08)`.

**Radii.** menu item 6 · button/entry 7 · menu/popover 11 · tile/module 14 · window 12 · dock 20 · large panel 22–24.

**Colour.** accent: the Settings accent colour (selection, toggles; systemBlue `#0A84FF` was the original fixed value) · red `#FF453A` · orange `#FF9F0A` ·
yellow `#FFD60A` · green `#32D74B`. Text: primary `#FFFFFF` 0.92, secondary 0.55, tertiary 0.30.

**Type.** Inter as the SF Pro stand-in: 13px body, 600 for titles, tabular figures for clocks.
JetBrains Mono for code.

**Motion.** Panels, menus and widgets move on springs (`motion.js`: in 0.30 s / damping 0.82, out 0.18 s
/ damping 1), grow from what was clicked, and can be turned round midway. Buttons give to 95% when pressed.
Reduced Motion leaves only cross-fades; animations off means none. Hover = +6% white, press = +14% white.

## 2. Layers and what changes

| # | Layer | Mechanism | Changes |
|---|-------|-----------|---------|
| A | Shell surfaces | new extension `macos-glass-shell@rikeshsharma` (stylesheet) | popup/right-click menus, Notification Center + calendar, notification banners, volume/brightness OSD, Alt-Tab switcher, dialogs, overview search + app grid + folders, workspace thumbnails, tooltips, dock |
| B | Blur engine | blur-my-shell settings | "macOS Glass" pipeline for panel, dock, popups; app blur ON for a whitelist so translucent app areas show frosted desktop |
| C | Dock | dash-to-dock settings + CSS | floating glass shelf, radius 20, hairline, 48px icons, dot indicators, fixed translucency |
| D | GTK4 / libadwaita apps | `~/.config/gtk-4.0/gtk.css` | Apple palette (`--accent-*`), translucent sidebars (source-list look), flat headerbars, rounded popovers/menus, macOS buttons, switches, checkboxes, entries, scrollbars; keep traffic lights |
| E | GTK3 apps | `~/.config/gtk-3.0/gtk.css` | same palette and control shapes where Yaru allows; keep traffic lights |
| F | Terminal | kitty.conf | translucent background so app blur shows through |
| G | Already done | menu bar, Control Center, lock screen, traffic lights | kept, retuned to the shared tokens |
| H | Desktop widgets | new extension `macos-widgets@rikeshsharma` | calendar, weather, screen time, batteries, resources on the desktop; small/medium/large; drag to move (see §5) |
| I | Clipboard history | new extension `macos-clipboard@rikeshsharma` | Super+V panel: search, pinned + recent, preview, paste into the previous app (see §6) |

Shell selectors are anchored on `#uiGroup …` / `#panelBox …` so they outrank both the
GNOME theme and blur-my-shell's `!important` rules (the cause of earlier "blue tile" bugs).

## 3. Test plan

1. Headless GNOME Shell (private D-Bus, `--unsafe-mode`) with the real extensions loaded.
2. Open every surface by script — menus, Notification Center, OSD, Alt-Tab, dialog, overview, dock — and
   screenshot each; measure sizes/colours from the actor tree.
3. GTK4/GTK3: render widget galleries off-screen and inspect; open Files/Settings in the test shell to
   check app blur through translucent sidebars.
4. Disable/enable round-trip must leave stock GNOME intact.

## 4. Known limits (honest)

- GNOME can't blur behind arbitrary windows natively; blur-my-shell's app blur is used for a
  whitelist of apps (it costs GPU; turn off in blur-my-shell → Applications if it stutters).
- Popovers/menus inside GTK apps are separate surfaces and are not blurred — they get a thick,
  near-opaque material instead.
- Apple's logo, SF fonts and icons are not used (licensing); Inter and Yaru icons stand in.
- New shell extensions load after logging out and back in (Wayland).

## 5. Desktop widgets

`macos-widgets@rikeshsharma` puts macOS-style widgets on the desktop: Calendar, Weather, Screen Time,
Batteries and Resources (CPU, memory, Wi-Fi, network speed).

- **Layer.** One actor inside `global.window_group`, right above the wallpaper and the Desktop Icons
  (DING) window, below every app window. DING hides its window from `global.get_window_actors()`, so
  the layer searches `window_group`'s children for it, and restacks when a window's type or title
  changes (DING restarts often: lock/unlock, extension reloads).
- **Glass.** The wallpaper is scaled once to how it appears on screen at 1/4 size and kept in memory;
  each widget's glass is cut from it (blur ≈ sigma 26 px, darkened only as much as white text needs, no
  tint) and drawn into an `St.ImageContent` with rounded corners in the alpha channel. Fast enough to
  follow a widget while it is dragged; no files, nothing left in St's texture cache.
- **Sizes.** macOS's small 170×170, medium 356×170, large 356×356; radius 22. Bigger sizes show more,
  not the same thing larger. Each widget keeps its data apart from its view (`build()` per size,
  `refresh()` from data).
- **Layout.** Snap grid of half a widget cell (93 px), no overlaps (a drop or resize onto another widget
  goes to the nearest free spot), saved in `~/.local/share/macos-widgets/layout.json`. Right-click:
  Small / Medium / Large, Reset Widgets.
- **Data.** Weather: Geoclue (as `org.gnome.Shell`, so Location Services must be on) and libgweather
  (MET Norway), °C unless `org.gnome.GWeather4 temperature-unit` says otherwise. Screen Time: recorded by
  the extension (focused app, 10 s ticks, idle > 2 min and locked time not counted). Batteries: UPower over
  D-Bus (UPowerGlib's device list crashes from JS). Resources: `/proc` and NetworkManager every 2 s.

## 6. Clipboard history

`macos-clipboard@rikeshsharma`: a Spotlight-sized panel (760×470, radius 22) opened with Super+V.

- **Glass.** The panel carries Blur my Shell's `bms-popup-blur-target` class, so it gets the same Liquid
  Glass pipeline as menus, with a light smoke (rgba(18,20,26,.34)) for legibility. Selection #0a84ff.
- **Recording.** `Meta.Selection` `owner-changed` for the clipboard; text (≤ 200 000 characters), links
  and images (≤ 15 MB, stored as PNG). The same content copied again moves to the top. Not recorded:
  whitespace, copies carrying `x-kde-passwordManagerHint`, and copies made while a password manager is
  focused. Stored in `~/.local/share/macos-clipboard` (folder 0700, files 0600); 100 unpinned items.
- **Paste.** The item goes back on the clipboard, the panel closes, focus returns to the window it opened
  over, and a virtual keyboard (created at enable: a new device's first keys get lost) presses Ctrl+V,
  or Ctrl+Shift+V in terminals.
- **Shortcut.** Super+V is taken from `org.gnome.shell.keybindings toggle-message-tray` while enabled and
  given back on disable (and by `uninstall.sh`). The extension also runs in `unlock-dialog` mode so locking
  the screen does not flip the setting each time.

