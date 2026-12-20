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
ISOLATED_PLUGINS_DIR="/usr/local/lib/mms-qt6-plugins"
ENV_FILE="/etc/environment"
ENV_ENTRIES=(
    "QT_WAYLAND_DECORATION=mms-autohide"
    "QT_PLUGIN_PATH=${ISOLATED_PLUGINS_DIR}"
)

echo "[1/5] Copying Qt6 decoration plugin sources -> ${SYS_SRC}"
install -dv "$SYS_SRC"
install -vm644 "$SCRIPT_DIR/CMakeLists.txt" "$SYS_SRC/CMakeLists.txt"
install -vm644 "$SCRIPT_DIR/mms-autohide.json" "$SYS_SRC/mms-autohide.json"
install -vm644 "$SCRIPT_DIR/mms_autohide_decoration.cpp" "$SYS_SRC/mms_autohide_decoration.cpp"

echo "[2/5] Installing auto-rebuild helper -> ${SYS_BIN}"
cat > "$SYS_BIN" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
QT6_VERSION="$(qtpaths6 --qt-version 2>/dev/null || echo unknown)"
QT6_PLUGINS_DIR="$(qtpaths6 --query QT_INSTALL_PLUGINS 2>/dev/null || echo /usr/lib/qt6/plugins)"
DEST_DIR="${QT6_PLUGINS_DIR}/wayland-decoration-client"
ISOLATED_DEST="/usr/local/lib/mms-qt6-plugins/wayland-decoration-client"
BUILD_DIR="$(mktemp -d /tmp/mms-qt6-decoration.XXXXXX)"
trap 'rm -rf "$BUILD_DIR"' EXIT

echo "Multi-Monitor Suite: building Qt6 Wayland decoration plugin (Qt ${QT6_VERSION})..."
cmake -S /usr/local/src/mms-qt6-decoration -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build "$BUILD_DIR"
install -vDm755 "$BUILD_DIR/libmms-autohide.so" "$DEST_DIR/libmms-autohide.so"
install -vDm755 "$BUILD_DIR/libmms-autohide.so" "$ISOLATED_DEST/libmms-autohide.so"
echo "Multi-Monitor Suite: installed ${DEST_DIR}/libmms-autohide.so and ${ISOLATED_DEST}/libmms-autohide.so"
EOF
chmod 755 "$SYS_BIN"

echo "[3/5] Installing pacman ALPM hook -> ${SYS_HOOK}"
install -vDm644 "$SCRIPT_DIR/99-mms-qt6-decoration.hook" "$SYS_HOOK"

echo "[4/5] Building and installing system Qt6 plugin..."
"$SYS_BIN"

echo "[5/5] Updating ${ENV_FILE}..."
touch "$ENV_FILE"
for ENV_LINE in "${ENV_ENTRIES[@]}"; do
    ENV_KEY="${ENV_LINE%%=*}"
    ENV_VAL="${ENV_LINE#*=}"
    if grep -qE "^${ENV_KEY}=${ENV_VAL}$" "$ENV_FILE"; then
        echo "  -> ${ENV_LINE} is already set in ${ENV_FILE} (no change needed)."
    elif grep -qE "^${ENV_KEY}=" "$ENV_FILE"; then
        OLD_LINE="$(grep -E "^${ENV_KEY}=" "$ENV_FILE" | head -n 1)"
        sed -i -E "s|^${ENV_KEY}=.*|${ENV_LINE}|" "$ENV_FILE"
        echo "  -> Replaced '${OLD_LINE}' with '${ENV_LINE}' in ${ENV_FILE}."
    else
        printf '\n%s\n' "$ENV_LINE" >> "$ENV_FILE"
        echo "  -> Appended '${ENV_LINE}' to ${ENV_FILE}."
    fi
done

echo ""
echo "Done! Summary:"
echo "  - Source:      ${SYS_SRC}"
echo "  - Rebuilder:   ${SYS_BIN}"
echo "  - Pacman hook: ${SYS_HOOK}"
echo "  - Environment: ${ENV_FILE} (${ENV_ENTRIES[*]})"
echo "Log out and log back in for all Qt6 apps (including AppImages) to pick up the new environment."
