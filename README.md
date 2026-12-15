# Multi-Monitor Suite

A unified multi-monitor extension for **GNOME Shell 48–51** (`multimonitor-suite@psyhlo`) — bringing native secondary top bars, non-destructive indicator management, smart window placement, per-monitor titlebar merging, active-monitor App Grid, and optional native Qt6 Wayland titlebar auto-hiding.

## Features

- **Secondary Top Bars** — Native GNOME top panels on secondary monitors with custom height, compact spacing, adaptive center space sharing, notification banner alignment, and optional hot corners on all monitors.
- **Indicator Layout Manager** — Non-destructive per-zone (`left`, `center`, `right`) and per-monitor (`primary`, `secondary`, `both`, `hidden`) ordering with mirrored menus, smart tray-icon grouping, inactive-entry cleanup, and full layout restoration on disable.
- **Smart Window Placement** — Per-application rules and default monitor policies (`system`, `cursor`, `primary`, `focused`, `remember`), transient dialog parent affinity, corner-stuck dialog recentering, and a `<Super><Shift>m` move-to-other-monitor shortcut.
- **Per-Monitor Titlebar Merge** — Independent window titles, app menus, and window control buttons (`nordic`, `catppuccin`, `macos`, `yaru`, `symbolic`, `colored-symbolic`) in each monitor's top bar, plus native titlebar hiding for **GTK3 / GTK4** (Wayland) and **XWayland** (`xprop`).
- **Active-Monitor App Grid** — Opens the Applications grid on the monitor where **Show Apps** was clicked, while keeping **Super** / keyboard overview triggers on the primary monitor.
- **Qt6 Wayland Auto-Hide Decoration (Optional)** — Native C++ Qt6 Wayland decoration plugin (`mms-autohide`) that hides Qt6 window titlebars when maximized/fullscreen without switching to XWayland or breaking Wayland HiDPI scaling, paired with a DKMS-style `pacman` hook for automatic rebuilds on Qt6 upgrades.

---

## Requirements

- **GNOME Shell** `48`, `49`, `50`, or `51`
- `glib2` (`glib-compile-schemas`), `make`
- **Optional (XWayland titlebar hiding):** `xorg-xprop` (`xprop`)
- **Optional (Qt6 Wayland plugin):** `cmake`, `ninja`, `gcc`, `qt6-base`, `qt6-wayland`
- **Optional (running tests):** `gjs`, `node`, `python3`

---

## Installation

### 1. Install the GNOME Shell Extension

```bash
git clone https://github.com/psyhlo/gnomeshell-multimonitor.git
cd gnomeshell-multimonitor
make install
```

Enable the extension:

```bash
gnome-extensions enable multimonitor-suite@psyhlo
```

On **Wayland**, **log out and log back in** so GNOME Shell loads the extension.

Open preferences anytime with:

```bash
gnome-extensions prefs multimonitor-suite@psyhlo
```

### 2. Optional: Native Qt6 Wayland Titlebar Auto-Hide (Arch / CachyOS)

If you want native Wayland Qt6 apps to hide their titlebar automatically when maximized (while keeping native Wayland scaling):

```bash
sudo ./qt6-decoration/install-system.sh
```

This script transparently:
1. Copies plugin sources to `/usr/local/src/mms-qt6-decoration`
2. Installs `/usr/local/bin/mms-rebuild-qt6-decoration`
3. Installs the `pacman` ALPM hook `/etc/pacman.d/hooks/99-mms-qt6-decoration.hook` (auto-rebuilds whenever `qt6-base` or `qt6-wayland` is upgraded)
4. Compiles and installs `libmms-autohide.so` into `/usr/lib/qt6/plugins/wayland-decoration-client/`
5. Adds `QT_WAYLAND_DECORATION=mms-autohide` to `/etc/environment`

Log out and log back in for all Qt6 apps to pick up the new decoration.

---

## Testing & Uninstall

```bash
make check      # Compile schemas, validate JSON/JS syntax, and run all GJS & CSS test suites
make uninstall  # Remove the extension symlink from ~/.local/share/gnome-shell/extensions/
```

## License

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`). See [`LICENSE`](LICENSE).
