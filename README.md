# Multi-Monitor Suite

GNOME Shell extension (`multimonitor-suite@psyhlo`) providing a unified multi-monitor desktop experience for GNOME Shell **48–51**.

## Features
- **Secondary Top Bars:** Native GNOME-style top panels on secondary monitors with configurable height, compact spacing, adaptive center allocation, notification banner alignment, and optional hot corners on all monitors.
- **Indicator Layout Manager:** Non-destructive per-zone (`left`, `center`, `right`) and per-monitor (`primary`, `secondary`, `both`, `hidden`) ordering with mirrored menus and snapshots restored cleanly on disable.
- **Smart Window Placement:** Per-app rules and default monitor policies (`system`, `cursor`, `primary`, `focused`, `remember`), transient dialog parent affinity, and a configurable move-to-other-monitor shortcut (`<Super><Shift>m`).
- **Per-Monitor Titlebar Merge:** Independent window titles, app menus, and window control buttons (`nordic`, `catppuccin`, `macos`, `yaru`, `symbolic`, `colored-symbolic`) in each monitor's top bar, plus optional native titlebar hiding for GTK3/GTK4 (Wayland) and XWayland (`xprop`).
- **Active-Monitor App Grid:** Opens the GNOME Applications grid on the monitor where **Show Apps** was clicked, while keeping **Super** / keyboard overview triggers on the primary monitor.

## Installation & Verification

```bash
make check    # Compile schemas, validate metadata & JS syntax, and run all GJS unit tests
make install  # Compile schemas and symlink into ~/.local/share/gnome-shell/extensions/
```

On Wayland, log out and log back in after installing or updating so GNOME Shell reloads the extension.

## Project Structure
- `extension.js`, `prefs.js` — Extension and GTK4/Adwaita preferences entry points
- `src/panels/` — Secondary panels, activities/workspace indicators, and active-monitor App Grid manager
- `src/layout/` — Non-destructive panel indicator manager and mirrors
- `src/placement/` — Monitor placement engine and window tracking
- `src/titlebar/` — Per-monitor window title/controls and GTK/XWayland decoration manager
- `src/shared/` — Pure testable models (`layoutModel`, `placementModel`, `titlebarModel`, `overviewModel`, `panelAllocation`, `indicatorId`)
- `styles/gtk3/`, `styles/gtk4/` — Native titlebar hiding rulesets
- `tests/` — GJS unit and CSS validation test suites

## License
Licensed under the GNU General Public License v3.0 or later (`GPL-3.0-or-later`). See [`LICENSE`](LICENSE).
