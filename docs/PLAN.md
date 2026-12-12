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

**Colour.** systemBlue `#0A84FF` (accent, selection, toggles) · red `#FF453A` · orange `#FF9F0A` ·
yellow `#FFD60A` · green `#32D74B`. Text: primary `#FFFFFF` 0.92, secondary 0.55, tertiary 0.30.

**Type.** Inter as the SF Pro stand-in: 13px body, 600 for titles, tabular figures for clocks.
JetBrains Mono for code.

**Motion.** 120–200 ms ease-out; hover = +6% white, press = +14% white.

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
