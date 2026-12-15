#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
    echo "Please run as root: sudo $0" >&2
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SYS_SRC="/usr/local/src/mms-qt6-decoration"
SYS_BIN="/usr/local/bin/mms-rebuild-qt6-decoration"
SYS_HOOK="/etc/pacman.d/hooks/99-mms-qt6-decoration.hook"

install -d "$SYS_SRC"
install -m644 "$SCRIPT_DIR/CMakeLists.txt" "$SYS_SRC/CMakeLists.txt"
install -m644 "$SCRIPT_DIR/mms-autohide.json" "$SYS_SRC/mms-autohide.json"
install -m644 "$SCRIPT_DIR/mms_autohide_decoration.cpp" "$SYS_SRC/mms_autohide_decoration.cpp"

cat > "$SYS_BIN" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
QT6_PLUGINS_DIR="$(qtpaths6 --query QT_INSTALL_PLUGINS 2>/dev/null || echo /usr/lib/qt6/plugins)"
DEST_DIR="${QT6_PLUGINS_DIR}/wayland-decoration-client"
BUILD_DIR="$(mktemp -d /tmp/mms-qt6-decoration.XXXXXX)"
trap 'rm -rf "$BUILD_DIR"' EXIT
cmake -S /usr/local/src/mms-qt6-decoration -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$BUILD_DIR" >/dev/null
install -Dm755 "$BUILD_DIR/libmms-autohide.so" "$DEST_DIR/libmms-autohide.so"
echo "Multi-Monitor Suite: rebuilt $DEST_DIR/libmms-autohide.so"
EOF
chmod 755 "$SYS_BIN"

install -Dm644 "$SCRIPT_DIR/99-mms-qt6-decoration.hook" "$SYS_HOOK"

"$SYS_BIN"
echo "System plugin and pacman auto-rebuild hook installed."
